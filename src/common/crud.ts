import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  type Type,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, type ObjectLiteral, QueryFailedError, Repository } from 'typeorm';
import { type Actor, CurrentUser, Perms } from './auth.js';

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}

export interface ListOptions {
  /** Text columns matched by ?search= (alias-qualified allowed, e.g. `level.name`). */
  search?: string[];
  /** Relations joined on lists, e.g. ['level'] or ['student.currentClass']. */
  relations?: string[];
  /** Query-string keys usable as equality filters → column path. */
  filters?: Record<string, string>;
  defaultSort?: [string, 'ASC' | 'DESC'];
}

const qualify = (path: string) => (path.includes('.') ? path : `e.${path}`);

/** Shared list query: search, whitelisted filters, sorting and pagination. */
export async function paginate<T extends ObjectLiteral>(
  repo: Repository<T>,
  query: Record<string, string>,
  opts: ListOptions = {},
  extend?: (qb: ReturnType<Repository<T>['createQueryBuilder']>) => void,
): Promise<Page<T>> {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(5000, Math.max(1, Number(query.limit) || 20));
  const qb = repo.createQueryBuilder('e');
  for (const rel of opts.relations ?? []) {
    const parts = rel.split('.');
    const parent = parts.length > 1 ? parts[parts.length - 2] : 'e';
    const name = parts[parts.length - 1];
    qb.leftJoinAndSelect(`${parent}.${name}`, name);
  }
  if (query.search && opts.search?.length) {
    qb.andWhere(
      new Brackets((b) => {
        for (const col of opts.search!) b.orWhere(`${qualify(col)} ILIKE :search`, { search: `%${query.search}%` });
      }),
    );
  }
  for (const [key, col] of Object.entries(opts.filters ?? {})) {
    if (query[key] !== undefined && query[key] !== '') qb.andWhere(`${qualify(col)} = :f_${key}`, { [`f_${key}`]: query[key] });
  }
  extend?.(qb);
  const sortable = repo.metadata.columns.map((c) => c.propertyName);
  const [defCol, defDir] = opts.defaultSort ?? ['createdAt', 'DESC'];
  const sort = sortable.includes(query.sort) ? query.sort : defCol;
  const dir = query.dir ? (query.dir.toUpperCase() === 'ASC' ? 'ASC' : 'DESC') : defDir;
  qb.orderBy(`e.${sort}`, dir).skip((page - 1) * limit).take(limit);
  const [items, total] = await qb.getManyAndCount();
  return { items, total, page, limit };
}

/** Turn database constraint errors into readable 4xx responses. */
export async function guardDb<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof QueryFailedError) {
      const code = (e.driverError as { code?: string }).code;
      if (code === '23505') throw new ConflictException('A record with these details already exists');
      if (code === '23503') throw new ConflictException('This record is linked to other records and cannot be removed or changed this way');
      if (code === '23502' || code === '22P02' || code === '22007' || code === '22008')
        throw new BadRequestException('Some fields are missing or have an invalid value');
    }
    throw e;
  }
}

export interface CrudConfig<T> extends ListOptions {
  path: string;
  entity: Type<T>;
  /** Scalar fields the client may set. Anything else in the body is ignored. */
  fields: string[];
  /** Relation fields set by id, e.g. { level: 'levelId' } accepts body.levelId. */
  refs?: Record<string, string>;
  required?: string[];
  read: string[];
  write: string[];
  /** Field stamped with the acting user's name on create. */
  stampName?: string;
}

export function pick(body: Record<string, unknown>, cfg: Pick<CrudConfig<unknown>, 'fields' | 'refs'>) {
  const out: Record<string, unknown> = {};
  for (const f of cfg.fields) if (body[f] !== undefined) out[f] = body[f] === '' && (/date/i.test(f) || /(At|On)$/.test(f)) && !/Label$/.test(f) ? null : body[f]; // empty dates (dueDate, startsAt, paidOn) become NULL; "…Label", "description" and "section" stay text
  for (const [rel, key] of Object.entries(cfg.refs ?? {})) {
    if (body[key] !== undefined) out[rel] = body[key] ? { id: body[key] } : null;
  }
  return out;
}

/** Builds a permission-protected REST controller for a simple resource. */
export function crudController<T extends ObjectLiteral>(cfg: CrudConfig<T>): Type<unknown> {
  @Controller(cfg.path)
  class CrudController {
    constructor(@InjectRepository(cfg.entity) private repo: Repository<T>) {}

    @Get()
    @Perms(...cfg.read)
    list(@Query() query: Record<string, string>) {
      return paginate(this.repo, query, cfg);
    }

    @Post()
    @Perms(...cfg.write)
    create(@Body() body: Record<string, unknown>, @CurrentUser() actor: Actor) {
      const data = pick(body ?? {}, cfg);
      for (const r of cfg.required ?? []) {
        if (data[r] === undefined || data[r] === null || data[r] === '') throw new BadRequestException(`${r} is required`);
      }
      if (cfg.stampName) data[cfg.stampName] = actor.fullName;
      return guardDb(() => this.repo.save(this.repo.create(data as T)));
    }

    @Patch(':id')
    @Perms(...cfg.write)
    async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>) {
      const found = await this.repo.findOne({ where: { id } as never });
      if (!found) throw new NotFoundException('Record not found');
      return guardDb(() => this.repo.save(Object.assign(found, pick(body ?? {}, cfg))));
    }

    @Delete(':id')
    @Perms(...cfg.write)
    async remove(@Param('id', ParseUUIDPipe) id: string) {
      const res = await guardDb(() => this.repo.delete(id));
      if (!res.affected) throw new NotFoundException('Record not found');
      return { id, deleted: true };
    }
  }
  return CrudController;
}

export function csv(rows: Record<string, unknown>[], columns: string[]): string {
  const esc = (v: unknown) => {
    let s = v == null ? '' : String(v);
    // Neutralise spreadsheet formula injection in exported values.
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.join(','), ...rows.map((r) => columns.map((c) => esc(r[c])).join(','))].join('\r\n');
}

export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') (row.push(cell), (cell = ''));
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell || row.length) (row.push(cell), rows.push(row));
  const [header, ...body] = rows.filter((r) => r.some((c) => c.trim()));
  if (!header) return [];
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] ?? '').trim()])));
}
