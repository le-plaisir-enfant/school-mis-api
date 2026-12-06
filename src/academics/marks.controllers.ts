import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AuditService } from '../common/audit.js';
import { type Actor, CurrentUser, Perms, can } from '../common/auth.js';
import { guardDb } from '../common/crud.js';
import { Mark, MarkSheet, ReportBatch, type SheetStatus } from '../entities/operations.js';
import { SchoolClass, Student, TeacherAssignment, Term } from '../entities/school.js';

const SHEET_RELATIONS = { schoolClass: { level: true }, subject: true, term: true, teacher: true } as const;

/** Academic Administrators are limited to their section (Lower / Upper Primary). */
function assertScope(actor: Actor, cls: SchoolClass) {
  if (actor.scope && cls.level?.section !== actor.scope)
    throw new ForbiddenException('This class is outside the section you are responsible for');
}

interface SubjectResult {
  score: number;
  max: number;
  percent: number;
}

/** Combine mark sheets into per-student, per-subject percentages. */
export function aggregate(sheets: MarkSheet[]) {
  const subjects = new Map<string, string>();
  const students = new Map<string, Record<string, SubjectResult>>();
  for (const sheet of sheets) {
    subjects.set(sheet.subject.id, sheet.subject.name);
    for (const m of sheet.marks ?? []) {
      if (m.score == null) continue;
      const row = students.get(m.student.id) ?? {};
      const cell = row[sheet.subject.id] ?? { score: 0, max: 0, percent: 0 };
      cell.score += m.score;
      cell.max += sheet.maxScore;
      cell.percent = cell.max ? Math.round((cell.score / cell.max) * 1000) / 10 : 0;
      row[sheet.subject.id] = cell;
      students.set(m.student.id, row);
    }
  }
  return { subjects, students };
}

@Controller('marks')
export class MarksController {
  constructor(
    @InjectRepository(MarkSheet) private sheets: Repository<MarkSheet>,
    @InjectRepository(Mark) private marks: Repository<Mark>,
    @InjectRepository(TeacherAssignment) private assignments: Repository<TeacherAssignment>,
    @InjectRepository(Student) private students: Repository<Student>,
    @InjectRepository(Term) private terms: Repository<Term>,
    @InjectRepository(ReportBatch) private batches: Repository<ReportBatch>,
    private audit: AuditService,
  ) {}

  /** Classes and subjects the signed-in teacher is assigned to. */
  @Get('my-assignments')
  @Perms('marks.enter', 'attendance.record')
  myAssignments(@CurrentUser() actor: Actor) {
    return this.assignments.find({
      where: { teacher: { id: actor.id }, academicYear: { isCurrent: true } },
      relations: { schoolClass: true, subject: true, academicYear: true },
    });
  }

  @Get('sheets')
  @Perms('marks.enter', 'marks.review', 'reportcards.approve')
  async list(@Query() q: Record<string, string>, @CurrentUser() actor: Actor) {
    const qb = this.sheets
      .createQueryBuilder('s')
      .leftJoinAndSelect('s.schoolClass', 'c')
      .leftJoinAndSelect('c.level', 'l')
      .leftJoinAndSelect('s.subject', 'sub')
      .leftJoinAndSelect('s.term', 't')
      .leftJoinAndSelect('s.teacher', 'u')
      .orderBy('s.updatedAt', 'DESC');
    const reviewer = can(actor, 'marks.review') || can(actor, 'reportcards.approve');
    // Teachers only ever see their own sheets.
    if (!reviewer || q.mine === 'true') qb.andWhere('u.id = :me', { me: actor.id });
    else {
      qb.andWhere("s.status <> 'DRAFT'");
      if (actor.scope) qb.andWhere('l.section = :scope', { scope: actor.scope });
    }
    if (q.termId) qb.andWhere('t.id = :termId', { termId: q.termId });
    if (q.classId) qb.andWhere('c.id = :classId', { classId: q.classId });
    if (q.status) qb.andWhere('s.status = :status', { status: q.status });
    const rows = await qb.take(300).getMany();
    return rows.map((s) => ({ ...s, teacher: { id: s.teacher.id, fullName: s.teacher.fullName } }));
  }

