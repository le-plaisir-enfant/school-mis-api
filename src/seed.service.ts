import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import bcrypt from 'bcryptjs';
import { IsNull, Repository } from 'typeorm';
import { REPORT_TEMPLATES, TEMPLATE_SUBJECTS, templateForLevelName } from './academics/report-templates.js';
import { ROLE_SEEDS, ROLE_UPDATES_2026_12, SUPER_ADMIN_ONLY } from './common/permissions.js';
import { Role, Setting, User } from './entities/core.js';
import { FeeStructure } from './entities/operations.js';
import { AcademicYear, Level, SchoolClass, Subject, TeacherAssignment, Term } from './entities/school.js';
import { MarkSheet } from './entities/operations.js';

const LEVELS: [string, string][] = [
  ['Baby Care', 'BABY_CARE'],
  ['Nursery 1', 'NURSERY'],
  ['Nursery 2', 'NURSERY'],
  ['Nursery 3', 'NURSERY'],
  ['P1', 'LOWER_PRIMARY'],
  ['P2', 'LOWER_PRIMARY'],
  ['P3', 'LOWER_PRIMARY'],
  ['P4', 'UPPER_PRIMARY'],
  ['P5', 'UPPER_PRIMARY'],
  ['P6', 'UPPER_PRIMARY'],
];

const NURSERY = 'Baby Care,Nursery 1,Nursery 2,Nursery 3';
const PRIMARY = 'P1,P2,P3,P4,P5,P6';
/**
 * Payment structure 2026-2027, as published by the school.
 * [name, category, amount in Frw, levels it applies to ('' = all), frequency]
 */
const FEES: [string, string, number, string, FeeStructure['frequency']][] = [
  ['Registration', 'Registration', 20000, '', 'ONCE'],
  ['Uniforms', 'Uniform', 65000, '', 'ONCE'],
  ['Insurance', 'Insurance', 2000, '', 'YEARLY'],
  ['ICT', 'ICT', 20000, PRIMARY, 'YEARLY'],
  ['Reams of paper (3)', 'Supplies', 21000, PRIMARY, 'YEARLY'],
  ['Reams of paper (2)', 'Supplies', 14000, 'Nursery 1,Nursery 2,Nursery 3', 'YEARLY'],
  ['Toilet papers (10)', 'Supplies', 3000, '', 'YEARLY'],
  ['Manila papers (3)', 'Supplies', 2000, '', 'YEARLY'],
  ['Books P1', 'Books', 44000, 'P1', 'YEARLY'],
  ['Books P2', 'Books', 33000, 'P2', 'YEARLY'],
  ['Books P3', 'Books', 34000, 'P3', 'YEARLY'],
  ['Books P4', 'Books', 44000, 'P4', 'YEARLY'],
  ['Books P5', 'Books', 44000, 'P5', 'YEARLY'],
  ['Books P6', 'Books', 50000, 'P6', 'YEARLY'],
  ['School fees (Nursery and Daycare)', 'Tuition', 160000, NURSERY, 'TERMLY'],
  ['School fees (P1-P3)', 'Tuition', 170000, 'P1,P2,P3', 'TERMLY'],
  ['School fees (P4-P5)', 'Tuition', 180000, 'P4,P5', 'TERMLY'],
  ['School fees (P6)', 'Tuition', 190000, 'P6', 'TERMLY'],
  ['Coaching', 'Coaching', 20000, 'P4,P5,P6', 'TERMLY'],
  ['Breakfast', 'Meals', 40000, '', 'TERMLY'],
  ['Lunch', 'Meals', 60000, '', 'TERMLY'],
  ['Snacks', 'Meals', 10000, 'P6', 'TERMLY'],
];

/**
 * Test accounts, one per role. Created only when SEED_TEST_USERS=true, so they
 * never appear on a production server. All share TEST_USERS_PASSWORD.
 */
