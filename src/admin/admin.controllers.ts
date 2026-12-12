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
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuthService } from '../auth/auth.service.js';
import { type Actor, CurrentUser, Perms } from '../common/auth.js';
import { guardDb, paginate } from '../common/crud.js';
import { ALL_PERMISSIONS, PERMISSION_GROUPS, SUPER_ADMIN_ONLY } from '../common/permissions.js';
import { AuditLog, Role, Setting, User } from '../entities/core.js';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Controller('users')
export class UsersController {
  constructor(
    @InjectRepository(User) private users: Repository<User>,
    @InjectRepository(Role) private roles: Repository<Role>,
    private auth: AuthService,
  ) {}

  @Get()
  @Perms('users.view')
  list(@Query() q: Record<string, string>) {
    return paginate(this.users, q, {
      relations: ['role'],
      search: ['fullName', 'username', 'email'],
      filters: { status: 'status', roleId: 'role.id', roleKey: 'role.key' },
    });
  }

  /** Minimal staff directory for pickers (teacher, assignee). No contact details. */
  @Get('directory')
  @Perms('academics.view', 'tasks.manage', 'users.view', 'teacher_attendance.manage', 'teacher_attendance.view', 'timetable.view')
  async directory(@Query('roleKey') roleKey?: string) {
    const qb = this.users.createQueryBuilder('u').leftJoinAndSelect('u.role', 'role').where("u.status <> 'INACTIVE'");
    if (roleKey) qb.andWhere('role.key = :roleKey', { roleKey });
    const rows = await qb.orderBy('u.fullName').getMany();
    return rows.map((u) => ({ id: u.id, fullName: u.fullName, role: u.role.name, roleKey: u.role.key }));
  }

  private async resolveRole(roleId: unknown, actor: Actor) {
    const role = await this.roles.findOne({ where: { id: String(roleId) } }).catch(() => null);
    if (!role) throw new BadRequestException('Select a valid role');
    // Nobody can hand out a role more powerful than their own.
    if (role.permissions.some((p) => !actor.permissions.includes(p)))
      throw new ForbiddenException('You cannot assign a role with more permissions than your own');
    return role;
  }

  @Post()
  @Perms('users.manage')
  async create(@Body() body: Record<string, string>, @CurrentUser() actor: Actor) {
    const fullName = String(body?.fullName ?? '').trim();
    const username = String(body?.username ?? '').trim().toLowerCase();
    const email = String(body?.email ?? '').trim().toLowerCase();
    if (!fullName) throw new BadRequestException('Full name is required');
    if (!/^[a-z0-9._-]{3,30}$/.test(username)) throw new BadRequestException('Username must be 3–30 letters, numbers, dots or dashes');
    if (!EMAIL.test(email)) throw new BadRequestException('Enter a valid email address');
    const role = await this.resolveRole(body.roleId, actor);
    const user = await guardDb(() =>
      this.users.save(
        this.users.create({ fullName, username, email, phone: body.phone ?? '', department: body.department ?? '', role, status: 'INVITED' }),
      ),
    );
    return { id: user.id, ...(await this.auth.invite(user)) };
  }

  @Post(':id/resend-invite')
  @Perms('users.manage')
  async resend(@Param('id', ParseUUIDPipe) id: string) {
    const user = await this.users.findOne({ where: { id } });
    if (!user) throw new NotFoundException('User not found');
    if (user.status !== 'INVITED') throw new BadRequestException('This account is already activated');
    return { id, ...(await this.auth.invite(user)) };
  }

  @Patch(':id')
  @Perms('users.manage')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, string>, @CurrentUser() actor: Actor) {
    const user = await this.users.findOne({ where: { id } });
    if (!user) throw new NotFoundException('User not found');
    if (user.role.permissions.some((p) => !actor.permissions.includes(p)))
      throw new ForbiddenException('You cannot modify an account with more permissions than your own');
    if (body.fullName !== undefined) user.fullName = String(body.fullName).trim() || user.fullName;
    if (body.phone !== undefined) user.phone = body.phone;
    if (body.department !== undefined) user.department = body.department;
    if (body.email !== undefined) {
      if (!EMAIL.test(body.email)) throw new BadRequestException('Enter a valid email address');
      user.email = body.email.trim().toLowerCase();
    }
    if (body.roleId !== undefined && body.roleId !== user.role.id) {
      if (id === actor.id) throw new BadRequestException('You cannot change your own role');
      user.role = await this.resolveRole(body.roleId, actor);
    }
    if (body.status !== undefined && body.status !== user.status) {
      if (id === actor.id) throw new BadRequestException('You cannot deactivate your own account');
      if (body.status === 'INACTIVE') {
        user.status = 'INACTIVE';
        user.tokenVersion += 1; // ends any open session
      } else if (body.status === 'ACTIVE' && user.status === 'INACTIVE') {
        const withHash = await this.users.createQueryBuilder('u').addSelect('u.passwordHash').where('u.id = :id', { id }).getOne();
        user.status = withHash?.passwordHash ? 'ACTIVE' : 'INVITED';
      }
    }
    await guardDb(() => this.users.save(user));
    return { id };
  }
}