  @Post('sheets')
  @Perms('marks.enter')
  async create(@Body() body: Record<string, string>, @CurrentUser() actor: Actor) {
    const term = await this.terms.findOne({ where: { id: body?.termId } }).catch(() => null);
    const assessment = String(body?.assessment ?? '').trim();
    const maxScore = Number(body?.maxScore);
    if (!term || !assessment || !(maxScore > 0)) throw new BadRequestException('Term, assessment name and a maximum score above 0 are required');
    const assigned = await this.assignments
      .findOne({
        where: { teacher: { id: actor.id }, schoolClass: { id: body.classId }, subject: { id: body.subjectId }, academicYear: { id: term.academicYear.id } },
      })
      .catch(() => null);
    if (!assigned) throw new ForbiddenException('You can only enter marks for classes and subjects assigned to you');
    return guardDb(() =>
      this.sheets.save(
        this.sheets.create({ schoolClass: { id: body.classId }, subject: { id: body.subjectId }, term, teacher: { id: actor.id }, assessment, maxScore }),
      ),
    ).then((s) => ({ id: s.id }));
  }

  private async load(id: string, actor: Actor) {
    const sheet = await this.sheets.findOne({ where: { id }, relations: SHEET_RELATIONS });
    if (!sheet) throw new NotFoundException('Mark sheet not found');
    const owner = sheet.teacher.id === actor.id;
    if (!owner) {
      if (!can(actor, 'marks.review') && !can(actor, 'reportcards.approve')) throw new ForbiddenException('This mark sheet belongs to another teacher');
      assertScope(actor, sheet.schoolClass);
    }
    return { sheet, owner };
  }

  @Get('sheets/:id')
  @Perms('marks.enter', 'marks.review', 'reportcards.approve')
  async one(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    const { sheet, owner } = await this.load(id, actor);
    const [students, marks, history] = await Promise.all([
      this.students.find({ where: { currentClass: { id: sheet.schoolClass.id }, status: 'ACTIVE' }, order: { lastName: 'ASC', firstName: 'ASC' } }),
      this.marks.find({ where: { sheet: { id } }, relations: { student: true } }),
      this.audit.history('MARKSHEET', id),
    ]);
    const byStudent = new Map(marks.map((m) => [m.student.id, m]));
    // Keep rows for students who have marks but have since left the class.
    const extra = marks.filter((m) => !students.some((s) => s.id === m.student.id)).map((m) => m.student);
    return {
      ...sheet,
      teacher: { id: sheet.teacher.id, fullName: sheet.teacher.fullName },
      editable: owner && (sheet.status === 'DRAFT' || sheet.status === 'REJECTED'),
      rows: [...students, ...extra].map((s) => ({
        studentId: s.id,
        regNo: s.regNo,
        name: `${s.lastName} ${s.firstName}`,
        score: byStudent.get(s.id)?.score ?? null,
        remark: byStudent.get(s.id)?.remark ?? '',
      })),
      history,
    };
  }

  private assertEditable(sheet: MarkSheet, owner: boolean) {
    if (!owner) throw new ForbiddenException('Only the assigned teacher can change these marks');
    if (sheet.status !== 'DRAFT' && sheet.status !== 'REJECTED')
      throw new BadRequestException('Submitted marks cannot be changed. The Academic Administrator must return them first');
  }

  @Put('sheets/:id/marks')
  @Perms('marks.enter')
  async save(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { marks: { studentId: string; score: number | null; remark?: string }[] },
    @CurrentUser() actor: Actor,
  ) {
    const { sheet, owner } = await this.load(id, actor);
    this.assertEditable(sheet, owner);
    if (!Array.isArray(body?.marks)) throw new BadRequestException('No marks provided');
    const rows = body.marks.map((m) => {
      const score = m.score === null || (m.score as unknown) === '' ? null : Number(m.score);
      if (score !== null && (!Number.isFinite(score) || score < 0 || score > sheet.maxScore))
        throw new BadRequestException(`Scores must be between 0 and ${sheet.maxScore}`);
      return { sheet: { id }, student: { id: m.studentId }, score, remark: String(m.remark ?? '').slice(0, 200) };
    });
    await guardDb(() => this.marks.upsert(rows, ['sheet', 'student']));
    return { saved: rows.length };
  }

