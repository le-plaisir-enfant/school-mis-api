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
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AuditService } from '../common/audit.js';
import { type Actor, CurrentUser, Perms, Public, can } from '../common/auth.js';
import { csv, guardDb, paginate, parseCsv, pick } from '../common/crud.js';
import { AcademicYear, Application, Enrollment, Guardian, SchoolClass, Student } from '../entities/school.js';

const STUDENT_FIELDS = { fields: ['firstName', 'lastName', 'gender', 'dateOfBirth', 'nationality', 'address', 'status', 'preparedBy', 'notes'] };
const GUARDIAN_FIELDS = { fields: ['fullName', 'relationship', 'phone', 'email', 'address', 'isPrimary'] };
const CSV_COLUMNS = ['regNo', 'firstName', 'lastName', 'gender', 'dateOfBirth', 'nationality', 'address', 'class', 'status', 'guardianName', 'guardianRelationship', 'guardianPhone', 'guardianEmail', 'preparedBy'];

@Controller('students')
export class StudentsController {
  constructor(
    @InjectRepository(Student) private students: Repository<Student>,
    @InjectRepository(Guardian) private guardians: Repository<Guardian>,
    @InjectRepository(Enrollment) private enrollments: Repository<Enrollment>,
    @InjectRepository(SchoolClass) private classes: Repository<SchoolClass>,
    @InjectRepository(AcademicYear) private years: Repository<AcademicYear>,
    private db: DataSource,
  ) {}

  private filter(q: Record<string, string>) {
    return (qb: ReturnType<Repository<Student>['createQueryBuilder']>) => {
      // Filtering by a past academic year uses the enrollment history.
      if (q.academicYearId) {
        qb.innerJoin('e.enrollments', 'enr', 'enr.academicYearId = :ay', { ay: q.academicYearId });
        if (q.classId) qb.andWhere('enr.schoolClassId = :cls', { cls: q.classId });
      } else if (q.classId) qb.andWhere('currentClass.id = :cls', { cls: q.classId });
    };
  }

  @Get()
  @Perms('students.view')
  list(@Query() q: Record<string, string>) {
    return paginate(
      this.students,
      q,
      { relations: ['currentClass', 'currentClass.level'], search: ['firstName', 'lastName', 'regNo'], filters: { status: 'status', gender: 'gender', section: 'level.section' }, defaultSort: ['lastName', 'ASC'] },
      this.filter(q),
    );
  }

  @Get('export')
  @Perms('students.transfer')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="students.csv"')
  async export(@Query() q: Record<string, string>) {
    const { items } = await paginate(
      this.students,
      { ...q, page: '1', limit: '5000' },
      { relations: ['currentClass', 'currentClass.level', 'guardians'], search: ['firstName', 'lastName', 'regNo'], filters: { status: 'status' }, defaultSort: ['lastName', 'ASC'] },
      this.filter(q),
    );
    return (
      '﻿' +
      csv(
        items.map((s) => {
          const g = s.guardians?.find((x) => x.isPrimary) ?? s.guardians?.[0];
          return { ...s, class: s.currentClass?.name, guardianName: g?.fullName, guardianRelationship: g?.relationship, guardianPhone: g?.phone, guardianEmail: g?.email };
        }),
        CSV_COLUMNS,
      )
    );
  }

  private async nextRegNo() {
    const year = new Date().getFullYear();
    const last = await this.students
      .createQueryBuilder('s')
      .where('s.regNo LIKE :p', { p: `LPE-${year}-%` })
      .orderBy('s.regNo', 'DESC')
      .getOne();
    return `LPE-${year}-${String(Number(last?.regNo.split('-')[2] ?? 0) + 1).padStart(4, '0')}`;
  }

  private async enroll(student: Student, classId: string | null | undefined) {
    if (!classId) return;
    const cls = await this.classes.findOne({ where: { id: classId } }).catch(() => null);
    if (!cls) throw new BadRequestException('Select a valid class');
    student.currentClass = cls;
    await this.students.save(student);
    const year = await this.years.findOne({ where: { isCurrent: true } });
    if (!year) return;
    const existing = await this.enrollments.findOne({ where: { student: { id: student.id }, academicYear: { id: year.id } } });
    await this.enrollments.save(Object.assign(existing ?? this.enrollments.create({ student, academicYear: year }), { schoolClass: cls }));
  }