@Controller('roles')
export class RolesController {
  constructor(
    @InjectRepository(Role) private roles: Repository<Role>,
    @InjectRepository(User) private users: Repository<User>,
  ) {}

  @Get()
  @Perms('roles.view', 'users.view')
  async list() {
    const roles = await this.roles.find({ order: { createdAt: 'ASC' } });
    const counts = await this.users
      .createQueryBuilder('u')
      .select('u.roleId', 'roleId')
      .addSelect('COUNT(*)', 'n')
      .groupBy('u.roleId')
      .getRawMany<{ roleId: string; n: string }>();
    return roles.map((r) => ({ ...r, userCount: Number(counts.find((c) => c.roleId === r.id)?.n ?? 0) }));
  }

  @Get('permissions')
  @Perms('roles.view')
  catalogue() {
    return PERMISSION_GROUPS;
  }

  private clean(body: Record<string, unknown>) {
    const out: Partial<Role> = {};
    if (body.name !== undefined) {
      out.name = String(body.name).trim();
      if (!out.name) throw new BadRequestException('Role name is required');
    }
    if (body.description !== undefined) out.description = String(body.description);
    if (body.scope !== undefined) out.scope = ['LOWER_PRIMARY', 'UPPER_PRIMARY'].includes(String(body.scope)) ? String(body.scope) : null;
    if (body.permissions !== undefined) {
      if (!Array.isArray(body.permissions) || body.permissions.some((p) => !ALL_PERMISSIONS.includes(p)))
        throw new BadRequestException('Unknown permission in list');
      out.permissions = [...new Set(body.permissions as string[])].filter((p) => !SUPER_ADMIN_ONLY.includes(p));
    }
    return out;
  }

  @Post()
  @Perms('roles.manage')
  create(@Body() body: Record<string, unknown>) {
    const data = this.clean({ permissions: [], ...body });
    if (!data.name) throw new BadRequestException('Role name is required');
    const key = `${data.name.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_${Date.now().toString(36).toUpperCase()}`;
    return guardDb(() => this.roles.save(this.roles.create({ ...data, key })));
  }

  @Patch(':id')
  @Perms('roles.manage')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>) {
    const role = await this.roles.findOne({ where: { id } });
    if (!role) throw new NotFoundException('Role not found');
    const data = this.clean(body);
    if (role.key === 'SUPER_ADMIN' && data.permissions) throw new BadRequestException('Super Admin always keeps every permission');
    // Managing the public website stays with the Super Admin alone.
    if (data.permissions) data.permissions = data.permissions.filter((p) => !SUPER_ADMIN_ONLY.includes(p));
    return this.roles.save(Object.assign(role, data));
  }

  @Delete(':id')
  @Perms('roles.manage')
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    const role = await this.roles.findOne({ where: { id } });
    if (!role) throw new NotFoundException('Role not found');
    if (role.isSystem) throw new BadRequestException('Built-in roles cannot be deleted');
    if (await this.users.count({ where: { role: { id } } })) throw new BadRequestException('Reassign the users of this role first');
    await this.roles.delete(id);
    return { id, deleted: true };
  }
}

@Controller('audit-logs')
export class AuditController {
  constructor(@InjectRepository(AuditLog) private logs: Repository<AuditLog>) {}

  @Get()
  @Perms('audit.view')
  list(@Query() q: Record<string, string>) {
    return paginate(this.logs, q, { search: ['userName', 'details', 'action'], filters: { module: 'module', action: 'action', userId: 'userId' } }, (qb) => {
      if (q.from) qb.andWhere('e.createdAt >= :from', { from: q.from });
      if (q.to) qb.andWhere("e.createdAt < (:to::date + interval '1 day')", { to: q.to });
    });
  }
}

const SETTING_KEYS = ['schoolName', 'schoolEmail', 'schoolPhone', 'schoolAddress', 'defaultLanguage', 'passMark'];

@Controller('settings')
export class SettingsController {
  constructor(@InjectRepository(Setting) private settings: Repository<Setting>) {}

  @Get()
  async all() {
    const rows = await this.settings.find();
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  }

  @Patch()
  @Perms('settings.manage')
  async save(@Body() body: Record<string, unknown>) {
    const rows = SETTING_KEYS.filter((k) => body?.[k] !== undefined).map((k) => ({ key: k, value: body[k] }));
    await this.settings.save(rows);
    return this.all();
  }
}