  @Post('sheets/:id/submit')
  @Perms('marks.enter')
  async submit(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    const { sheet, owner } = await this.load(id, actor);
    this.assertEditable(sheet, owner);
    if (!(await this.marks.count({ where: { sheet: { id } } }))) throw new BadRequestException('Enter marks before submitting');
    return this.move(sheet, actor, sheet.status === 'REJECTED' ? 'RESUBMITTED' : 'SUBMITTED', 'SUBMITTED', '');
  }

  /** Verify, or reject and return to the teacher for correction. */
  @Post('sheets/:id/review')
  @Perms('marks.review')
  async review(@Param('id', ParseUUIDPipe) id: string, @Body() body: { decision: 'VERIFY' | 'REJECT'; note?: string }, @CurrentUser() actor: Actor) {
    const { sheet } = await this.load(id, actor);
    assertScope(actor, sheet.schoolClass);
    const note = String(body?.note ?? '').trim();
    if (body?.decision === 'VERIFY') {
      if (sheet.status !== 'SUBMITTED') throw new BadRequestException('Only submitted marks can be verified');
      return this.move(sheet, actor, 'VERIFIED', 'VERIFIED', note);
    }
    if (body?.decision !== 'REJECT') throw new BadRequestException('Choose verify or reject');
    if (sheet.status !== 'SUBMITTED' && sheet.status !== 'VERIFIED') throw new BadRequestException('Only submitted or verified marks can be returned');
    if (!note) throw new BadRequestException('Explain what the teacher needs to correct');
    const batch = await this.batches.findOne({ where: { schoolClass: { id: sheet.schoolClass.id }, term: { id: sheet.term.id } } });
    if (batch && (batch.status === 'SUBMITTED' || batch.status === 'APPROVED'))
      throw new BadRequestException('The report cards for this class are with the Head Teacher or already final');
    return this.move(sheet, actor, 'REJECTED', 'REJECTED', note);
  }

  private async move(sheet: MarkSheet, actor: Actor, action: string, to: SheetStatus, note: string) {
    const from = sheet.status;
    await this.sheets.update(sheet.id, { status: to, reviewNote: to === 'SUBMITTED' ? '' : note });
    await this.audit.event(actor, 'MARKSHEET', sheet.id, action, from, to, note);
    return { id: sheet.id, status: to };
  }

  @Delete('sheets/:id')
  @Perms('marks.enter')
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    const { sheet, owner } = await this.load(id, actor);
    if (!owner || sheet.status !== 'DRAFT') throw new BadRequestException('Only your own draft sheets can be deleted');
    await this.sheets.delete(id);
    return { id, deleted: true };
  }

  /** Students below the pass mark, by subject, to target extra support. */
  @Get('performance')
  @Perms('performance.view')
  async performance(@Query() q: Record<string, string>, @CurrentUser() actor: Actor) {
    if (!q.termId) throw new BadRequestException('Choose a term');
    const threshold = Math.min(100, Math.max(1, Number(q.threshold) || 50));
    const ownOnly = !can(actor, 'marks.review') && !can(actor, 'reportcards.view');
    const qb = this.sheets
      .createQueryBuilder('s')
      .leftJoinAndSelect('s.schoolClass', 'c')
      .leftJoinAndSelect('c.level', 'l')
      .leftJoinAndSelect('s.subject', 'sub')
      .leftJoinAndSelect('s.marks', 'm')
      .leftJoinAndSelect('m.student', 'st')
      .where('s.termId = :termId', { termId: q.termId });
    if (ownOnly) qb.andWhere("s.teacherId = :me AND s.status <> 'DRAFT'", { me: actor.id });
    else {
      qb.andWhere("s.status = 'VERIFIED'");
      if (actor.scope) qb.andWhere('l.section = :scope', { scope: actor.scope });
    }
    if (q.classId) qb.andWhere('c.id = :classId', { classId: q.classId });
    const sheets = await qb.getMany();
    const { subjects, students } = aggregate(sheets);
    const info = new Map<string, { name: string; regNo: string; className: string }>();
    for (const s of sheets)
      for (const m of s.marks ?? []) info.set(m.student.id, { name: `${m.student.lastName} ${m.student.firstName}`, regNo: m.student.regNo, className: s.schoolClass.name });
    const rows = [...students.entries()].map(([studentId, results]) => {
      const list = Object.entries(results).map(([sid, r]) => ({ subject: subjects.get(sid)!, percent: r.percent }));
      const average = Math.round((list.reduce((a, b) => a + b.percent, 0) / list.length) * 10) / 10;
      return { studentId, ...info.get(studentId)!, average, subjects: list, weak: list.filter((s) => s.percent < threshold) };
    });
    const subjectAverages = [...subjects.entries()].map(([sid, name]) => {
      const vals = [...students.values()].map((r) => r[sid]?.percent).filter((v): v is number => v !== undefined);
      return { subject: name, average: Math.round((vals.reduce((a, b) => a + b, 0) / (vals.length || 1)) * 10) / 10, below: vals.filter((v) => v < threshold).length, students: vals.length };
    });
    return {
      threshold,
      subjectAverages,
      students: rows.sort((a, b) => b.weak.length - a.weak.length || a.average - b.average),
      needingSupport: rows.filter((r) => r.weak.length).length,
    };
  }
}

