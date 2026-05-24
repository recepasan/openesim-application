import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { IsString } from 'class-validator';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { AuthedUser } from '../auth/jwt.strategy';
import { TopUpService } from './topup.service';

class CreateTopUpDto {
  @IsString()
  slug!: string;
}

@Controller('esims/:id/topups')
@UseGuards(JwtAuthGuard)
export class TopUpController {
  constructor(private readonly topup: TopUpService) {}

  @Get()
  available(@CurrentUser() user: AuthedUser, @Param('id') id: string) {
    return this.topup.listAvailable(user.id, id);
  }

  @Post()
  create(
    @CurrentUser() user: AuthedUser,
    @Param('id') id: string,
    @Body() dto: CreateTopUpDto,
  ) {
    return this.topup.create(user.id, user.email, id, dto.slug);
  }
}
