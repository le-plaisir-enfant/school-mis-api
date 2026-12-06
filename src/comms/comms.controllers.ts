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
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { InjectRepository } from '@nestjs/typeorm';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync } from 'node:fs';
import { unlink, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { Repository } from 'typeorm';
import { MailService } from '../auth/mail.service.js';
import { type Actor, CurrentUser, Perms, can } from '../common/auth.js';
import { guardDb, paginate, pick } from '../common/crud.js';
import { Message, Notice, Task } from '../entities/operations.js';
import { DocumentFile, Guardian, Student } from '../entities/school.js';

@Controller('notices')
export class NoticesController {
  constructor(@InjectRepository(Notice) private notices: Repository<Notice>) {}

  /** The notice board every signed-in staff member sees: published notices only. */
  @Get()
  @Perms('notices.view')
  board(@Query() q: Record<string, string>) {
    return paginate(this.notices, q, { search: ['title', 'body'] }, (qb) => qb.andWhere("e.status = 'PUBLISHED'"));
  }
}

@Controller('messages')
export class MessagesController {
  constructor(
    @InjectRepository(Message) private messages: Repository<Message>,
    @InjectRepository(Guardian) private guardians: Repository<Guardian>,
    @InjectRepository(Student) private students: Repository<Student>,
    private mail: MailService,
  ) {}

  @Get()
  @Perms('messages.view')
  list(@Query() q: Record<string, string>, @CurrentUser() actor: Actor) {
    return paginate(
      this.messages,
      q,
      { relations: ['student', 'guardian'], search: ['subject', 'body', 'student.firstName', 'student.lastName'], filters: { studentId: 'student.id', type: 'type', topic: 'topic' } },
      // Without the guardian-contacts permission a user only sees what they sent.
      (qb) => !can(actor, 'guardians.view') && qb.andWhere('e.sentById = :me', { me: actor.id }),
    );
  }

  /**
   * Individual message to one student's guardian, or an announcement to the
   * guardians of a class / the whole school. Email is sent when SMTP is set
   * up and the guardian has an address; every message is kept in history.
   */
  @Post()
  @Perms('messages.send')
  async send(@Body() body: Record<string, string>, @CurrentUser() actor: Actor) {
    const subject = String(body?.subject ?? '').trim();
    const text = String(body?.body ?? '').trim();
    if (!subject || !text) throw new BadRequestException('Subject and message are required');
    const topic = ['GENERAL', 'ACADEMIC', 'ATTENDANCE', 'FINANCE'].includes(body.topic) ? body.topic : 'GENERAL';
    let targets: Guardian[];
    if (body.type === 'ANNOUNCEMENT') {
      const qb = this.guardians.createQueryBuilder('g').innerJoinAndSelect('g.student', 's').where("s.status = 'ACTIVE' AND g.isPrimary = true");
      if (body.classId) qb.andWhere('s.currentClassId = :classId', { classId: body.classId });
      targets = await qb.getMany();
      if (!targets.length) throw new BadRequestException('No guardians found for this audience');
    } else {
      if (!body.studentId) throw new BadRequestException('Choose a student');
      const all = await this.guardians.find({ where: { student: { id: body.studentId } }, relations: { student: true } });
      const chosen = body.guardianId ? all.filter((g) => g.id === body.guardianId) : all.filter((g) => g.isPrimary).slice(0, 1);
      targets = chosen.length ? chosen : all.slice(0, 1);
      if (!targets.length) throw new BadRequestException('This student has no guardian on record');
    }
    let emailed = 0;
    const rows: Message[] = [];
    for (const g of targets) {
      const sent = g.email ? await this.mail.send(g.email, subject, text) : false;
      if (sent) emailed++;
      rows.push(
        this.messages.create({
          type: body.type === 'ANNOUNCEMENT' ? 'ANNOUNCEMENT' : 'INDIVIDUAL',
          student: g.student,
          guardian: g,
          topic,
          subject,
          body: text,
          recipient: g.fullName,
          deliveryStatus: sent ? 'EMAILED' : 'RECORDED',
          sentById: actor.id,
          sentByName: actor.fullName,
        }),
      );
    }
    await this.messages.save(rows);
    return { recorded: rows.length, emailed };
  }
}

const TASK_FIELDS = { fields: ['title', 'description', 'dueDate', 'status', 'priority'], refs: { assignedTo: 'assignedToId' } };

@Controller('tasks')
export class TasksController {
  constructor(@InjectRepository(Task) private tasks: Repository<Task>) {}

  @Get()
  @Perms('tasks.view')
  list(@Query() q: Record<string, string>, @CurrentUser() actor: Actor) {
    return paginate(this.tasks, q, { relations: ['assignedTo'], search: ['title', 'description'], filters: { status: 'status' } }, (qb) => {
      if (!can(actor, 'tasks.manage') || q.mine === 'true') qb.andWhere('assignedTo.id = :me', { me: actor.id });
    }).then((p) => ({ ...p, items: p.items.map((t) => ({ ...t, assignedTo: t.assignedTo && { id: t.assignedTo.id, fullName: t.assignedTo.fullName } })) }));
  }

  @Post()
  @Perms('tasks.manage')
  create(@Body() body: Record<string, unknown>, @CurrentUser() actor: Actor) {
    if (!String(body?.title ?? '').trim()) throw new BadRequestException('Title is required');
    return guardDb(() => this.tasks.save(this.tasks.create({ ...pick(body, TASK_FIELDS), createdByName: actor.fullName })));
  }

  /** Managers can edit anything; an assignee can only move their own task's status. */
  @Patch(':id')
  @Perms('tasks.view')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>, @CurrentUser() actor: Actor) {
    const task = await this.tasks.findOne({ where: { id }, relations: { assignedTo: true } });
    if (!task) throw new NotFoundException('Task not found');
    if (can(actor, 'tasks.manage')) Object.assign(task, pick(body ?? {}, TASK_FIELDS));
    else if (task.assignedTo?.id === actor.id && ['PENDING', 'IN_PROGRESS', 'COMPLETED'].includes(String(body?.status))) task.status = body.status as Task['status'];
    else throw new ForbiddenException('You can only update the status of tasks assigned to you');
    await guardDb(() => this.tasks.save(task));
    return { id };
  }

  @Delete(':id')
  @Perms('tasks.manage')
  async remove(@Param('id', ParseUUIDPipe) id: string) {
    await this.tasks.delete(id);
    return { id, deleted: true };
  }
}

