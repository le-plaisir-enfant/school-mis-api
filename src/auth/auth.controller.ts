import { Body, Controller, Get, HttpCode, Ip, Post, Res } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Response } from 'express';
import { Repository } from 'typeorm';
import { type Actor, COOKIE, CurrentUser, Public } from '../common/auth.js';
import { User } from '../entities/core.js';
import { AuthService, SESSION_HOURS } from './auth.service.js';

const cookieOptions = () => ({
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: process.env.NODE_ENV === 'production',
  path: '/',
  maxAge: SESSION_HOURS * 3600_000,
});

@Controller('auth')
export class AuthController {
  constructor(
    private auth: AuthService,
    @InjectRepository(User) private users: Repository<User>,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body() body: { identifier: string; password: string }, @Ip() ip: string, @Res({ passthrough: true }) res: Response) {
    const { token } = await this.auth.login(body?.identifier, body?.password, ip);
    res.cookie(COOKIE, token, cookieOptions());
    return { ok: true };
  }

  @Post('logout')
  @HttpCode(200)
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  }

  @Get('me')
  async me(@CurrentUser() actor: Actor) {
    const user = await this.users.findOneOrFail({ where: { id: actor.id } });
    return {
      id: user.id,
      fullName: user.fullName,
      username: user.username,
      email: user.email,
      role: { key: user.role.key, name: user.role.name, scope: user.role.scope },
      permissions: user.role.permissions,
    };
  }

  @Public()
  @Post('forgot-password')
  @HttpCode(200)
  forgot(@Body() body: { identifier: string }, @Ip() ip: string) {
    return this.auth.forgot(body?.identifier, ip);
  }

  @Public()
  @Post('verify-otp')
  @HttpCode(200)
  verifyOtp(@Body() body: { identifier: string; otp: string }) {
    return this.auth.verifyOtp(body?.identifier, body?.otp);
  }

  @Public()
  @Post('set-password')
  @HttpCode(200)
  setPassword(@Body() body: { token: string; password: string }, @Ip() ip: string) {
    return this.auth.setPassword(body?.token, body?.password, ip);
  }

  @Post('change-password')
  @HttpCode(200)
  async change(
    @Body() body: { currentPassword: string; newPassword: string },
    @CurrentUser() actor: Actor,
    @Res({ passthrough: true }) res: Response,
  ) {
    res.cookie(COOKIE, await this.auth.changePassword(actor.id, body?.currentPassword, body?.newPassword), cookieOptions());
    return { ok: true };
  }
}