@Controller('report-cards')
export class ReportCardsController {
  constructor(
    @InjectRepository(ReportBatch) private batches: Repository<ReportBatch>,
    @InjectRepository(MarkSheet) private sheets: Repository<MarkSheet>,
    @InjectRepository(SchoolClass) private classes: Repository<SchoolClass>,
    @InjectRepository(Term) private terms: Repository<Term>,
    @InjectRepository(Student) private students: Repository<Student>,
    private audit: AuditService,
  ) {}

  /** Finalized reports are visible to viewers; work in progress only to those acting on it. */
  private visibleStatuses(actor: Actor): string[] {
    const set = new Set<string>();
    if (can(actor, 'reportcards.view')) set.add('APPROVED');
    if (can(actor, 'reportcards.generate')) ['GENERATED', 'SUBMITTED', 'REJECTED', 'APPROVED'].forEach((s) => set.add(s));
    if (can(actor, 'reportcards.approve')) ['SUBMITTED', 'REJECTED', 'APPROVED'].forEach((s) => set.add(s));
    return [...set];
  }

  @Get()
  @Perms('reportcards.view', 'reportcards.generate', 'reportcards.approve')
  async list(@Query() q: Record<string, string>, @CurrentUser() actor: Actor) {
    const rows = await this.batches.find({
      where: { status: In(this.visibleStatuses(actor)) as never, ...(q.termId ? { term: { id: q.termId } } : {}) },
      relations: { schoolClass: { level: true }, term: true },
      order: { updatedAt: 'DESC' },
    });
    const scoped = can(actor, 'reportcards.generate') && !can(actor, 'reportcards.approve') && actor.scope;
    return rows
      .filter((r) => !scoped || r.status === 'APPROVED' || r.schoolClass.level.section === actor.scope)
      .map(({ data, ...r }) => ({ ...r, students: (data as { cards?: unknown[] })?.cards?.length ?? 0 }));
  }

