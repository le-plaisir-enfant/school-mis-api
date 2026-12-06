import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { IsNull, MoreThan, Repository } from 'typeorm';
import { AuditService } from '../common/audit.js';
import { jwtSecret } from '../common/auth.js';
import { AuthToken, User } from '../entities/core.js';
import { MailService } from './mail.service.js';

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
export const SESSION_HOURS = 8;
const sha = (v: string) => createHash('sha256').update(v).digest('hex');

export function assertStrongPassword(pw: unknown): asserts pw is string {
  if (typeof pw !== 'string' || pw.length < 8 || !/[a-z]/i.test(pw) || !/\d/.test(pw))
    throw new BadRequestException('Password must be at least 8 characters and contain a letter and a number');
}

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(User) private users: Repository<User>,
    @InjectRepository(AuthToken) private tokens: Repository<AuthToken>,
    private mail: MailService,
    private audit: AuditService,
  ) {}

  private findByIdentifier(identifier: string) {
    const id = String(identifier ?? '').trim().toLowerCase();
    return this.users
      .createQueryBuilder('u')
      .addSelect('u.passwordHash')
      .leftJoinAndSelect('u.role', 'role')
      .where('LOWER(u.email) = :id OR LOWER(u.username) = :id', { id })
      .getOne();
  }

  sign(user: User) {
    return jwt.sign({ sub: user.id, v: user.tokenVersion }, jwtSecret(), { expiresIn: `${SESSION_HOURS}h` });
  }

  async login(identifier: string, password: string, ip: string) {
    const fail = () => new UnauthorizedException('Incorrect email/username or password');
    const user = await this.findByIdentifier(identifier);
    if (!user || !user.passwordHash || typeof password !== 'string') {
      await bcrypt.compare('x', '$2b$10$CwTycUXWue0Thq9StjUM0uJ8.x9cKq0bR8cKQy1qz7rZ8kq3nQx6u'); // even out timing
      void this.audit.log({ module: 'auth', action: 'LOGIN_FAILED', details: String(identifier).slice(0, 80), ip });
      throw fail();
    }
    if (user.lockedUntil && user.lockedUntil > new Date())
      throw new UnauthorizedException(`Too many failed attempts. Try again in ${LOCK_MINUTES} minutes or reset your password`);
    if (!(await bcrypt.compare(password, user.passwordHash))) {
      user.failedLogins += 1;
      if (user.failedLogins >= MAX_FAILED) {
        user.lockedUntil = new Date(Date.now() + LOCK_MINUTES * 60_000);
        user.failedLogins = 0;
      }
      await this.users.update(user.id, { failedLogins: user.failedLogins, lockedUntil: user.lockedUntil });
      void this.audit.log({ userId: user.id, userName: user.fullName, module: 'auth', action: 'LOGIN_FAILED', ip });
      throw fail();
    }
    if (user.status !== 'ACTIVE') throw new UnauthorizedException('This account is not active. Contact the system administrator');
    await this.users.update(user.id, { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() });
    void this.audit.log({ userId: user.id, userName: user.fullName, module: 'auth', action: 'LOGIN', ip });
    return { token: this.sign(user), user };
  }

  private async issue(user: User, type: AuthToken['type'], secret: string, minutes: number) {
    await this.tokens.delete({ user: { id: user.id }, type });
    await this.tokens.save(
      this.tokens.create({ user, type, tokenHash: sha(secret), expiresAt: new Date(Date.now() + minutes * 60_000) }),
    );
  }

  private async consume(type: AuthToken['type'], secret: string) {
    const token = await this.tokens.findOne({
      where: { type, tokenHash: sha(String(secret ?? '')), usedAt: IsNull(), expiresAt: MoreThan(new Date()) },
      relations: { user: true },
    });
    if (!token) throw new BadRequestException('This link or code is invalid or has expired');
    return token;
  }

  /** Create an invitation link for a new account (valid 72 hours). */
  async invite(user: User) {
    const secret = randomBytes(32).toString('hex');
    await this.issue(user, 'INVITE', secret, 72 * 60);
    const link = `${process.env.FRONTEND_URL ?? 'http://localhost:3000'}/set-password?token=${secret}`;
    const sent = await this.mail.send(
      user.email,
      'Your Le Plaisir d’Enfant MIS account',
      `Hello ${user.fullName},\n\nAn account has been created for you on the school MIS as ${user.role.name}.\n` +
        `Username: ${user.username}\nSet your password here (valid for 72 hours):\n${link}\n`,
    );
    // Without SMTP the administrator must pass the link on by hand.
    return { emailSent: sent, inviteLink: sent ? undefined : link };
  }

  /** Always answers the same way so accounts cannot be enumerated. */
  async forgot(identifier: string, ip: string) {
    const user = await this.findByIdentifier(identifier);
    if (user && user.status === 'ACTIVE') {
      const otp = String(randomInt(0, 1_000_000)).padStart(6, '0');
      await this.issue(user, 'OTP', `${user.id}:${otp}`, 10);
      await this.mail.send(user.email, 'Your MIS verification code', `Your verification code is ${otp}. It expires in 10 minutes.`);
      void this.audit.log({ userId: user.id, userName: user.fullName, module: 'auth', action: 'PASSWORD_RESET_REQUESTED', ip });
    }
    return { message: 'If the account exists, a verification code has been sent to its email address' };
  }

  async verifyOtp(identifier: string, otp: string) {
    const user = await this.findByIdentifier(identifier);
    const bad = new BadRequestException('The code is incorrect or has expired');
    if (!user) throw bad;
    const pending = await this.tokens.findOne({
      where: { user: { id: user.id }, type: 'OTP', usedAt: IsNull(), expiresAt: MoreThan(new Date()) },
    });
    if (!pending) throw bad;
    if (pending.attempts >= 5) {
      await this.tokens.delete(pending.id);
      throw new BadRequestException('Too many wrong attempts. Request a new code');
    }
    if (pending.tokenHash !== sha(`${user.id}:${String(otp ?? '').trim()}`)) {
      await this.tokens.increment({ id: pending.id }, 'attempts', 1);
      throw bad;
    }
    await this.tokens.update(pending.id, { usedAt: new Date() });
    const secret = randomBytes(32).toString('hex');
    await this.issue(user, 'RESET', secret, 15);
    return { resetToken: secret };
  }

  /** Used by both the invitation ("set password") and reset flows. */
  async setPassword(token: string, password: string, ip: string) {
    assertStrongPassword(password);
    let record: AuthToken;
    try {
      record = await this.consume('INVITE', token);
    } catch {
      record = await this.consume('RESET', token);
    }
    const user = record.user;
    if (user.status === 'INACTIVE') throw new BadRequestException('This account has been deactivated');
    await this.users.update(user.id, {
      passwordHash: await bcrypt.hash(password, 12),
      status: 'ACTIVE',
      failedLogins: 0,
      lockedUntil: null,
      tokenVersion: user.tokenVersion + 1,
    });
    await this.tokens.update(record.id, { usedAt: new Date() });
    void this.audit.log({
      userId: user.id,
      userName: user.fullName,
      module: 'auth',
      action: record.type === 'INVITE' ? 'ACCOUNT_ACTIVATED' : 'PASSWORD_RESET',
      ip,
    });
    return { activated: record.type === 'INVITE' };
  }

  async changePassword(userId: string, current: string, next: string) {
    assertStrongPassword(next);
    const user = await this.users
      .createQueryBuilder('u')
      .addSelect('u.passwordHash')
      .leftJoinAndSelect('u.role', 'role')
      .where('u.id = :userId', { userId })
      .getOneOrFail();
    if (!user.passwordHash || !(await bcrypt.compare(String(current ?? ''), user.passwordHash)))
      throw new BadRequestException('Current password is incorrect');
    user.tokenVersion += 1;
    await this.users.update(user.id, { passwordHash: await bcrypt.hash(next, 12), tokenVersion: user.tokenVersion });
    return this.sign(user);
  }
}
