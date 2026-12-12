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
import { createHmac, timingSafeEqual } from 'node:crypto';
import { In, Repository } from 'typeorm';
import { AuditService } from '../common/audit.js';
import { type Actor, CurrentUser, Perms, Public, can, jwtSecret } from '../common/auth.js';
import { guardDb } from '../common/crud.js';
import { ASSESSMENTS, Mark, MarkSheet, Message, ReportBatch, type SheetStatus, StudentAttendance } from '../entities/operations.js';
import { Guardian, SchoolClass, Student, TeacherAssignment, Term } from '../entities/school.js';
import { APPRECIATIONS, type CourseKind, type ReportTemplate, type TemplateCourse, assessmentMax, courseKind, templateOf } from './report-templates.js';

const SHEET_RELATIONS = { schoolClass: { level: true }, subject: true, term: true, teacher: true } as const;

/** Academic Administrators are limited to their section (Lower / Upper Primary). */
function assertScope(actor: Actor, cls: SchoolClass) {
  if (actor.scope && cls.level?.section !== actor.scope)
    throw new ForbiddenException('This class is outside the section you are responsible for');
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The line of the class's report booklet for a subject, if the booklet has one. */
function courseOf(cls: SchoolClass, subjectName: string): { template: ReportTemplate; course: TemplateCourse } | null {
  const template = templateOf(cls.level?.reportTemplate);
  const course = template?.courses.find((c) => sameName(c.name, subjectName));
  return template && course ? { template, course } : null;
}

const sheetKind = (sheet: MarkSheet): CourseKind | null => {
  const found = courseOf(sheet.schoolClass, sheet.subject.name);
  return found ? courseKind(found.course) : null;
};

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
    @InjectRepository(SchoolClass) private classes: Repository<SchoolClass>,
    private audit: AuditService,
  ) {}

  /**
   * Classes and subjects the signed-in teacher is assigned to. An assignment covers a level,
   * so it gives one line per class of that level, with how the subject is marked there.
   */
  @Get('my-assignments')
  @Perms('marks.enter', 'attendance.record')
  async myAssignments(@CurrentUser() actor: Actor) {
    const [mine, classes] = await Promise.all([
      this.assignments.find({ where: { teacher: { id: actor.id }, academicYear: { isCurrent: true } }, relations: { level: true, subject: true, academicYear: true } }),
      this.classes.find({ order: { name: 'ASC' } }),
    ]);
    return mine.flatMap((a) =>
      classes
        .filter((c) => c.level.id === a.level?.id)
        .map((schoolClass) => {
          const found = courseOf(schoolClass, a.subject.name);
          return {
            id: `${a.id}:${schoolClass.id}`,
            schoolClass: { id: schoolClass.id, name: schoolClass.name, level: schoolClass.level },
            subject: a.subject,
            academicYear: a.academicYear,
            kind: found ? courseKind(found.course) : null,
            assessments: found ? ASSESSMENTS.filter((x) => assessmentMax(found.course, x) !== undefined).map((x) => ({ assessment: x, maxScore: assessmentMax(found.course, x)! })) : [],
          };
        }),
    );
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
    return rows.map((s) => ({ ...s, kind: sheetKind(s), teacher: { id: s.teacher.id, fullName: s.teacher.fullName } }));
  }

  @Post('sheets')
  @Perms('marks.enter')
  async create(@Body() body: Record<string, string>, @CurrentUser() actor: Actor) {
    const [term, cls] = await Promise.all([
      this.terms.findOne({ where: { id: body?.termId } }).catch(() => null),
      this.classes.findOne({ where: { id: body?.classId } }).catch(() => null),
    ]);
    const assessment = String(body?.assessment ?? '').toUpperCase() as (typeof ASSESSMENTS)[number];
    if (!term || !cls || !ASSESSMENTS.includes(assessment)) throw new BadRequestException('Choose the class, the subject, the term and either the mid-term test or the exam');
    const assigned = await this.assignments
      .findOne({
        where: { teacher: { id: actor.id }, level: { id: cls.level.id }, subject: { id: body.subjectId }, academicYear: { id: term.academicYear.id } },
        relations: { subject: true },
      })
      .catch(() => null);
    if (!assigned) throw new ForbiddenException('You can only enter marks for classes and subjects assigned to you');
    const found = courseOf(cls, assigned.subject.name);
    if (!found) throw new BadRequestException(`${assigned.subject.name} is not on the report of ${cls.name}, so it has no marks to enter`);
    const maxScore = assessmentMax(found.course, assessment);
    if (maxScore === undefined) throw new BadRequestException(`${assigned.subject.name} is marked once a term in ${cls.name}: enter it as the exam`);
    return guardDb(() =>
      this.sheets.save(this.sheets.create({ schoolClass: { id: cls.id }, subject: { id: assigned.subject.id }, term, teacher: { id: actor.id }, assessment, maxScore })),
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
    const otherAssessment = sheet.assessment === 'MIDTERM' ? 'EXAM' : 'MIDTERM';
    const [students, marks, history, sibling] = await Promise.all([
      this.students.find({ where: { currentClass: { id: sheet.schoolClass.id }, status: 'ACTIVE' }, order: { lastName: 'ASC', firstName: 'ASC' } }),
      this.marks.find({ where: { sheet: { id } }, relations: { student: true } }),
      this.audit.history('MARKSHEET', id),
      // The other assessment of the same subject and term, shown next to this one.
      this.sheets.findOne({
        where: { schoolClass: { id: sheet.schoolClass.id }, subject: { id: sheet.subject.id }, term: { id: sheet.term.id }, assessment: otherAssessment },
        relations: { marks: { student: true } },
      }),
    ]);
    const found = courseOf(sheet.schoolClass, sheet.subject.name);
    const kind = found ? courseKind(found.course) : 'POINTS';
    const otherScores = new Map((sibling?.marks ?? []).map((m) => [m.student.id, m.score]));
    const byStudent = new Map(marks.map((m) => [m.student.id, m]));
    // Keep rows for students who have marks but have since left the class.
    const extra = marks.filter((m) => !students.some((s) => s.id === m.student.id)).map((m) => m.student);
    return {
      ...sheet,
      teacher: { id: sheet.teacher.id, fullName: sheet.teacher.fullName },
      editable: owner && (sheet.status === 'DRAFT' || sheet.status === 'REJECTED'),
      kind,
      /** Appreciation words, lowest first: a score of 1 is the first, 4 the last. */
      scale: kind === 'APPRECIATION' ? APPRECIATIONS[found?.template.language ?? 'en'] : null,
      other:
        kind === 'MT_EXAM'
          ? { assessment: otherAssessment, id: sibling?.id ?? null, status: sibling?.status ?? null, maxScore: sibling?.maxScore ?? (found ? assessmentMax(found.course, otherAssessment) : null) ?? null }
          : null,
      rows: [...students, ...extra].map((s) => ({
        studentId: s.id,
        regNo: s.regNo,
        name: `${s.lastName} ${s.firstName}`,
        score: byStudent.get(s.id)?.score ?? null,
        otherScore: otherScores.get(s.id) ?? null,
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
    const appreciation = sheetKind(sheet) === 'APPRECIATION';
    const rows = body.marks.map((m) => {
      const score = m.score === null || (m.score as unknown) === '' ? null : Number(m.score);
      if (score !== null && (!Number.isFinite(score) || score < 0 || score > sheet.maxScore))
        throw new BadRequestException(`Scores must be between 0 and ${sheet.maxScore}`);
      if (score !== null && appreciation && (!Number.isInteger(score) || score < 1)) throw new BadRequestException('Choose one of the appreciations');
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
    // Appreciations (Excellent, Good…) are not percentages, so they stay out of the performance figures.
    const sheets = (await qb.getMany()).filter((s) => sheetKind(s) !== 'APPRECIATION');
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

/** One line of a report card: mid-term and exam, or points, or an appreciation (4 best … 1). */
interface CardResult {
  mt?: number | null;
  exam?: number | null;
  total?: number | null;
  grade?: number | null;
}
interface Card {
  studentId: string;
  regNo: string;
  name: string;
  results: Record<string, CardResult>;
  totals: { mt: number; exam: number; total: number } | null;
  percent: number | null;
  /** Same as percent; kept for screens that read the older name. */
  average: number | null;
  rank: number;
  presence: string;
}
interface ReportData {
  version: 2;
  template: string;
  language: 'fr' | 'en';
  generatedAt: string;
  courses: (TemplateCourse & { kind: CourseKind })[];
  /** Maxima of the lessons that were marked this term (equal to the booklet's totals when all were). */
  max: { mt: number; exam: number; total: number };
  classSize: number;
  classAverage: number | null;
  cards: Card[];
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const sign = (batchId: string, studentId: string) => createHmac('sha256', jwtSecret()).update(`report:${batchId}:${studentId}`).digest('base64url').slice(0, 24);

@Controller()
export class ReportCardsController {
  constructor(
    @InjectRepository(ReportBatch) private batches: Repository<ReportBatch>,
    @InjectRepository(MarkSheet) private sheets: Repository<MarkSheet>,
    @InjectRepository(SchoolClass) private classes: Repository<SchoolClass>,
    @InjectRepository(Term) private terms: Repository<Term>,
    @InjectRepository(Student) private students: Repository<Student>,
    @InjectRepository(StudentAttendance) private attendance: Repository<StudentAttendance>,
    @InjectRepository(Guardian) private guardians: Repository<Guardian>,
    @InjectRepository(Message) private messages: Repository<Message>,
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

  @Get('report-cards')
  @Perms('reportcards.view', 'reportcards.generate', 'reportcards.approve')
  async list(@Query() q: Record<string, string>, @CurrentUser() actor: Actor) {
    const rows = await this.batches.find({
      where: { status: In(this.visibleStatuses(actor)) as never, ...(q.termId ? { term: { id: q.termId } } : {}), ...(q.classId ? { schoolClass: { id: q.classId } } : {}) },
      relations: { schoolClass: { level: true }, term: true },
      order: { updatedAt: 'DESC' },
    });
    return rows.map(({ data, ...r }) => ({ ...r, students: (data as { cards?: unknown[] })?.cards?.length ?? 0 }));
  }

  /** Classes of a term with the state of their marks, so the Academic Administrator sees what is ready. */
  @Get('report-cards/readiness')
  @Perms('reportcards.generate')
  async readiness(@Query('termId') termId: string) {
    if (!termId) throw new BadRequestException('Choose a term');
    const [classes, sheets, batches] = await guardDb(() =>
      Promise.all([
        this.classes.find({ order: { name: 'ASC' } }),
        this.sheets.find({ where: { term: { id: termId } }, relations: { schoolClass: true } }),
        this.batches.find({ where: { term: { id: termId } }, relations: { schoolClass: true } }),
      ]),
    );
    return classes
      .sort((a, b) => a.level.sortOrder - b.level.sortOrder || a.name.localeCompare(b.name))
      .map((c) => {
        const mine = sheets.filter((s) => s.schoolClass.id === c.id);
        const batch = batches.find((b) => b.schoolClass.id === c.id);
        return { classId: c.id, className: c.name, sheets: mine.length, verified: mine.filter((s) => s.status === 'VERIFIED').length, batchId: batch?.id ?? null, batchStatus: batch?.status ?? null };
      });
  }

  @Post('report-cards/generate')
  @Perms('reportcards.generate')
  async generate(@Body() body: { classId: string; termId: string }, @CurrentUser() actor: Actor) {
    const [cls, term] = await Promise.all([
      this.classes.findOne({ where: { id: body?.classId } }).catch(() => null),
      this.terms.findOne({ where: { id: body?.termId } }).catch(() => null),
    ]);
    if (!cls || !term) throw new BadRequestException('Choose a class and a term');
    assertScope(actor, cls);
    const template = templateOf(cls.level.reportTemplate);
    if (!template) throw new BadRequestException(`No report booklet is chosen for ${cls.level.name}. Choose one under Academics → Levels`);
    const existing = await this.batches.findOne({ where: { schoolClass: { id: cls.id }, term: { id: term.id } } });
    if (existing && (existing.status === 'SUBMITTED' || existing.status === 'APPROVED'))
      throw new BadRequestException(existing.status === 'APPROVED' ? 'These report cards are already final' : 'These report cards are waiting for the Head Teacher');

    const all = await this.sheets.find({ where: { schoolClass: { id: cls.id }, term: { id: term.id } }, relations: { subject: true, marks: { student: true } } });
    // Only the lessons of the booklet, as mid-term test or exam, go on the report.
    const sheets = all.filter((s) => {
      const course = template.courses.find((c) => sameName(c.name, s.subject.name));
      return course && assessmentMax(course, s.assessment) !== undefined;
    });
    if (!sheets.length) throw new BadRequestException('No marks have been recorded for this class and term');
    const pending = sheets.filter((s) => s.status !== 'VERIFIED');
    if (pending.length)
      throw new BadRequestException(
        `${pending.length} mark sheet(s) are not verified yet (${pending
          .map((s) => `${s.subject.name} – ${s.assessment === 'MIDTERM' ? 'mid-term' : 'exam'}`)
          .slice(0, 5)
          .join(', ')})`,
      );

    const courses = template.courses.map((c) => ({ ...c, kind: courseKind(c) }));
    const sheetOf = (course: TemplateCourse, assessment: string) => sheets.find((s) => sameName(s.subject.name, course.name) && s.assessment === assessment);
    const max = { mt: 0, exam: 0, total: 0 };
    for (const c of courses) {
      if (c.kind === 'MT_EXAM') {
        if (sheetOf(c, 'MIDTERM')) max.mt += c.mt!;
        if (sheetOf(c, 'EXAM')) max.exam += c.exam!;
      } else if (c.kind === 'POINTS' && sheetOf(c, 'EXAM')) max.exam += c.max!;
    }
    max.total = max.mt + max.exam;

    const current = await this.students.find({ where: { currentClass: { id: cls.id }, status: 'ACTIVE' } });
    const marked = sheets
      .flatMap((s) => s.marks ?? [])
      .filter((m) => m.score != null)
      .map((m) => m.student);
    const roster = [...new Map([...current, ...marked].map((s) => [s.id, s])).values()].sort((a, b) => `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`));
    const presence = await this.presence(cls.id, term);

    const cards: Card[] = roster.map((s) => {
      const score = (course: TemplateCourse, assessment: string) => sheetOf(course, assessment)?.marks?.find((m) => m.student.id === s.id)?.score ?? null;
      const results: Record<string, CardResult> = {};
      const totals = { mt: 0, exam: 0, total: 0 };
      for (const c of courses) {
        if (c.kind === 'MT_EXAM') {
          const [mt, exam] = [score(c, 'MIDTERM'), score(c, 'EXAM')];
          results[c.name] = { mt, exam, total: mt == null && exam == null ? null : round1((mt ?? 0) + (exam ?? 0)) };
          totals.mt += mt ?? 0;
          totals.exam += exam ?? 0;
        } else if (c.kind === 'POINTS') {
          const total = score(c, 'EXAM');
          results[c.name] = { total };
          totals.exam += total ?? 0;
        } else results[c.name] = { grade: score(c, 'EXAM') };
      }
      totals.mt = round1(totals.mt);
      totals.exam = round1(totals.exam);
      totals.total = round1(totals.mt + totals.exam);
      const percent = max.total ? round1((totals.total / max.total) * 100) : null;
      return { studentId: s.id, regNo: s.regNo, name: `${s.lastName} ${s.firstName}`, results, totals: max.total ? totals : null, percent, average: percent, rank: 0, presence: presence.get(s.id) ?? '' };
    });
    if (max.total) {
      const ranked = [...cards].sort((a, b) => b.percent! - a.percent!);
      ranked.forEach((c, i) => (c.rank = i && ranked[i - 1].percent === c.percent ? ranked[i - 1].rank : i + 1));
    }
    const data: ReportData = {
      version: 2,
      template: template.key,
      language: template.language,
      generatedAt: new Date().toISOString(),
      courses,
      max,
      classSize: cards.length,
      classAverage: max.total && cards.length ? round1(cards.reduce((a, b) => a + b.percent!, 0) / cards.length) : null,
      cards,
    };
    const from = existing?.status ?? '';
    const batch = await this.batches.save(
      Object.assign(existing ?? this.batches.create({ schoolClass: cls, term }), { status: 'GENERATED', data, generatedByName: actor.fullName, decisionNote: existing?.decisionNote ?? '' }),
    );
    await this.audit.event(actor, 'REPORT', batch.id, existing ? 'REGENERATED' : 'GENERATED', from, 'GENERATED');
    return { id: batch.id, status: batch.status };
  }

  /** "Présence" on the report: share of recorded lessons the pupil attended during the term. */
  private async presence(classId: string, term: Term) {
    const rows = await this.attendance
      .createQueryBuilder('a')
      .select('a.studentId', 'studentId')
      .addSelect('COUNT(*)', 'lessons')
      .addSelect("COUNT(*) FILTER (WHERE a.status IN ('PRESENT', 'LATE'))", 'attended')
      .where('a.schoolClassId = :classId AND a.date BETWEEN :from AND :to', { classId, from: term.startDate, to: term.endDate })
      .groupBy('a.studentId')
      .getRawMany<{ studentId: string; lessons: string; attended: string }>();
    return new Map(rows.map((r) => [r.studentId, `${Math.round((Number(r.attended) / Number(r.lessons)) * 100)}%`]));
  }

  private async load(id: string, actor: Actor) {
    const batch = await this.batches.findOne({ where: { id }, relations: { schoolClass: { level: true, classTeacher: true }, term: true } });
    if (!batch || !this.visibleStatuses(actor).includes(batch.status)) throw new NotFoundException('Report cards not found');
    return batch;
  }

  /**
   * The terms of the batch's academic year, for the transcript: this term, plus the
   * terms whose cards are already final. `studentId` keeps only that pupil's card.
   */
  private async yearTerms(batch: ReportBatch, studentId?: string) {
    const [terms, siblings] = await Promise.all([
      this.terms.find({ where: { academicYear: { id: batch.term.academicYear.id } }, order: { startDate: 'ASC' } }),
      this.batches.find({ where: { schoolClass: { id: batch.schoolClass.id }, term: { academicYear: { id: batch.term.academicYear.id } } }, relations: { term: true } }),
    ]);
    return terms.map((t) => {
      const b = t.id === batch.term.id ? batch : siblings.find((x) => x.term.id === t.id && x.status === 'APPROVED');
      const d = b?.data as ReportData | undefined;
      const ok = d?.version === 2;
      return {
        termId: t.id,
        name: t.name,
        current: t.id === batch.term.id,
        max: ok ? d.max : null,
        classSize: ok ? d.classSize : null,
        cards: ok ? d.cards.filter((c) => !studentId || c.studentId === studentId) : [],
      };
    });
  }

  @Get('report-cards/:id')
  @Perms('reportcards.view', 'reportcards.generate', 'reportcards.approve')
  async one(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    const batch = await this.load(id, actor);
    const teacher = batch.schoolClass.classTeacher;
    return {
      ...batch,
      schoolClass: { ...batch.schoolClass, classTeacher: teacher ? { id: teacher.id, fullName: teacher.fullName } : null },
      terms: await this.yearTerms(batch),
      history: await this.audit.history('REPORT', id),
    };
  }

  @Post('report-cards/:id/submit')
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
  @Post('report-cards/:id/decision')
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

  /** The address a parent opens to see their child's approved report card, without signing in. */
  private link(batchId: string, studentId: string) {
    return `${(process.env.FRONTEND_URL ?? 'http://localhost:3000').replace(/\/$/, '')}/report/${batchId}/${studentId}/${sign(batchId, studentId)}`;
  }

  /**
   * Sends each parent the link to their child's approved report card.
   * No SMS or WhatsApp provider is connected yet: the messages are written to
   * Parent Messages marked "SIMULATED", exactly as they will be sent later.
   */
  @Post('report-cards/:id/send')
  @Perms('reportcards.send')
  async send(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    const batch = await this.load(id, actor);
    if (batch.status !== 'APPROVED') throw new BadRequestException('Report cards can be sent to parents after the Head Teacher has approved them');
    const cards = (batch.data as ReportData)?.cards ?? [];
    if (!cards.length) throw new BadRequestException('There are no report cards to send');
    const guardians = await this.guardians.find({ where: { student: { id: In(cards.map((c) => c.studentId)) } }, relations: { student: true } });
    const subject = `Report card – ${batch.term.name} ${batch.term.academicYear.name}`;
    const rows: Message[] = [];
    const withoutParent: string[] = [];
    for (const card of cards) {
      const mine = guardians.filter((g) => g.student.id === card.studentId);
      const parent = mine.find((g) => g.isPrimary) ?? mine[0];
      if (!parent) {
        withoutParent.push(card.name);
        continue;
      }
      rows.push(
        this.messages.create({
          type: 'INDIVIDUAL',
          student: parent.student,
          guardian: parent,
          topic: 'ACADEMIC',
          subject,
          body: `Dear ${parent.fullName}, the ${batch.term.name} report card of ${card.name} (${batch.schoolClass.name}) is ready. Open it here: ${this.link(id, card.studentId)}\nÉcole Le Plaisir d’Enfant`,
          recipient: parent.phone ? `${parent.fullName} (${parent.phone})` : parent.fullName,
          deliveryStatus: 'SIMULATED',
          sentById: actor.id,
          sentByName: actor.fullName,
        }),
      );
    }
    await this.messages.save(rows);
    await this.batches.update(id, { sentAt: new Date(), sentByName: actor.fullName });
    await this.audit.event(actor, 'REPORT', id, 'SENT_TO_PARENTS', 'APPROVED', 'APPROVED', `${rows.length} message(s)`);
    return { sent: rows.length, withoutParent, simulated: true };
  }

  /** Links of one batch, so staff can open or copy a card's address by hand. */
  @Get('report-cards/:id/links')
  @Perms('reportcards.send', 'reportcards.approve')
  async links(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    const batch = await this.load(id, actor);
    if (batch.status !== 'APPROVED') return {};
    return Object.fromEntries(((batch.data as ReportData)?.cards ?? []).map((c) => [c.studentId, this.link(id, c.studentId)]));
  }

  /** What a parent sees from the link in the message. Only approved cards, and only with the right code. */
  @Public()
  @Get('public/report-cards/:id/:studentId/:code')
  async publicCard(@Param('id', ParseUUIDPipe) id: string, @Param('studentId', ParseUUIDPipe) studentId: string, @Param('code') code: string) {
    const expected = Buffer.from(sign(id, studentId));
    const given = Buffer.from(String(code));
    const batch =
      given.length === expected.length && timingSafeEqual(given, expected)
        ? await this.batches.findOne({ where: { id }, relations: { schoolClass: { level: true, classTeacher: true }, term: true } })
        : null;
    const data = batch?.data as ReportData | undefined;
    if (!batch || batch.status !== 'APPROVED' || !data?.cards?.some((c) => c.studentId === studentId)) throw new NotFoundException('This report card is not available');
    return {
      id: batch.id,
      status: batch.status,
      schoolClass: { name: batch.schoolClass.name, classTeacher: batch.schoolClass.classTeacher ? { fullName: batch.schoolClass.classTeacher.fullName } : null },
      term: batch.term,
      data: { ...data, cards: data.cards.filter((c) => c.studentId === studentId) },
      terms: await this.yearTerms(batch, studentId),
    };
  }
}