interface UploadedDoc {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

const UPLOAD_DIR = resolve(process.env.UPLOAD_DIR ?? 'uploads');
const ALLOWED = ['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.csv', '.png', '.jpg', '.jpeg', '.txt'];
const MAX_BYTES = 10 * 1024 * 1024;

/** Which permission protects documents of each owner type. */
const OWNER_PERM: Record<string, string> = { STUDENT: 'students.view', STAFF: 'staff.view', FINANCE: 'finance.view' };

@Controller('documents')
export class DocumentsController {
  constructor(@InjectRepository(DocumentFile) private docs: Repository<DocumentFile>) {}

  private allowedOwnerTypes(actor: Actor) {
    return ['GENERAL', ...Object.keys(OWNER_PERM).filter((t) => can(actor, OWNER_PERM[t]))];
  }

  @Get()
  @Perms('documents.view')
  list(@Query() q: Record<string, string>, @CurrentUser() actor: Actor) {
    return paginate(this.docs, q, { search: ['title', 'fileName', 'category'], filters: { ownerType: 'ownerType', ownerId: 'ownerId', category: 'category' } }, (qb) =>
      qb.andWhere('e.ownerType IN (:...types)', { types: this.allowedOwnerTypes(actor) }),
    );
  }

  @Post()
  @Perms('documents.manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_BYTES } }))
  async upload(@UploadedFile() file: UploadedDoc | undefined, @Body() body: Record<string, string>, @CurrentUser() actor: Actor) {
    if (!file) throw new BadRequestException('Choose a file to upload');
    const ext = extname(file.originalname).toLowerCase();
    if (!ALLOWED.includes(ext)) throw new BadRequestException(`File type not allowed. Use: ${ALLOWED.join(', ')}`);
    const ownerType = (['STUDENT', 'STAFF', 'FINANCE'].includes(body.ownerType) ? body.ownerType : 'GENERAL') as DocumentFile['ownerType'];
    if (!this.allowedOwnerTypes(actor).includes(ownerType)) throw new ForbiddenException('You cannot attach documents to this kind of record');
    mkdirSync(UPLOAD_DIR, { recursive: true });
    // Stored under a random name; the original name is only kept as a label.
    const storedName = `${randomUUID()}${ext}`;
    await writeFile(join(UPLOAD_DIR, storedName), file.buffer);
    const doc = await this.docs.save(
      this.docs.create({
        title: String(body.title ?? '').trim() || file.originalname,
        category: body.category || 'GENERAL',
        ownerType,
        ownerId: body.ownerId || null,
        fileName: Buffer.from(file.originalname, 'latin1').toString('utf8').replace(/[\\/:*?"<>|\r\n]/g, '_'),
        storedName,
        mimeType: file.mimetype,
        size: file.size,
        uploadedByName: actor.fullName,
      }),
    );
    return { id: doc.id };
  }

  private async find(id: string, actor: Actor) {
    const doc = await this.docs.createQueryBuilder('d').addSelect('d.storedName').where('d.id = :id', { id }).getOne();
    if (!doc || !this.allowedOwnerTypes(actor).includes(doc.ownerType)) throw new NotFoundException('Document not found');
    return doc;
  }

  @Get(':id/download')
  @Perms('documents.view')
  async download(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor, @Res({ passthrough: true }) res: Response) {
    const doc = await this.find(id, actor);
    const path = join(UPLOAD_DIR, doc.storedName);
    if (!existsSync(path)) throw new NotFoundException('The file is missing from storage');
    res.set({
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(doc.fileName)}`,
      'X-Content-Type-Options': 'nosniff',
    });
    return new StreamableFile(createReadStream(path));
  }

  @Delete(':id')
  @Perms('documents.manage')
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    const doc = await this.find(id, actor);
    await this.docs.delete(id);
    await unlink(join(UPLOAD_DIR, doc.storedName)).catch(() => undefined);
    return { id, deleted: true };
  }
}
