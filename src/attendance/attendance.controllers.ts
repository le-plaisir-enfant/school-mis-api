import { BadRequestException, Body, Controller, ForbiddenException, Get, Post, Query } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { type Actor, CurrentUser, Perms, can } from '../common/auth.js';
import { guardDb } from '../common/crud.js';
import { User } from '../entities/core.js';
import { StudentAttendance, TeacherAttendance } from '../entities/operations.js';
import { SchoolClass, Student, TeacherAssignment } from '../entities/school.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const STUDENT_STATUSES = ['PRESENT', 'ABSENT', 'LATE', 'EXCUSED'];
const TEACHER_STATUSES = ['PRESENT', 'ABSENT', 'LATE', 'PERMISSION'];

const tally = (rows: { status: string }[], statuses: string[]) =>
  Object.fromEntries(statuses.map((s) => [s, rows.filter((r) => r.status === s).length]));

@Controller('attendance')
export class AttendanceController {
  constructor(
    @InjectRepository(StudentAttendance) private records: Repository<StudentAttendance>,
    @InjectRepository(Student) private students: Repository<Student>,
    @InjectRepository(TeacherAssignment) private assignments: Repository<TeacherAssignment>,
    @InjectRepository(SchoolClass) private classes: Repository<SchoolClass>,
  ) {}

  /** A teacher records attendance only for a class and a subject they are assigned to. */
  private async assertTeaches(actor: Actor, classId: string, subjectId: string) {
    if (can(actor, 'academics.manage')) return;
    const cls = await this.classes.findOne({ where: { id: classId } }).catch(() => null);
    const ok =
      cls &&
      (await this.assignments
        .findOne({ where: { teacher: { id: actor.id }, level: { id: cls.level.id }, subject: { id: subjectId }, academicYear: { isCurrent: true } } })
        .catch(() => null));
    if (!ok) throw new ForbiddenException('You can only record attendance for the classes and subjects assigned to you');
  }

  /** The register for one lesson: every active student with their saved status, if any. */
  @Get('lesson')
  @Perms('attendance.record', 'attendance.view')
  async lesson(@Query() q: Record<string, string>) {
    if (!q.classId || !DATE.test(q.date ?? '')) throw new BadRequestException('Choose a class and a date');
    const lesson = Number(q.lesson) || 1;
    const [students, saved] = await Promise.all([
      this.students.find({ where: { currentClass: { id: q.classId }, status: 'ACTIVE' }, order: { lastName: 'ASC', firstName: 'ASC' } }),
      this.records.find({ where: { schoolClass: { id: q.classId }, date: q.date, lesson }, relations: { student: true, subject: true, teacher: true } }),
    ]);
    const by = new Map(saved.map((r) => [r.student.id, r]));
    return {
      recorded: saved.length > 0,
      subject: saved[0]?.subject ?? null,
      teacher: saved[0] ? saved[0].teacher.fullName : null,
      rows: students.map((s) => ({ studentId: s.id, regNo: s.regNo, name: `${s.lastName} ${s.firstName}`, status: by.get(s.id)?.status ?? 'PRESENT', note: by.get(s.id)?.note ?? '' })),
    };
  }

  @Post('lesson')
  @Perms('attendance.record')
  async record(
    @Body() body: { classId: string; subjectId: string; date: string; lesson: number; rows: { studentId: string; status: string; note?: string }[] },
    @CurrentUser() actor: Actor,
  ) {
    const lesson = Number(body?.lesson) || 1;
    if (!body?.classId || !body.subjectId || !DATE.test(body.date ?? '') || !Array.isArray(body.rows) || !body.rows.length)
      throw new BadRequestException('Class, subject, date and at least one student are required');
    if (body.date > new Date(Date.now() + 86400_000).toISOString().slice(0, 10)) throw new BadRequestException('Attendance cannot be recorded for a future date');
    if (body.rows.some((r) => !STUDENT_STATUSES.includes(r.status))) throw new BadRequestException('Invalid attendance status');
    await this.assertTeaches(actor, body.classId, body.subjectId);
    // A lesson already recorded by another teacher is not overwritten.
    const other = await this.records.findOne({ where: { schoolClass: { id: body.classId }, date: body.date, lesson }, relations: { teacher: true } });
    if (other && other.teacher.id !== actor.id && !can(actor, 'academics.manage'))
      throw new ForbiddenException(`Lesson ${lesson} was already recorded by ${other.teacher.fullName}`);
    await guardDb(() =>
      this.records.upsert(
        body.rows.map((r) => ({
          student: { id: r.studentId },
          schoolClass: { id: body.classId },
          subject: { id: body.subjectId },
          teacher: { id: other?.teacher.id ?? actor.id },
          date: body.date,
          lesson,
          status: r.status as StudentAttendance['status'],
          note: String(r.note ?? '').slice(0, 200),
        })),
        ['student', 'date', 'lesson', 'schoolClass'],
      ),
    );
    return { saved: body.rows.length };
  }