  @Post('generate')
  @Perms('reportcards.generate')
  async generate(@Body() body: { classId: string; termId: string }, @CurrentUser() actor: Actor) {
    const [cls, term] = await Promise.all([
      this.classes.findOne({ where: { id: body?.classId } }).catch(() => null),
      this.terms.findOne({ where: { id: body?.termId } }).catch(() => null),
    ]);
    if (!cls || !term) throw new BadRequestException('Choose a class and a term');
    assertScope(actor, cls);
    const existing = await this.batches.findOne({ where: { schoolClass: { id: cls.id }, term: { id: term.id } } });
    if (existing && (existing.status === 'SUBMITTED' || existing.status === 'APPROVED'))
      throw new BadRequestException(existing.status === 'APPROVED' ? 'These report cards are already final' : 'These report cards are waiting for the Head Teacher');

    const sheets = await this.sheets.find({ where: { schoolClass: { id: cls.id }, term: { id: term.id } }, relations: { subject: true, marks: { student: true } } });
    const pending = sheets.filter((s) => s.status !== 'VERIFIED');
    if (!sheets.length) throw new BadRequestException('No marks have been recorded for this class and term');
    if (pending.length)
      throw new BadRequestException(`${pending.length} mark sheet(s) are not verified yet (${pending.map((s) => `${s.subject.name} – ${s.assessment}`).slice(0, 5).join(', ')})`);

    const { subjects, students } = aggregate(sheets);
    const roster = await this.students.find({ where: { id: In([...students.keys()]) } });
    const cards = roster.map((s) => {
      const results = students.get(s.id)!;
      const vals = Object.values(results);
      const average = Math.round((vals.reduce((a, b) => a + b.percent, 0) / vals.length) * 10) / 10;
      return { studentId: s.id, regNo: s.regNo, name: `${s.lastName} ${s.firstName}`, results, average, rank: 0 };
    });
    cards.sort((a, b) => b.average - a.average);
    cards.forEach((c, i) => (c.rank = i && cards[i - 1].average === c.average ? cards[i - 1].rank : i + 1));
    const data = {
      generatedAt: new Date().toISOString(),
      subjects: [...subjects.entries()].map(([id, name]) => ({ id, name })),
      classAverage: Math.round((cards.reduce((a, b) => a + b.average, 0) / (cards.length || 1)) * 10) / 10,
      cards,
    };
    const from = existing?.status ?? '';
    const batch = await this.batches.save(
      Object.assign(existing ?? this.batches.create({ schoolClass: cls, term }), { status: 'GENERATED', data, generatedByName: actor.fullName, decisionNote: existing?.decisionNote ?? '' }),
    );
    await this.audit.event(actor, 'REPORT', batch.id, existing ? 'REGENERATED' : 'GENERATED', from, 'GENERATED');
    return { id: batch.id, status: batch.status };
  }

  private async load(id: string, actor: Actor) {
    const batch = await this.batches.findOne({ where: { id }, relations: { schoolClass: { level: true }, term: true } });
    if (!batch || !this.visibleStatuses(actor).includes(batch.status)) throw new NotFoundException('Report cards not found');
    return batch;
  }

  @Get(':id')
  @Perms('reportcards.view', 'reportcards.generate', 'reportcards.approve')
  async one(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    const batch = await this.load(id, actor);
    return { ...batch, history: await this.audit.history('REPORT', id) };
  }

  @Post(':id/submit')
  @Perms('reportcards.generate')
  async submit(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    const batch = await this.load(id, actor);
    assertScope(actor, batch.schoolClass);
    if (batch.status !== 'GENERATED') throw new BadRequestException(batch.status === 'REJECTED' ? 'Correct and regenerate the report cards before resubmitting' : 'These report cards were already submitted');
    await this.batches.update(id, { status: 'SUBMITTED' });
    await this.audit.event(actor, 'REPORT', id, 'SUBMITTED', 'GENERATED', 'SUBMITTED');
    return { id, status: 'SUBMITTED' };
  }

  /** Final review. Only the Head Teacher's permission can approve or reject. */
  @Post(':id/decision')
  @Perms('reportcards.approve')
  async decide(@Param('id', ParseUUIDPipe) id: string, @Body() body: { decision: 'APPROVE' | 'REJECT'; note?: string }, @CurrentUser() actor: Actor) {
    const batch = await this.load(id, actor);
    if (batch.status !== 'SUBMITTED') throw new BadRequestException('Only submitted report cards can be reviewed');
    const note = String(body?.note ?? '').trim();
    if (body?.decision !== 'APPROVE' && body?.decision !== 'REJECT') throw new BadRequestException('Choose approve or reject');
    if (body.decision === 'REJECT' && !note) throw new BadRequestException('Explain what needs to be corrected');
    const to = body.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    await this.batches.update(id, { status: to, decisionNote: note });
    await this.audit.event(actor, 'REPORT', id, to, 'SUBMITTED', to, note);
    return { id, status: to };
  }
}
