import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { AppModule, ObserveInstrument } from './app.module.js';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    instrument: ObserveInstrument,
  });
  app.setGlobalPrefix('api');
  app.use(cookieParser());
  app.useBodyParser('json', { limit: '2mb' });
  app.set('trust proxy', 'loopback'); // real client IP when behind the Next.js proxy
  // The MIS frontend proxies /api to this server. The public website is on its own address and
  // calls the public endpoints directly, so it is allowed too (WEBSITE_URL, comma separated for several).
  const origins = [process.env.FRONTEND_URL ?? 'http://localhost:3000', ...(process.env.WEBSITE_URL ?? 'http://localhost:3001').split(',')].map((o) => o.trim().replace(/\/$/, '')).filter(Boolean);
  app.enableCors({ origin: origins, credentials: true });
  await app.listen(process.env.PORT ?? 4000);
}
await bootstrap();
