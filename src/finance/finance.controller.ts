import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { type Actor, CurrentUser, Perms } from '../common/auth.js';
import { csv, guardDb, paginate } from '../common/crud.js';
import { Budget, Charge, Expense, FeeStructure, Payment } from '../entities/operations.js';
import { AcademicYear, Student, Term } from '../entities/school.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const amountOf = (v: unknown) => {
  const n = Math.round(Number(v) * 100) / 100;
  if (!Number.isFinite(n) || n <= 0) throw new BadRequestException('Amount must be greater than 0');
  return n;
};

@Controller('finance')
export class FinanceController {
  constructor(
    @InjectRepository(Charge) private charges: Repository<Charge>,
    @InjectRepository(Payment) private payments: Repository<Payment>,
    @InjectRepository(Expense) private expenses: Repository<Expense>,
    @InjectRepository(Budget) private budgets: Repository<Budget>,
    @InjectRepository(FeeStructure) private fees: Repository<FeeStructure>,
    @InjectRepository(Student) private students: Repository<Student>,
    @InjectRepository(AcademicYear) private years: Repository<AcademicYear>,
    @InjectRepository(Term) private terms: Repository<Term>,
    private db: DataSource,
  ) {}

  @Post('charges')
  @Perms('finance.manage')
  async charge(@Body() body: Record<string, string>, @CurrentUser() actor: Actor) {
    if (!body?.studentId || !String(body.description ?? '').trim()) throw new BadRequestException('Student and description are required');
    return guardDb(() =>
      this.charges.save(
        this.charges.create({
          student: { id: body.studentId },
          term: body.termId ? { id: body.termId } : null,
          description: body.description.trim(),
          amount: amountOf(body.amount),
          dueDate: DATE.test(body.dueDate ?? '') ? body.dueDate : null,
          createdByName: actor.fullName,
        }),
      ),
    );
  }

  /** Apply a fee structure to every active student of a class. */
  @Post('charges/bulk')
  @Perms('finance.manage')
  async bulk(
    @Body() body: { feeStructureId?: string; feeStructureIds?: string[]; classId: string; termId?: string; dueDate?: string },
    @CurrentUser() actor: Actor,
  ) {
    const ids = [...new Set([...(Array.isArray(body?.feeStructureIds) ? body.feeStructureIds : []), body?.feeStructureId].filter((v): v is string => typeof v === 'string' && !!v))];
    if (!ids.length || !body.classId) throw new BadRequestException('Choose at least one fee and a class');
    const fees = await this.fees.find({ where: ids.map((id) => ({ id })), relations: { term: true } }).catch(() => []);
    if (fees.length !== ids.length) throw new BadRequestException('One of the chosen fees no longer exists');
    const students = await this.students.find({ where: { currentClass: { id: body.classId }, status: 'ACTIVE' } });
    if (!students.length) throw new BadRequestException('This class has no active students');
    const chosenTerm = body.termId
      ? await this.terms.findOne({ where: { id: body.termId }, relations: { academicYear: true } }).catch(() => null)
      : await this.terms.findOne({ where: { isCurrent: true }, relations: { academicYear: true } });
    const year = chosenTerm?.academicYear ?? (await this.years.findOne({ where: { isCurrent: true } }));
    const dueDate = DATE.test(body.dueDate ?? '') ? body.dueDate! : null;

    let charged = 0;
    let skipped = 0;
    await this.db.transaction(async (tx) => {
      for (const fee of fees) {
        // Termly fees are charged once per term, yearly fees once per academic year, one-off fees once ever.
        const term = fee.frequency === 'TERMLY' ? (fee.term ?? chosenTerm) : fee.term;
        if (fee.frequency === 'TERMLY' && !term) throw new BadRequestException(`Choose the term for “${fee.name}”`);
        const description = term ? `${fee.name} – ${term.name}` : fee.frequency === 'YEARLY' && year ? `${fee.name} – ${year.name}` : fee.name;
        const already = await tx
          .createQueryBuilder(Charge, 'c')
          .select('c.studentId', 'studentId')
          .where('c.description = :description', { description })
          .andWhere(term ? 'c.termId = :termId' : 'c.termId IS NULL', { termId: term?.id })
          .getRawMany<{ studentId: string }>();
        const skip = new Set(already.map((a) => a.studentId));
        const rows = students
          .filter((s) => !skip.has(s.id))
          .map((s) => tx.create(Charge, { student: s, term: term ?? null, description, amount: fee.amount, dueDate, createdByName: actor.fullName }));
        await tx.save(rows);
        charged += rows.length;
        skipped += students.length - rows.length;
      }
    });
    return { charged, skipped, students: students.length, fees: fees.length };
  }