const TEST_USERS: [roleKey: string, username: string, fullName: string, department: string][] = [
  ['ADMIN', 'admin', 'Test Admin', 'Administration'],
  ['DIRECTOR', 'director', 'Test Director', 'Administration'],
  ['HEAD_TEACHER', 'headteacher', 'Test Head Teacher', 'Academics'],
  ['ACADEMIC_ADMIN', 'academic.admin', 'Test Academic Administrator', 'Academics'],
  ['ACADEMIC_ADMIN_LOWER', 'lower.admin', 'Test Lower Primary Administrator', 'Academics'],
  ['ACADEMIC_ADMIN_UPPER', 'upper.admin', 'Test Upper Primary Administrator', 'Academics'],
  ['TEACHER', 'teacher', 'Test Teacher', 'Academics'],
  // More teachers, so that every class has a class teacher when the test data is loaded (npm run seed:test).
  ['TEACHER', 'teacher2', 'Uwase Claudine', 'Academics'],
  ['TEACHER', 'teacher3', 'Mugisha Eric', 'Academics'],
  ['TEACHER', 'teacher4', 'Mukamana Josiane', 'Academics'],
  ['TEACHER', 'teacher5', 'Habimana Jean Paul', 'Academics'],
  ['TEACHER', 'teacher6', 'Ingabire Diane', 'Academics'],
  ['TEACHER', 'teacher7', 'Niyonzima Patrick', 'Academics'],
  ['TEACHER', 'teacher8', 'Uwimana Esperance', 'Academics'],
  ['TEACHER', 'teacher9', 'Ndayisaba Emmanuel', 'Academics'],
  ['TEACHER', 'teacher10', 'Mutesi Grace', 'Academics'],
  ['TEACHER', 'teacher11', 'Bizimana Olivier', 'Academics'],
  ['TEACHER', 'teacher12', 'Umutoni Sandrine', 'Academics'],
  ['ACCOUNTANT', 'accountant', 'Test Accountant', 'Finance'],
  ['SECRETARY', 'secretary', 'Test Secretary', 'Administration'],
  ['OTHER_STAFF', 'staff', 'Test Staff Member', 'Support'],
];
const TEST_USERS_PASSWORD = 'Test@12345';

const subjectCode = (name: string) =>
  name
    .normalize('NFD')
    .replace(/[^A-Za-z ]/g, '')
    .split(/\s+/)
    .filter(Boolean)
    .map((w, i, all) => (all.length === 1 ? w.slice(0, 3) : w[0]))
    .join('')
    .toUpperCase()
    .slice(0, 5);

/**
 * First-run setup: default roles, the first Super Admin (from .env) and a
 * starting academic structure. Existing rows are never overwritten, so
 * permissions edited in the MIS survive restarts.
 */
@Injectable()
export class SeedService implements OnApplicationBootstrap {
  private log = new Logger('Seed');
  constructor(
    @InjectRepository(Role) private roles: Repository<Role>,
    @InjectRepository(User) private users: Repository<User>,
    @InjectRepository(Level) private levels: Repository<Level>,
    @InjectRepository(SchoolClass) private classes: Repository<SchoolClass>,
    @InjectRepository(Subject) private subjects: Repository<Subject>,
    @InjectRepository(AcademicYear) private years: Repository<AcademicYear>,
    @InjectRepository(Term) private terms: Repository<Term>,
    @InjectRepository(FeeStructure) private fees: Repository<FeeStructure>,
    @InjectRepository(Setting) private settings: Repository<Setting>,
    @InjectRepository(TeacherAssignment) private assignments: Repository<TeacherAssignment>,
    @InjectRepository(MarkSheet) private sheets: Repository<MarkSheet>,
  ) {}

