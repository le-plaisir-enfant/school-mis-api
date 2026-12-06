import { Injectable, Logger } from '@nestjs/common';
import nodemailer from 'nodemailer';

/**
 * Sends email through SMTP when SMTP_HOST is configured. Without SMTP (local
 * development) the message is written to the server log instead.
 */
@Injectable()
export class MailService {
  private log = new Logger('Mail');
  readonly configured = !!process.env.SMTP_HOST;
  private transport = this.configured
    ? nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT ?? 587),
        secure: Number(process.env.SMTP_PORT) === 465,
        auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
      })
    : null;

  async send(to: string, subject: string, text: string): Promise<boolean> {
    if (!this.transport) {
      this.log.warn(`SMTP not configured. Email to ${to} — ${subject}\n${text}`);
      return false;
    }
    try {
      await this.transport.sendMail({ from: process.env.SMTP_FROM ?? process.env.SMTP_USER, to, subject, text });
      return true;
    } catch (e) {
      this.log.error(`Could not send email to ${to}: ${(e as Error).message}`);
      return false;
    }
  }
}