  @Delete('charges/:id')
  @Perms('finance.manage')
  async removeCharge(@Param('id', ParseUUIDPipe) id: string) {
    const res = await this.charges.delete(id);
    if (!res.affected) throw new NotFoundException('Charge not found');
    return { id, deleted: true };
  }

  @Get('payments')
  @Perms('finance.view')
  listPayments(@Query() q: Record<string, string>) {
    return paginate(
      this.payments,
      q,
      { relations: ['student', 'student.currentClass'], search: ['receiptNo', 'reference', 'student.firstName', 'student.lastName', 'student.regNo'], filters: { studentId: 'student.id', method: 'method', classId: 'currentClass.id' }, defaultSort: ['createdAt', 'DESC'] },
      (qb) => {
        if (DATE.test(q.from ?? '')) qb.andWhere('e.paidOn >= :from', { from: q.from });
        if (DATE.test(q.to ?? '')) qb.andWhere('e.paidOn <= :to', { to: q.to });
      },
    );
  }

  @Post('payments')
  @Perms('finance.manage')
  async pay(@Body() body: Record<string, string>, @CurrentUser() actor: Actor) {
    if (!body?.studentId) throw new BadRequestException('Choose a student');
    const amount = amountOf(body.amount);
    const paidOn = DATE.test(body.paidOn ?? '') ? body.paidOn : new Date().toISOString().slice(0, 10);
    return guardDb(() =>
      this.db.transaction(async (tx) => {
        // Serialise receipt numbering so two cashiers never get the same number.
        await tx.query('SELECT pg_advisory_xact_lock(4711)');
        const year = paidOn.slice(0, 4);
        const [{ max }] = await tx.query(`SELECT MAX("receiptNo") AS max FROM payments WHERE "receiptNo" LIKE $1`, [`RCT-${year}-%`]);
        const receiptNo = `RCT-${year}-${String(Number(String(max ?? '').split('-')[2] ?? 0) + 1).padStart(5, '0')}`;
        return tx.save(
          tx.create(Payment, {
            receiptNo,
            student: { id: body.studentId },
            amount,
            method: body.method || 'CASH',
            reference: body.reference ?? '',
            account: body.account ?? '',
            paidOn,
            note: body.note ?? '',
            receivedByName: actor.fullName,
          }),
        );
      }),
    );
  }

  @Post('payments/:id/void')
  @Perms('finance.manage')
  async void(@Param('id', ParseUUIDPipe) id: string, @Body() body: { reason: string }, @CurrentUser() actor: Actor) {
    const p = await this.payments.findOne({ where: { id } });
    if (!p) throw new NotFoundException('Payment not found');
    if (p.voided) throw new BadRequestException('This payment is already voided');
    const reason = String(body?.reason ?? '').trim();
    if (!reason) throw new BadRequestException('Give the reason for voiding this payment');
    await this.payments.update(id, { voided: true, voidReason: `${reason} — ${actor.fullName}` });
    return { id, voided: true };
  }

  /** A student's permanent financial record: every charge and payment, and the balance. */
  @Get('students/:id/ledger')
  @Perms('finance.view')
  async ledger(@Param('id', ParseUUIDPipe) id: string) {
    const student = await this.students.findOne({ where: { id }, relations: { currentClass: true } });
    if (!student) throw new NotFoundException('Student not found');
    const [charges, payments] = await Promise.all([
      this.charges.find({ where: { student: { id } }, relations: { term: true }, order: { createdAt: 'DESC' } }),
      this.payments.find({ where: { student: { id } }, order: { paidOn: 'DESC', createdAt: 'DESC' } }),
    ]);
    const charged = charges.reduce((a, c) => a + c.amount, 0);
    const paid = payments.filter((p) => !p.voided).reduce((a, p) => a + p.amount, 0);
    return { student, charges, payments, charged, paid, balance: charged - paid };
  }