  /**
   * History over a date range, with totals. Filters: student, class, subject, teacher, status, lesson.
   * Someone who can only record attendance (a teacher) sees the lessons they recorded themselves.
   */
  @Get('history')
  @Perms('attendance.view', 'attendance.record')
  async history(@Query() q: Record<string, string>, @CurrentUser() actor: Actor) {
    const dated = DATE.test(q.from ?? '') || DATE.test(q.to ?? '');
    if (!q.studentId && !q.classId && !dated) throw new BadRequestException('Choose a class, a student or a period');
    const qb = this.records
      .createQueryBuilder('a')
      .leftJoinAndSelect('a.student', 's')
      .leftJoinAndSelect('a.schoolClass', 'c')
      .leftJoinAndSelect('a.subject', 'sub')
      .leftJoinAndSelect('a.teacher', 't')
      .orderBy('a.date', 'DESC')
      .addOrderBy('a.lesson', 'ASC');
    if (q.studentId) qb.andWhere('s.id = :sid', { sid: q.studentId });
    if (q.classId) qb.andWhere('c.id = :cid', { cid: q.classId });
    if (q.subjectId) qb.andWhere('sub.id = :subid', { subid: q.subjectId });
    if (q.teacherId) qb.andWhere('t.id = :tid', { tid: q.teacherId });
    if (STUDENT_STATUSES.includes(q.status)) qb.andWhere('a.status = :status', { status: q.status });
    if (Number(q.lesson) > 0) qb.andWhere('a.lesson = :lesson', { lesson: Number(q.lesson) });
    if (q.search?.trim()) qb.andWhere("(s.lastName || ' ' || s.firstName || ' ' || s.lastName || ' ' || s.regNo) ILIKE :search", { search: `%${q.search.trim()}%` });
    if (!can(actor, 'attendance.view')) qb.andWhere('t.id = :me', { me: actor.id });
    if (DATE.test(q.from ?? '')) qb.andWhere('a.date >= :from', { from: q.from });
    if (DATE.test(q.to ?? '')) qb.andWhere('a.date <= :to', { to: q.to });
    const rows = await qb.take(5000).getMany();
    const perStudent = new Map<string, { studentId: string; name: string; regNo: string; rows: { status: string }[] }>();
    for (const r of rows) {
      const e = perStudent.get(r.student.id) ?? { studentId: r.student.id, name: `${r.student.lastName} ${r.student.firstName}`, regNo: r.student.regNo, rows: [] };
      e.rows.push(r);
      perStudent.set(r.student.id, e);
    }
    return {
      totals: tally(rows, STUDENT_STATUSES),
      students: [...perStudent.values()]
        .map(({ rows: list, ...s }) => ({ ...s, ...tally(list, STUDENT_STATUSES), lessons: list.length, rate: Math.round((list.filter((x) => x.status === 'PRESENT' || x.status === 'LATE').length / list.length) * 100) }))
        .sort((a, b) => a.rate - b.rate),
      records: rows.slice(0, 500).map((r) => ({
        id: r.id,
        date: r.date,
        lesson: r.lesson,
        status: r.status,
        note: r.note,
        student: `${r.student.lastName} ${r.student.firstName}`,
        className: r.schoolClass.name,
        subject: r.subject.name,
        teacher: r.teacher.fullName,
      })),
    };
  }
}

@Controller('teacher-attendance')
export class TeacherAttendanceController {
  constructor(
    @InjectRepository(TeacherAttendance) private records: Repository<TeacherAttendance>,
    @InjectRepository(User) private users: Repository<User>,
  ) {}

  private teachers() {
    return this.users
      .createQueryBuilder('u')
      .leftJoinAndSelect('u.role', 'role')
      .where("u.status <> 'INACTIVE' AND role.key = 'TEACHER'")
      .orderBy('u.fullName')
      .getMany();
  }

