import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { AuthedUser } from '../auth/jwt.strategy';
import { EsimService } from './esim.service';

@Controller('esims')
@UseGuards(JwtAuthGuard)
export class EsimController {
  constructor(private readonly esim: EsimService) {}

  @Get()
  list(@CurrentUser() user: AuthedUser) {
    return this.esim.listForUser(user.id);
  }

  @Get(':id')
  one(@CurrentUser() user: AuthedUser, @Param('id') id: string) {
    return this.esim.getOne(user.id, id);
  }

  @Get(':id/usage')
  usage(@CurrentUser() user: AuthedUser, @Param('id') id: string) {
    return this.esim.getUsage(user.id, id);
  }
}
