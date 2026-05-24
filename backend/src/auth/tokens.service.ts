import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';

export interface JwtPayload {
  sub: string;
  email: string;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

@Injectable()
export class TokensService {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  private parseTtl(ttl: string, defaultSec: number): number {
    // accepts "15m", "30d", "3600"
    const m = /^(\d+)([smhd])?$/.exec(ttl);
    if (!m) return defaultSec;
    const n = Number(m[1]);
    switch (m[2]) {
      case 's': return n;
      case 'm': return n * 60;
      case 'h': return n * 3600;
      case 'd': return n * 86400;
      default: return n;
    }
  }

  async issuePair(user: { id: string; email: string }): Promise<TokenPair> {
    const accessTtl = this.parseTtl(this.config.get<string>('JWT_ACCESS_TTL') ?? '15m', 900);
    const refreshTtl = this.parseTtl(this.config.get<string>('JWT_REFRESH_TTL') ?? '30d', 2_592_000);

    const accessToken = await this.jwt.signAsync(
      { sub: user.id, email: user.email } satisfies JwtPayload,
      {
        secret: this.config.getOrThrow<string>('JWT_ACCESS_SECRET'),
        expiresIn: accessTtl,
      },
    );

    // Refresh token: opaque random string; we store its hash and rotate on use.
    const refreshToken = crypto.randomBytes(48).toString('base64url');
    const tokenHash = crypto.createHash('sha256').update(refreshToken).digest('hex');

    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash,
        expiresAt: new Date(Date.now() + refreshTtl * 1000),
      },
    });

    return { accessToken, refreshToken, expiresIn: accessTtl };
  }

  /** Rotates a refresh token: validates current, revokes it, issues a new pair. */
  async rotate(refreshToken: string): Promise<TokenPair> {
    const tokenHash = crypto.createHash('sha256').update(refreshToken).digest('hex');
    const row = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (!row || row.revokedAt || row.expiresAt < new Date()) {
      throw new Error('Invalid refresh token');
    }

    await this.prisma.refreshToken.update({
      where: { id: row.id },
      data: { revokedAt: new Date() },
    });

    return this.issuePair({ id: row.userId, email: row.user.email });
  }

  async revokeAllForUser(userId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