  @Get('day')
  @Perms('teacher_attendance.view', 'teacher_attendance.manage')
  async day(@Query('date') date: string) {
    if (!DATE.test(date ?? '')) throw new BadRequestException('Choose a date');
    const [teachers, saved] = await Promise.all([this.teachers(), this.records.find({ where: { date }, relations: { teacher: true } })]);
    const by = new Map(saved.map((r) => [r.teacher.id, r]));
    return {
      recorded: saved.length > 0,
      rows: teachers.map((t) => {
        const r = by.get(t.id);
        return { teacherId: t.id, name: t.fullName, status: r?.status ?? 'PRESENT', note: r?.note ?? '', recorded: !!r, recordedAt: r ? (r.recordedAt ?? r.updatedAt) : null, recordedByName: r?.recordedByName ?? '' };
      }),
    };
  }

  @Post('day')
  @Perms('teacher_attendance.manage')
  async save(@Body() body: { date: string; rows: { teacherId: string; status: string; note?: string }[] }, @CurrentUser() actor: Actor) {
    if (!DATE.test(body?.date ?? '') || !Array.isArray(body.rows) || !body.rows.length) throw new BadRequestException('Date and attendance rows are required');
    if (body.date > new Date(Date.now() + 86400_000).toISOString().slice(0, 10)) throw new BadRequestException('Attendance cannot be recorded for a future date');
    if (body.rows.some((r) => !TEACHER_STATUSES.includes(r.status))) throw new BadRequestException('Invalid attendance status');
    // The time is kept per teacher: a row that did not change keeps the moment it was first marked.
    const saved = await this.records.find({ where: { date: body.date }, relations: { teacher: true } });
    const before = new Map(saved.map((r) => [r.teacher.id, r]));
    const now = new Date();
    const changed = body.rows
      .map((r) => ({ teacherId: r.teacherId, status: r.status as TeacherAttendance['status'], note: String(r.note ?? '').slice(0, 200) }))
      .filter((r) => before.get(r.teacherId)?.status !== r.status || before.get(r.teacherId)?.note !== r.note);
    if (changed.length)
      await guardDb(() =>
        this.records.upsert(
          changed.map((r) => ({ teacher: { id: r.teacherId }, date: body.date, status: r.status, note: r.note, recordedByName: actor.fullName, recordedAt: now })),
          ['teacher', 'date'],
        ),
      );
    return { saved: body.rows.length, changed: changed.length, recordedAt: now };
  }

  /** Every record with the date and time it was marked and by whom, for the Head Teacher to follow up. */
  @Get('log')
  @Perms('teacher_attendance.view', 'teacher_attendance.manage')
  async log(@Query() q: Record<string, string>) {
    const qb = this.records.createQueryBuilder('a').leftJoinAndSelect('a.teacher', 't').orderBy('a.date', 'DESC').addOrderBy('t.fullName', 'ASC');
    if (DATE.test(q.from ?? '')) qb.andWhere('a.date >= :from', { from: q.from });
    if (DATE.test(q.to ?? '')) qb.andWhere('a.date <= :to', { to: q.to });
    if (q.teacherId) qb.andWhere('t.id = :tid', { tid: q.teacherId });
    if (TEACHER_STATUSES.includes(q.status)) qb.andWhere('a.status = :status', { status: q.status });
    const rows = await guardDb(() => qb.take(1000).getMany());
    return {
      totals: tally(rows, TEACHER_STATUSES),
      records: rows.map((r) => ({ id: r.id, date: r.date, teacherId: r.teacher.id, teacher: r.teacher.fullName, status: r.status, note: r.note, recordedAt: r.recordedAt ?? r.updatedAt, recordedByName: r.recordedByName })),
    };
  }

  /** Monthly statistics per teacher: days present, absent, late, approved permissions. */
  @Get('monthly')
  @Perms('teacher_attendance.view', 'teacher_attendance.manage')
  async monthly(@Query('month') month: string) {
    if (!/^\d{4}-\d{2}$/.test(month ?? '')) throw new BadRequestException('Choose a month (YYYY-MM)');
    const [y, m] = month.split('-').map(Number);
    const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    const rows = await this.records
      .createQueryBuilder('a')
      .leftJoinAndSelect('a.teacher', 't')
      .where('a.date BETWEEN :start AND :end', { start: `${month}-01`, end })
      .getMany();
    const teachers = await this.teachers();
    return {
      month,
      totals: tally(rows, TEACHER_STATUSES),
      teachers: teachers.map((t) => {
        const mine = rows.filter((r) => r.teacher.id === t.id);
        return { teacherId: t.id, name: t.fullName, days: mine.length, ...tally(mine, TEACHER_STATUSES) };
      }),
    };
  }
}