  async onApplicationBootstrap() {
    for (const seed of ROLE_SEEDS) {
      const existing = await this.roles.findOne({ where: { key: seed.key } });
      if (!existing) await this.roles.save(this.roles.create({ ...seed, scope: seed.scope ?? null, isSystem: true }));
      // Super Admin always holds every permission, including ones added in new versions.
      else if (seed.key === 'SUPER_ADMIN') await this.roles.update(existing.id, { permissions: seed.permissions });
    }
    await this.once('update.2026-12.roles', async () => {
      for (const role of await this.roles.find()) {
        if (role.key === 'SUPER_ADMIN') continue;
        const [, add, remove] = ROLE_UPDATES_2026_12.find(([key]) => key === role.key) ?? ['', [], []];
        const permissions = [...new Set([...role.permissions, ...add])].filter((p) => !remove.includes(p) && !SUPER_ADMIN_ONLY.includes(p));
        await this.roles.update(role.id, { permissions });
      }
    });

    if (!(await this.users.count())) {
      const email = process.env.SUPER_ADMIN_EMAIL;
      const password = process.env.SUPER_ADMIN_PASSWORD;
      if (!email || !password) this.log.warn('No users exist. Set SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD in .env to create the first account.');
      else {
        const role = await this.roles.findOneOrFail({ where: { key: 'SUPER_ADMIN' } });
        await this.users.save(
          this.users.create({ fullName: 'Super Admin', username: 'superadmin', email: email.toLowerCase(), role, status: 'ACTIVE', passwordHash: await bcrypt.hash(password, 12), department: 'IT' }),
        );
        this.log.log(`Created first Super Admin account: ${email} (username: superadmin). Change the password after signing in.`);
      }
    }

    if (process.env.SEED_TEST_USERS === 'true') {
      const passwordHash = await bcrypt.hash(TEST_USERS_PASSWORD, 12);
      for (const [roleKey, username, fullName, department] of TEST_USERS) {
        const email = `${username}@leplaisir.local`;
        if (await this.users.findOne({ where: [{ username }, { email }] })) continue;
        const role = await this.roles.findOneOrFail({ where: { key: roleKey } });
        await this.users.save(this.users.create({ fullName, username, email, role, status: 'ACTIVE', passwordHash, department }));
        this.log.log(`Created test account: ${email} (${role.name})`);
      }
    }

    if (!(await this.levels.count())) {
      for (const [i, [name, section]] of LEVELS.entries()) {
        const level = await this.levels.save(this.levels.create({ name, section, sortOrder: i }));
        await this.classes.save(this.classes.create({ name: `${name} A`, level }));
      }
    }
    await this.academicUpdates();

    if (!(await this.fees.count())) {
      // Saved one by one so they keep the order of the school's payment structure.
      for (const [name, category, amount, section, frequency] of FEES) await this.fees.save(this.fees.create({ name, category, amount, section, frequency }));
      this.log.log(`Created the ${FEES.length} fees of the 2026-2027 payment structure`);
    }

    if (!(await this.years.count())) {
      const now = new Date();
      const start = now.getMonth() >= 8 ? now.getFullYear() : now.getFullYear() - 1;
      const year = await this.years.save(this.years.create({ name: `${start}-${start + 1}`, startDate: `${start}-09-01`, endDate: `${start + 1}-07-31`, isCurrent: true }));
      const spans: [string, string, string][] = [
        ['Term 1', `${start}-09-01`, `${start}-12-20`],
        ['Term 2', `${start + 1}-01-05`, `${start + 1}-04-03`],
        ['Term 3', `${start + 1}-04-20`, `${start + 1}-07-31`],
      ];
      const today = now.toISOString().slice(0, 10);
      const current = spans.find((s) => today <= s[2]) ?? spans[2];
      await this.terms.save(spans.map(([name, startDate, endDate]) => this.terms.create({ name, academicYear: year, startDate, endDate, isCurrent: name === current[0] })));
    }
  }

  /** Runs a data change a single time; the setting remembers that it was done. */
  private async once(key: string, work: () => Promise<void>) {
    if (await this.settings.findOne({ where: { key } })) return;
    await work();
    await this.settings.save({ key, value: new Date().toISOString() });
  }

  /** Keeps the academic structure in step with the school's report booklets. */
  private async academicUpdates() {
    // Each level uses one report booklet; chosen from its name the first time, editable afterwards.
    for (const level of await this.levels.find({ where: { reportTemplate: '' } })) {
      const template = templateForLevelName(level.name);
      if (template) await this.levels.update(level.id, { reportTemplate: template.key });
    }
    // Every lesson printed in a booklet exists as a subject.
    const known = new Set((await this.subjects.find()).map((s) => s.name.toLowerCase()));
    const missing = TEMPLATE_SUBJECTS.filter((name) => !known.has(name.toLowerCase()));
    if (missing.length) {
      await this.subjects.save(missing.map((name) => this.subjects.create({ name, code: subjectCode(name) })));
      this.log.log(`Added ${missing.length} subject(s) from the report booklets (${REPORT_TEMPLATES.length} booklets)`);
    }
    await this.once('update.2026-12.assignments', async () => {
      // Teacher assignments used to point at one class (P1 A); they now cover the level (P1).
      const old = await this.assignments.find({ where: { level: IsNull() }, relations: { teacher: true, subject: true, academicYear: true, schoolClass: { level: true } } });
      for (const a of old) {
        const level = a.schoolClass?.level;
        const same = level && (await this.assignments.findOne({ where: { teacher: { id: a.teacher.id }, subject: { id: a.subject.id }, academicYear: { id: a.academicYear.id }, level: { id: level.id } } }));
        if (!level || same) await this.assignments.delete(a.id);
        else await this.assignments.update(a.id, { level: { id: level.id }, schoolClass: null });
      }
      // Marks are only "mid-term test" and "exam" now.
      for (const sheet of await this.sheets.find({ relations: { schoolClass: true, subject: true, term: true } })) {
        const to = /mid/i.test(sheet.assessment) ? 'MIDTERM' : /exam/i.test(sheet.assessment) ? 'EXAM' : null;
        if (!to || to === sheet.assessment) continue;
        const taken = await this.sheets.findOne({ where: { schoolClass: { id: sheet.schoolClass.id }, subject: { id: sheet.subject.id }, term: { id: sheet.term.id }, assessment: to } });
        if (!taken) await this.sheets.update(sheet.id, { assessment: to });
      }
    });
  }
}