  async register(body: Record<string, unknown>, actor: Actor) {
    const data = pick(body, STUDENT_FIELDS) as Partial<Student>;
    if (!String(data.firstName ?? '').trim() || !String(data.lastName ?? '').trim()) throw new BadRequestException('First and last name are required');
    const student = await guardDb(async () =>
      this.students.save(
        this.students.create({ ...data, regNo: String(body.regNo ?? '').trim() || (await this.nextRegNo()), enteredBy: { id: actor.id }, preparedBy: data.preparedBy || actor.fullName }),
      ),
    );
    await this.enroll(student, body.classId as string);
    const g = (body.guardian ?? {}) as Record<string, unknown>;
    if (String(g.fullName ?? '').trim()) await this.guardians.save(this.guardians.create({ ...pick(g, GUARDIAN_FIELDS), student, isPrimary: true }));
    return student;
  }

  @Post()
  @Perms('students.manage')
  create(@Body() body: Record<string, unknown>, @CurrentUser() actor: Actor) {
    return this.register(body ?? {}, actor);
  }

  /** CSV import. Rows are validated first; nothing is saved if any row is invalid. */
  @Post('import')
  @Perms('students.transfer')
  async import(@Body() body: { csv: string }, @CurrentUser() actor: Actor) {
    const rows = parseCsv(String(body?.csv ?? ''));
    if (!rows.length) throw new BadRequestException('The file has no rows. Expected columns: ' + CSV_COLUMNS.join(', '));
    if (rows.length > 1000) throw new BadRequestException('Import at most 1000 students at a time');
    const classes = await this.classes.find();
    const errors: string[] = [];
    rows.forEach((r, i) => {
      if (!r.firstName || !r.lastName) errors.push(`Row ${i + 2}: firstName and lastName are required`);
      if (r.class && !classes.some((c) => c.name.toLowerCase() === r.class.toLowerCase())) errors.push(`Row ${i + 2}: class "${r.class}" does not exist`);
      if (r.dateOfBirth && !/^\d{4}-\d{2}-\d{2}$/.test(r.dateOfBirth)) errors.push(`Row ${i + 2}: dateOfBirth must be YYYY-MM-DD`);
    });
    if (errors.length) throw new BadRequestException({ message: 'Import rejected, fix these rows and try again', errors: errors.slice(0, 30) });
    let created = 0;
    for (const r of rows) {
      await this.register(
        {
          ...r,
          dateOfBirth: r.dateOfBirth || null,
          status: r.status || 'ACTIVE',
          classId: classes.find((c) => c.name.toLowerCase() === (r.class ?? '').toLowerCase())?.id,
          guardian: { fullName: r.guardianName, relationship: r.guardianRelationship, phone: r.guardianPhone, email: r.guardianEmail },
        },
        actor,
      );
      created++;
    }
    return { created };
  }

  @Get(':id')
  @Perms('students.view')
  async one(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    const s = await this.students.findOne({
      where: { id },
      relations: { currentClass: { level: true }, enteredBy: true, guardians: true, enrollments: { schoolClass: true, academicYear: true } },
    });
    if (!s) throw new NotFoundException('Student not found');
    const enteredBy = s.enteredBy ? { id: s.enteredBy.id, fullName: s.enteredBy.fullName } : null;
    // Guardian contact details need their own permission.
    return { ...s, enteredBy, guardians: can(actor, 'guardians.view') ? s.guardians : [] };
  }

  @Patch(':id')
  @Perms('students.manage')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>) {
    const s = await this.students.findOne({ where: { id }, relations: { currentClass: true } });
    if (!s) throw new NotFoundException('Student not found');
    await guardDb(() => this.students.save(Object.assign(s, pick(body ?? {}, STUDENT_FIELDS))));
    if (body?.classId && body.classId !== s.currentClass?.id) await this.enroll(s, body.classId as string);
    return { id };
  }

  /** Move a whole class into another class for a new academic year, keeping history. */
  @Post('promote')
  @Perms('students.manage')
  async promote(@Body() body: { fromClassId: string; toClassId: string; academicYearId: string; studentIds?: string[] }) {
    const [to, year] = await Promise.all([
      this.classes.findOne({ where: { id: body?.toClassId } }).catch(() => null),
      this.years.findOne({ where: { id: body?.academicYearId } }).catch(() => null),
    ]);
    if (!to || !year || !body?.fromClassId) throw new BadRequestException('Choose the current class, the new class and the academic year');
    const list = await this.students.find({ where: { currentClass: { id: body.fromClassId }, status: 'ACTIVE' } });
    const chosen = body.studentIds?.length ? list.filter((s) => body.studentIds!.includes(s.id)) : list;
    await this.db.transaction(async (tx) => {
      for (const s of chosen) {
        const existing = await tx.findOne(Enrollment, { where: { student: { id: s.id }, academicYear: { id: year.id } } });
        await tx.save(Enrollment, Object.assign(existing ?? tx.create(Enrollment, { student: s, academicYear: year }), { schoolClass: to }));
        await tx.update(Student, s.id, { currentClass: { id: to.id } });
      }
    });
    return { moved: chosen.length };
  }

  @Post(':id/guardians')
  @Perms('students.manage')
  async addGuardian(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>) {
    if (!String(body?.fullName ?? '').trim()) throw new BadRequestException('Guardian name is required');
    if (!(await this.students.existsBy({ id }))) throw new NotFoundException('Student not found');
    return this.guardians.save(this.guardians.create({ ...pick(body, GUARDIAN_FIELDS), student: { id } }));
  }

  @Patch('guardians/:gid')
  @Perms('students.manage')
  async editGuardian(@Param('gid', ParseUUIDPipe) gid: string, @Body() body: Record<string, unknown>) {
    const g = await this.guardians.findOne({ where: { id: gid } });
    if (!g) throw new NotFoundException('Guardian not found');
    return this.guardians.save(Object.assign(g, pick(body ?? {}, GUARDIAN_FIELDS)));
  }

  @Delete('guardians/:gid')
  @Perms('students.manage')
  async removeGuardian(@Param('gid', ParseUUIDPipe) gid: string) {
    await this.guardians.delete(gid);
    return { id: gid, deleted: true };
  }
}