  private async balanceRows(q: Record<string, string>) {
    const qb = this.students
      .createQueryBuilder('s')
      .leftJoin('s.currentClass', 'c')
      .select(['s.id AS id', 's.regNo AS "regNo"', `s.lastName || ' ' || s.firstName AS name`, 'c.name AS "className"'])
      .addSelect('(SELECT COALESCE(SUM(ch.amount),0) FROM charges ch WHERE ch."studentId" = s.id)', 'charged')
      .addSelect('(SELECT COALESCE(SUM(p.amount),0) FROM payments p WHERE p."studentId" = s.id AND p.voided = false)', 'paid')
      .orderBy('s.lastName');
    if (q.classId) qb.andWhere('c.id = :classId', { classId: q.classId });
    if (q.search) qb.andWhere("(s.firstName ILIKE :s OR s.lastName ILIKE :s OR s.regNo ILIKE :s)", { s: `%${q.search}%` });
    const rows = await qb.getRawMany<{ id: string; regNo: string; name: string; className: string; charged: string; paid: string }>();
    return rows
      .map((r) => ({ ...r, charged: Number(r.charged), paid: Number(r.paid), balance: Number(r.charged) - Number(r.paid) }))
      .filter((r) => (q.owing === 'true' ? r.balance > 0 : true));
  }

  @Get('balances')
  @Perms('finance.view')
  async balances(@Query() q: Record<string, string>) {
    const rows = await this.balanceRows(q);
    return { rows, charged: rows.reduce((a, r) => a + r.charged, 0), paid: rows.reduce((a, r) => a + r.paid, 0), outstanding: rows.reduce((a, r) => a + Math.max(0, r.balance), 0) };
  }

  @Get('balances/export')
  @Perms('finance.view')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="student-balances.csv"')
  async exportBalances(@Query() q: Record<string, string>) {
    return '﻿' + csv(await this.balanceRows(q), ['regNo', 'name', 'className', 'charged', 'paid', 'balance']);
  }

  /** Income, expenses, outstanding fees and budget vs actual for one academic year. */
  @Get('summary')
  @Perms('finance.view')
  async summary(@Query('academicYearId') academicYearId?: string) {
    const year = academicYearId
      ? await this.years.findOne({ where: { id: academicYearId } }).catch(() => null)
      : await this.years.findOne({ where: { isCurrent: true } });
    if (!year) throw new BadRequestException('Create an academic year first');
    const range = { start: year.startDate, end: year.endDate };
    const [income, expenseRows, budgets, balances, monthlyIn, monthlyOut] = await Promise.all([
      this.payments.createQueryBuilder('p').select('COALESCE(SUM(p.amount),0)', 'sum').where('p.voided = false AND p.paidOn BETWEEN :start AND :end', range).getRawOne<{ sum: string }>(),
      this.expenses.createQueryBuilder('x').select('x.category', 'category').addSelect('SUM(x.amount)', 'sum').where('x.date BETWEEN :start AND :end', range).groupBy('x.category').getRawMany<{ category: string; sum: string }>(),
      this.budgets.find({ where: { academicYear: { id: year.id } } }),
      this.balanceRows({}),
      this.payments.createQueryBuilder('p').select(`to_char(p.paidOn, 'YYYY-MM')`, 'month').addSelect('SUM(p.amount)', 'sum').where('p.voided = false AND p.paidOn BETWEEN :start AND :end', range).groupBy('month').getRawMany<{ month: string; sum: string }>(),
      this.expenses.createQueryBuilder('x').select(`to_char(x.date, 'YYYY-MM')`, 'month').addSelect('SUM(x.amount)', 'sum').where('x.date BETWEEN :start AND :end', range).groupBy('month').getRawMany<{ month: string; sum: string }>(),
    ]);
    const actual = new Map(expenseRows.map((e) => [e.category, Number(e.sum)]));
    const categories = [...new Set([...budgets.map((b) => b.category), ...actual.keys()])].sort();
    const months = [...new Set([...monthlyIn.map((m) => m.month), ...monthlyOut.map((m) => m.month)])].sort();
    const totalExpenses = [...actual.values()].reduce((a, b) => a + b, 0);
    return {
      academicYear: year,
      income: Number(income?.sum ?? 0),
      expenses: totalExpenses,
      net: Number(income?.sum ?? 0) - totalExpenses,
      outstanding: balances.reduce((a, r) => a + Math.max(0, r.balance), 0),
      budget: categories.map((category) => {
        const planned = budgets.find((b) => b.category === category)?.plannedAmount ?? 0;
        const spent = actual.get(category) ?? 0;
        return { category, planned, actual: spent, variance: planned - spent };
      }),
      monthly: months.map((month) => ({
        month,
        income: Number(monthlyIn.find((m) => m.month === month)?.sum ?? 0),
        expenses: Number(monthlyOut.find((m) => m.month === month)?.sum ?? 0),
      })),
    };
  }
}
