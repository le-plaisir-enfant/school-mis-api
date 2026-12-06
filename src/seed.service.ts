import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import bcrypt from 'bcryptjs';
import { Repository } from 'typeorm';
import { ROLE_SEEDS } from './common/permissions.js';
import { Role, User } from './entities/core.js';
import { AcademicYear, Level, SchoolClass, Subject, Term } from './entities/school.js';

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
const SUBJECTS = ['Mathematics', 'English', 'Kinyarwanda', 'French', 'Science and Elementary Technology', 'Social and Religious Studies'];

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
  ) {}

  async onApplicationBootstrap() {
    for (const seed of ROLE_SEEDS) {
      const existing = await this.roles.findOne({ where: { key: seed.key } });
      if (!existing) await this.roles.save(this.roles.create({ ...seed, scope: seed.scope ?? null, isSystem: true }));
      // Super Admin always holds every permission, including ones added in new versions.
      else if (seed.key === 'SUPER_ADMIN') await this.roles.update(existing.id, { permissions: seed.permissions });
    }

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

    if (!(await this.levels.count())) {
      for (const [i, [name, section]] of LEVELS.entries()) {
        const level = await this.levels.save(this.levels.create({ name, section, sortOrder: i }));
        await this.classes.save(this.classes.create({ name: `${name} A`, level }));
      }
      await this.subjects.save(SUBJECTS.map((name) => this.subjects.create({ name, code: name.slice(0, 3).toUpperCase() })));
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
}