const APPLICATION_FIELDS = {
  fields: ['childFirstName', 'childLastName', 'gender', 'dateOfBirth', 'nationality', 'levelApplied', 'guardianName', 'relationship', 'guardianPhone', 'guardianEmail', 'address', 'message'],
};

@Controller('applications')
export class ApplicationsController {
  constructor(
    @InjectRepository(Application) private apps: Repository<Application>,
    private students: StudentsController,
    private audit: AuditService,
  ) {}

  /** Public endpoint used by the website's admission form. */
  @Public()
  @Post()
  async submit(@Body() body: Record<string, unknown>) {
    const data = pick(body ?? {}, APPLICATION_FIELDS) as Record<string, unknown>;
    for (const f of ['childFirstName', 'childLastName', 'guardianName', 'guardianPhone'])
      if (!String(data[f] ?? '').trim()) throw new BadRequestException(`${f} is required`);
    for (const [k, v] of Object.entries(data)) if (typeof v !== 'string' && v !== null) throw new BadRequestException(`${k} must be text`);
    for (const [k, v] of Object.entries(data)) if (typeof v === 'string' && v.length > 2000) throw new BadRequestException(`${k} is too long`);
    const saved = await guardDb(() => this.apps.save(this.apps.create(data)));
    return { id: saved.id, message: 'Your application has been received. The school will contact you.' };
  }

  @Get()
  @Perms('admissions.view')
  list(@Query() q: Record<string, string>) {
    return paginate(this.apps, q, { search: ['childFirstName', 'childLastName', 'guardianName', 'guardianPhone'], filters: { status: 'status', levelApplied: 'levelApplied' } });
  }

  @Get(':id/history')
  @Perms('admissions.view')
  history(@Param('id', ParseUUIDPipe) id: string) {
    return this.audit.history('APPLICATION', id);
  }

  /** Approve (optionally registering the student), reject or mark for follow-up. */
  @Post(':id/decision')
  @Perms('admissions.manage')
  async decide(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { status: Application['status']; note?: string; classId?: string },
    @CurrentUser() actor: Actor,
  ) {
    const app = await this.apps.findOne({ where: { id } });
    if (!app) throw new NotFoundException('Application not found');
    if (!['FOLLOW_UP', 'APPROVED', 'REJECTED'].includes(body?.status)) throw new BadRequestException('Choose approve, reject or follow up');
    if (app.status === 'APPROVED') throw new BadRequestException('This application was already approved');
    const from = app.status;
    if (body.status === 'APPROVED') {
      const student = await this.students.register(
        {
          firstName: app.childFirstName,
          lastName: app.childLastName,
          gender: app.gender,
          dateOfBirth: app.dateOfBirth,
          nationality: app.nationality || 'Rwandan',
          address: app.address,
          preparedBy: `Online application (${app.guardianName})`,
          classId: body.classId,
          guardian: { fullName: app.guardianName, relationship: app.relationship, phone: app.guardianPhone, email: app.guardianEmail, address: app.address },
        },
        actor,
      );
      app.studentId = student.id;
    }
    app.status = body.status;
    if (body.note) app.staffNotes = body.note;
    await this.apps.save(app);
    await this.audit.event(actor, 'APPLICATION', id, body.status, from, body.status, body.note ?? '');
    return app;
  }
}
