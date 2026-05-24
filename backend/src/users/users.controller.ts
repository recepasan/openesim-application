import { Body, Controller, Delete, Get, HttpCode, Patch, UseGuards } from '@nestjs/common';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { AuthedUser } from '../auth/jwt.strategy';
import { TokensService } from '../auth/tokens.service';
import { PrismaService } from '../prisma/prisma.service';

class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @IsIn(['tr', 'en'])
  locale?: string;
}

@Controller('me')
@UseGuards(JwtAuthGuard)
export class UsersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokensService,
  ) {}

  @Get()
  async me(@CurrentUser() user: AuthedUser) {
    return user;
  }

  @Patch()
  async update(@CurrentUser() user: AuthedUser, @Body() dto: UpdateProfileDto) {
    const updated = await this.prisma.user.update({
      where: { id: user.id },
      data: { locale: dto.locale ?? undefined },
    });
    return { id: updated.id, email: updated.email, locale: updated.locale };
  }

  @Delete()
  @HttpCode(204)
  async deleteAccount(@CurrentUser() user: AuthedUser) {
    // Soft delete: keep ESIM history for billing/compliance, but block login.
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user.id },
        data: {
          deletedAt: new Date(),
          email: `deleted-${user.id}@deleted.local`, // free up email
        },
      }),
    ]);
    await this.tokens.revokeAllForUser(user.id);
  }
}
