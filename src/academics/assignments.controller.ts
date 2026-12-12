import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Perms } from '../common/auth.js';
import { guardDb, paginate } from '../common/crud.js';
import { User } from '../entities/core.js';
import { AcademicYear, Level, Subject, TeacherAssignment } from '../entities/school.js';
import { REPORT_TEMPLATES, courseKind } from './report-templates.js';

const ids = (v: unknown) => (Array.isArray(v) ? [...new Set(v.map(String).filter(Boolean))] : typeof v === 'string' && v ? [v] : []);

/**
 * Who teaches what. A teacher is given one or more levels (P1, P2…) and one or more
 * subjects at once; every combination becomes one assignment.
 */
@Controller('teacher-assignments')
export class TeacherAssignmentsController {
  constructor(
    @InjectRepository(TeacherAssignment) private assignments: Repository<TeacherAssignment>,
    @InjectRepository(User) private users: Repository<User>,
    @InjectRepository(Level) private levels: Repository<Level>,
    @InjectRepository(Subject) private subjects: Repository<Subject>,
    @InjectRepository(AcademicYear) private years: Repository<AcademicYear>,
  ) {}

  @Get()
  @Perms('academics.view')
  async list(@Query() q: Record<string, string>) {
    const page = await paginate(this.assignments, q, {
      relations: ['teacher', 'level', 'subject', 'academicYear'],
      search: ['teacher.fullName', 'level.name', 'subject.name'],
      filters: { teacherId: 'teacher.id', levelId: 'level.id', subjectId: 'subject.id', academicYearId: 'academicYear.id' },
    });
    return { ...page, items: page.items.map((a) => ({ ...a, teacher: { id: a.teacher.id, fullName: a.teacher.fullName } })) };
  }

  @Post()
  @Perms('assignments.manage')
  async create(@Body() body: Record<string, unknown>) {
    const levelIds = ids(body?.levelIds ?? body?.levelId);
    const subjectIds = ids(body?.subjectIds ?? body?.subjectId);
    if (!body?.teacherId || !body.academicYearId || !levelIds.length || !subjectIds.length)
      throw new BadRequestException('Choose the teacher, the academic year, at least one class and at least one subject');
    const [teacher, year, levels, subjects] = await guardDb(() =>
      Promise.all([
        this.users.findOne({ where: { id: String(body.teacherId) } }),
        this.years.findOne({ where: { id: String(body.academicYearId) } }),
        this.levels.find({ where: { id: In(levelIds) } }),
        this.subjects.find({ where: { id: In(subjectIds) } }),
      ]),
    );
    if (!teacher || !year || levels.length !== levelIds.length || subjects.length !== subjectIds.length) throw new BadRequestException('Some of the chosen items no longer exist. Reload the page and try again');
    const existing = await this.assignments.find({ where: { teacher: { id: teacher.id }, academicYear: { id: year.id } }, relations: { level: true, subject: true } });
    const have = new Set(existing.map((a) => `${a.level?.id}:${a.subject.id}`));
    const rows = levels.flatMap((level) => subjects.filter((s) => !have.has(`${level.id}:${s.id}`)).map((subject) => this.assignments.create({ teacher, level, subject, academicYear: year })));
    await guardDb(() => this.assignments.save(rows));
    return { created: rows.length, alreadyAssigned: levels.length * subjects.length - rows.length };
  }

  @Delete(':id')
  @Perms('assignments.manage')
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    const res = await guardDb(() => this.assignments.delete(id));
    if (!res.affected) throw new NotFoundException('Assignment not found');
    return { id, deleted: true };
  }
}

/** The report booklets: which lessons each group of classes is marked on, and out of how much. */
@Controller('report-templates')
export class ReportTemplatesController {
  @Get()
  @Perms('academics.view', 'marks.enter', 'marks.review', 'reportcards.view', 'reportcards.generate', 'reportcards.approve')
  list() {
    return REPORT_TEMPLATES.map((t) => ({ key: t.key, title: t.title, language: t.language, courses: t.courses.map((c) => ({ ...c, kind: courseKind(c) })) }));
  }
}
