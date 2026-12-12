import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import jwt from 'jsonwebtoken';
import { Repository } from 'typeorm';
import { User } from '../entities/core.js';
import { effectivePermissions } from './permissions.js';

export const COOKIE = 'mis_session';
export const jwtSecret = () => {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET is not set');
  return s;
};

/** The authenticated user attached to each request. */
export interface Actor {
  id: string;
  fullName: string;
  roleKey: string;
  scope: string | null;
  permissions: string[];
}

export const can = (a: Actor, perm: string) => a.permissions.includes(perm);

export const Public = () => SetMetadata('public', true);
/** Route needs ANY of the listed permissions. */
export const Perms = (...perms: string[]) => SetMetadata('perms', perms);
export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Actor => ctx.switchToHttp().getRequest().actor,
);

/**
 * Global guard: every route requires a valid session unless marked @Public,
 * and the permissions in @Perms are checked against the role stored in the
 * database on every request (so role edits and deactivation apply at once).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    @InjectRepository(User) private users: Repository<User>,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>('public', targets)) return true;

    const req = ctx.switchToHttp().getRequest();
    const token: string | undefined = req.cookies?.[COOKIE];
    if (!token) throw new UnauthorizedException('Please sign in');
    let payload: { sub: string; v: number };
    try {
      payload = jwt.verify(token, jwtSecret()) as { sub: string; v: number };
    } catch {
      throw new UnauthorizedException('Session expired, please sign in again');
    }
    const user = await this.users.findOne({ where: { id: payload.sub } });
    if (!user || user.status !== 'ACTIVE' || user.tokenVersion !== payload.v)
      throw new UnauthorizedException('Session is no longer valid');

    const actor: Actor = {
      id: user.id,
      fullName: user.fullName,
      roleKey: user.role.key,
      scope: user.role.scope,
      permissions: effectivePermissions(user.role),
    };
    req.actor = actor;

    const needed = this.reflector.getAllAndOverride<string[]>('perms', targets);
    if (needed?.length && !needed.some((p) => can(actor, p)))
      throw new ForbiddenException('You do not have permission to do this');
    return true;
  }
}
