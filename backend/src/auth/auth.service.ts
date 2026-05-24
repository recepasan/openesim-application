import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { MailerService } from '../mailer/mailer.service';
import { TokensService } from './tokens.service';

const BCRYPT_ROUNDS = 12;
const EMAIL_VERIFY_TTL_HOURS = 48;
const PASSWORD_RESET_TTL_HOURS = 2;

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokensService,
    private readonly mailer: MailerService,
  ) {}

  async register(email: string, password: string, locale: string) {
    const lower = email.toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email: lower } });
    if (existing) throw new ConflictException('Email already in use');

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const user = await this.prisma.user.create({
      data: { email: lower, passwordHash, locale },
    });

    await this.sendVerificationEmail(user.id, user.email);

    return this.tokens.issuePair({ id: user.id, email: user.email });
  }

  async login(email: string, password: string) {
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (!user || user.deletedAt) throw new UnauthorizedException('Invalid credentials');

    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok) throw new UnauthorizedException('Invalid credentials');

    return this.tokens.issuePair({ id: user.id, email: user.email });
  }

  async refresh(refreshToken: string) {
    try {
      return await this.tokens.rotate(refreshToken);
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }
  }

  async logout(userId: string) {
    await this.tokens.revokeAllForUser(userId);
  }

  // ===== Email verification =====

  async sendVerificationEmail(userId: string, email: string): Promise<void> {
    const raw = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashToken(raw);
    await this.prisma.emailVerificationToken.create({
      data: {
        userId,
        tokenHash,
        expiresAt: new Date(Date.now() + EMAIL_VERIFY_TTL_HOURS * 3600 * 1000),
      },
    });
    await this.mailer.sendVerifyEmail(email, raw);
  }

  async verifyEmail(token: string): Promise<void> {
    const tokenHash = hashToken(token);
    const row = await this.prisma.emailVerificationToken.findUnique({ where: { tokenHash } });
    if (!row || row.consumedAt || row.expiresAt < new Date()) {
      throw new UnauthorizedException('Invalid or expired token');
    }
    await this.prisma.$transaction([
      this.prisma.emailVerificationToken.update({
        where: { id: row.id },
        data: { consumedAt: new Date() },
      }),
      this.prisma.user.update({
        where: { id: row.userId },
        data: { emailVerifiedAt: new Date() },
      }),
    ]);
  }

  // ===== Password reset =====

  async forgotPassword(email: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    // Do not leak whether the email exists; silently no-op if not found.
    if (!user || user.deletedAt) return;

    const raw = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashToken(raw);
    await this.prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash,
        expiresAt: new Date(Date.now() + PASSWORD_RESET_TTL_HOURS * 3600 * 1000),
      },
    });
    await this.mailer.sendPasswordReset(user.email, raw);
  }

  async resetPassword(token: string, newPassword: string): Promise<void> {
    const tokenHash = hashToken(token);
    const row = await this.prisma.passwordResetToken.findUnique({ where: { tokenHash } });
    if (!row || row.consumedAt || row.expiresAt < new Date()) {
      throw new UnauthorizedException('Invalid or expired token');
    }

    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    await this.prisma.$transaction([
      this.prisma.passwordResetToken.update({
        where: { id: row.id },
        data: { consumedAt: new Date() },
      }),
      this.prisma.user.update({
        where: { id: row.userId },
        data: { passwordHash },
      }),
    ]);
    // Force re-login on all devices after password change.
    await this.tokens.revokeAllForUser(row.userId);
  }
}
