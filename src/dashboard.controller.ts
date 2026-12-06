import { Controller, Get } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { type Actor, CurrentUser, can } from './common/auth.js';

/** Role-specific dashboard: each block is only computed when the user may see it. */
@Controller('dashboard')
export class DashboardController {
  constructor(@InjectDataSource() private db: DataSource) {}

  private async n(sql: string, params: unknown[] = []) {
    const [row] = await this.db.query(sql, params);
    return Number(row?.n ?? 0);
  }

  @Get()
  async get(@CurrentUser() a: Actor) {
    const cards: { label: string; value: number | string; href?: string; tone?: string }[] = [];
    const add = (label: string, value: number | string, href?: string, tone?: string) => cards.push({ label, value, href, tone });
    const today = new Date().toISOString().slice(0, 10);
    const scopeSql = a.scope ? ' AND l.section = $1' : '';
    const scopeArgs = a.scope ? [a.scope] : [];

    if (can(a, 'users.manage')) {
      add('Active Users', await this.n(`SELECT COUNT(*) n FROM users WHERE status = 'ACTIVE'`), '/users');
      add('Pending Invitations', await this.n(`SELECT COUNT(*) n FROM users WHERE status = 'INVITED'`), '/users');
    }
    if (can(a, 'audit.view'))
      add('Failed Logins (24h)', await this.n(`SELECT COUNT(*) n FROM audit_logs WHERE action = 'LOGIN_FAILED' AND "createdAt" > now() - interval '1 day'`), '/audit-logs', 'warn');
    if (can(a, 'students.view')) add('Active Students', await this.n(`SELECT COUNT(*) n FROM students WHERE status = 'ACTIVE'`), '/students');
    if (can(a, 'staff.view')) add('Staff', await this.n(`SELECT COUNT(*) n FROM staff_profiles WHERE status = 'ACTIVE'`), '/staff');
    if (can(a, 'admissions.view'))
      add('Applications to Review', await this.n(`SELECT COUNT(*) n FROM applications WHERE status IN ('NEW','FOLLOW_UP')`), '/admissions', 'warn');
    if (can(a, 'marks.enter')) {
      add('My Draft Mark Sheets', await this.n(`SELECT COUNT(*) n FROM mark_sheets WHERE "teacherId" = $1 AND status = 'DRAFT'`, [a.id]), '/marks');
      add('Marks Returned to Me', await this.n(`SELECT COUNT(*) n FROM mark_sheets WHERE "teacherId" = $1 AND status = 'REJECTED'`, [a.id]), '/marks', 'warn');
    }
    if (can(a, 'marks.review'))
      add(
        'Marks Awaiting Review',
        await this.n(
          `SELECT COUNT(*) n FROM mark_sheets s JOIN classes c ON c.id = s."schoolClassId" JOIN levels l ON l.id = c."levelId" WHERE s.status = 'SUBMITTED'${scopeSql}`,
          scopeArgs,
        ),
        '/marks',
        'warn',
      );
    if (can(a, 'reportcards.generate'))
      add(
        'Reports Returned by Head Teacher',
        await this.n(
          `SELECT COUNT(*) n FROM report_batches b JOIN classes c ON c.id = b."schoolClassId" JOIN levels l ON l.id = c."levelId" WHERE b.status = 'REJECTED'${scopeSql}`,
          scopeArgs,
        ),
        '/report-cards',
        'warn',
      );
    if (can(a, 'reportcards.approve'))
      add('Report Cards Awaiting Approval', await this.n(`SELECT COUNT(*) n FROM report_batches WHERE status = 'SUBMITTED'`), '/report-cards', 'warn');
    if (can(a, 'finance.view')) {
      add('Collected This Month', await this.n(`SELECT COALESCE(SUM(amount),0) n FROM payments WHERE voided = false AND date_trunc('month', "paidOn") = date_trunc('month', now())`), '/finance', 'money');
      add(
        'Outstanding Fees',
        await this.n(
          `SELECT COALESCE(SUM(GREATEST(x.charged - x.paid, 0)),0) n FROM (SELECT s.id,
             (SELECT COALESCE(SUM(amount),0) FROM charges WHERE "studentId" = s.id) charged,
             (SELECT COALESCE(SUM(amount),0) FROM payments WHERE "studentId" = s.id AND voided = false) paid FROM students s) x`,
        ),
        '/finance',
        'money',
      );
    }
    if (can(a, 'teacher_attendance.view') || can(a, 'teacher_attendance.manage'))
      add('Teachers Absent Today', await this.n(`SELECT COUNT(*) n FROM teacher_attendance WHERE date = $1 AND status = 'ABSENT'`, [today]), '/teacher-attendance');
    add('My Open Tasks', await this.n(`SELECT COUNT(*) n FROM tasks WHERE "assignedToId" = $1 AND status <> 'COMPLETED'`, [a.id]), '/tasks');

    const dow = new Date().getDay();
    const [lessons, notices, tasks, events, activity] = await Promise.all([
      this.db.query(
        `SELECT t."startTime", t."endTime", t.room, c.name AS "className", s.name AS subject
           FROM timetable_entries t JOIN classes c ON c.id = t."schoolClassId" JOIN subjects s ON s.id = t."subjectId"
          WHERE t."teacherId" = $1 AND t."dayOfWeek" = $2 ORDER BY t."startTime"`,
        [a.id, dow],
      ),
      this.db.query(`SELECT id, title, audience, "createdAt" FROM notices WHERE status = 'PUBLISHED' ORDER BY "createdAt" DESC LIMIT 5`),
      this.db.query(`SELECT id, title, "dueDate", status, priority FROM tasks WHERE "assignedToId" = $1 AND status <> 'COMPLETED' ORDER BY "dueDate" NULLS LAST LIMIT 5`, [a.id]),
      this.db.query(`SELECT id, title, type, "startsAt", location FROM calendar_events WHERE "startsAt" >= now() - interval '1 day' ORDER BY "startsAt" LIMIT 5`),
      can(a, 'audit.view')
        ? this.db.query(`SELECT id, "userName", module, action, "createdAt" FROM audit_logs ORDER BY "createdAt" DESC LIMIT 8`)
        : Promise.resolve([]),
    ]);
    return { cards, lessons, notices, tasks, events, activity };
  }
}
