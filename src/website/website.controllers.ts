import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  NotFoundException,
  type OnApplicationBootstrap,
  Param,
  Post,
  Put,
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
import { writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { Repository } from 'typeorm';
import { Perms, Public } from '../common/auth.js';
import { Setting } from '../entities/core.js';
import { CmsContent } from '../entities/operations.js';
import { PROGRAM_SEEDS } from './programs.js';

const MEDIA_DIR = resolve(process.env.UPLOAD_DIR ?? 'uploads', 'website');
const IMAGE_TYPES: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const LANGS = ['en', 'fr'];
const SITE_KEYS = ['phone', 'whatsapp', 'email', 'address', 'map', 'facebook', 'instagram', 'x', 'youtube', 'tiktok'];
const IMAGE_KEYS = ['logo', 'banner', 'about', 'philosophy', 'history', 'academics', 'admissions'];
const KEY = 'website';
const PROGRAMS_KEY = 'website.programsCopied';

/** What the Super Admin can change on the public website besides the list items (news, events, staff). */
export interface WebsiteSettings {
  /** Contact facts, the same in every language. */
  site: Record<string, string>;
  /** Pictures in fixed places; `hero` is the home page slideshow. */
  images: Record<string, string> & { hero?: string[] };
  /** Replacement texts per language, keyed by their place on the website (e.g. "about.historyText"). */
  text: Record<string, Record<string, string>>;
}

const EMPTY: WebsiteSettings = { site: {}, images: {}, text: {} };
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function clean(body: Partial<WebsiteSettings> | undefined): WebsiteSettings {
  const out: WebsiteSettings = { site: {}, images: {}, text: {} };
  for (const k of SITE_KEYS) {
    const v = str(body?.site?.[k], 300);
    if (v) out.site[k] = v;
  }
  for (const k of IMAGE_KEYS) {
    const v = str(body?.images?.[k], 500);
    if (v) out.images[k] = v;
  }
  const hero = Array.isArray(body?.images?.hero) ? body.images.hero.map((v) => str(v, 500)).filter(Boolean).slice(0, 8) : [];
  if (hero.length) out.images.hero = hero;
  for (const lang of LANGS) {
    const entries = Object.entries(body?.text?.[lang] ?? {})
      .filter(([k]) => /^[A-Za-z0-9.]{1,80}$/.test(k))
      .map(([k, v]) => [k, str(v, 6000)] as const)
      .filter(([, v]) => v)
      .slice(0, 200);
    if (entries.length) out.text[lang] = Object.fromEntries(entries);
  }
  return out;
}

@Controller()
export class WebsiteController implements OnApplicationBootstrap {
  constructor(
    @InjectRepository(Setting) private settings: Repository<Setting>,
    @InjectRepository(CmsContent) private cms: Repository<CmsContent>,
  ) {}

  /**
   * Copies the website's built-in programs into Website/CMS, once, so they can be edited there.
   * Introductions already written under "Texts" are kept. Never repeated, so deleted programs stay deleted.
   */
  async onApplicationBootstrap() {
    if (await this.settings.findOne({ where: { key: PROGRAMS_KEY } })) return;
    if (!(await this.cms.count({ where: { type: 'PROGRAM' } }))) {
      const { text } = await this.load();
      const perLanguage: Record<string, number> = {};
      for (const seed of PROGRAM_SEEDS) {
        const i = (perLanguage[seed.language] = (perLanguage[seed.language] ?? -1) + 1);
        const body = text[seed.language]?.[`academics.tabs.${i}.intro`] || seed.body;
        await this.cms.save(this.cms.create({ ...seed, body, type: 'PROGRAM', status: 'PUBLISHED', sortOrder: i + 1, publishedAt: new Date() }));
      }
    }
    await this.settings.save({ key: PROGRAMS_KEY, value: true });
  }

  private async load(): Promise<WebsiteSettings> {
    const row = await this.settings.findOne({ where: { key: KEY } });
    return { ...EMPTY, ...((row?.value as WebsiteSettings | null) ?? {}) };
  }

  /** Everything the public website needs, in one request. Only published items are included. */
  @Public()
  @Get('public/website')
  @Header('Cache-Control', 'public, max-age=60')
  async content() {
    const [settings, items] = await Promise.all([
      this.load(),
      this.cms.find({ where: { status: 'PUBLISHED' }, order: { sortOrder: 'ASC', publishedAt: 'DESC' } }),
    ]);
    return {
      ...settings,
      items: items.map(({ id, type, language, title, summary, body, details, imageUrl, images, dateLabel, timeLabel }) => ({ id, type, language, title, summary, body, details, imageUrl, images, dateLabel, timeLabel })),
    };
  }

  /** Pictures uploaded for the website. Names are random and limited to known image types. */
  @Public()
  @Get('public/media/:name')
  media(@Param('name') name: string, @Res({ passthrough: true }) res: Response) {
    const type = IMAGE_TYPES[extname(name).toLowerCase()];
    if (!/^[a-f0-9-]{36}\.[a-z]{3,4}$/.test(name) || !type) throw new NotFoundException('Picture not found');
    const path = join(MEDIA_DIR, name);
    if (!existsSync(path)) throw new NotFoundException('Picture not found');
    res.set({ 'Content-Type': type, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'cross-origin' });
    return new StreamableFile(createReadStream(path));
  }

  @Post('website-media')
  @Perms('cms.manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_IMAGE_BYTES } }))
  async upload(@UploadedFile() file: { originalname: string; buffer: Buffer } | undefined) {
    if (!file) throw new BadRequestException('Choose a picture to upload');
    const ext = extname(file.originalname).toLowerCase();
    if (!IMAGE_TYPES[ext]) throw new BadRequestException('Use a JPG, PNG, WEBP or GIF picture');
    mkdirSync(MEDIA_DIR, { recursive: true });
    const name = `${randomUUID()}${ext}`;
    await writeFile(join(MEDIA_DIR, name), file.buffer);
    return { url: `/api/public/media/${name}` };
  }

  @Get('website-settings')
  @Perms('cms.manage')
  get() {
    return this.load();
  }

  @Put('website-settings')
  @Perms('cms.manage')
  async save(@Body() body: Partial<WebsiteSettings>) {
    await this.settings.save({ key: KEY, value: clean(body) });
    return this.load();
  }
}
