import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { type Observable, tap } from 'rxjs';
import { Repository } from 'typeorm';
import { AuditLog, WorkflowEvent } from '../entities/core.js';
import type { Actor } from './auth.js';

const SECRET_KEYS = /password|token|otp|secret/i;
const SUB_RESOURCES = ['sheets', 'marks', 'payments', 'charges', 'lesson', 'day', 'guardians'];
const ACTIONS: Record<string, string> = { POST: 'CREATED', PATCH: 'UPDATED', PUT: 'UPDATED', DELETE: 'DELETED' };

function summarize(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const clean = Object.fromEntries(
    Object.entries(body as Record<string, unknown>).map(([k, v]) => [k, SECRET_KEYS.test(k) ? '***' : v]),
  );
  return JSON.stringify(clean).slice(0, 500);
}

@Injectable()
export class AuditService {
  constructor(
    @InjectRepository(AuditLog) private logs: Repository<AuditLog>,
    @InjectRepository(WorkflowEvent) private events: Repository<WorkflowEvent>,
  ) {}

  log(entry: Partial<AuditLog>) {
    return this.logs.save(this.logs.create(entry)).catch(() => undefined);
  }

  /** Record a workflow transition (marks, report cards, applications). */
  event(
    actor: Actor,
    entityType: WorkflowEvent['entityType'],
    entityId: string,
    action: string,
    fromStatus: string,
    toStatus: string,
    note = '',
  ) {
    return this.events.save(
      this.events.create({ entityType, entityId, action, fromStatus, toStatus, note, actorId: actor.id, actorName: actor.fullName }),
    );
  }

  history(entityType: WorkflowEvent['entityType'], entityId: string) {
    return this.events.find({ where: { entityType, entityId }, order: { createdAt: 'ASC' } });
  }
}

/** Logs every successful state-changing request with who, what, where and IP. */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private audit: AuditService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest();
    if (req.method === 'GET') return next.handle();
    return next.handle().pipe(
      tap((result) => {
        const actor: Actor | undefined = req.actor;
        const parts = String(req.path).replace(/^\/api\//, '').split('/');
        if (parts[0] === 'auth' && !actor) return; // auth service logs its own events
        // A trailing word that is not a sub-resource is the action, e.g. /marks/sheets/:id/submit.
        const last = parts.length > 1 ? parts[parts.length - 1] : '';
        const verb = /^[a-z-]+$/.test(last) && !SUB_RESOURCES.includes(last) ? last : '';
        void this.audit.log({
          userId: actor?.id ?? null,
          userName: actor?.fullName ?? 'Public',
          module: parts[0],
          action: verb ? verb.toUpperCase().replace(/-/g, '_') : ACTIONS[req.method] ?? req.method,
          entityId: String(req.params?.id ?? (result as { id?: string })?.id ?? ''),
          details: summarize(req.body),
          ip: req.ip ?? '',
        });
      }),
    );
  }
}
