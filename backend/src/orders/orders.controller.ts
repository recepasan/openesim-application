import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { AuthedUser } from '../auth/jwt.strategy';
import { CreateOrderDto } from './dto';
import { OrdersService } from './orders.service';

@Controller('orders')
@UseGuards(JwtAuthGuard)
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Post()
  create(@CurrentUser() user: AuthedUser, @Body() dto: CreateOrderDto) {
    return this.orders.create(user.id, user.email, dto);
  }

  @Get()
  list(@CurrentUser() user: AuthedUser) {
    return this.orders.listForUser(user.id);
  }

  @Get(':id')
  status(@CurrentUser() user: AuthedUser, @Param('id') id: string) {
    return this.orders.getStatus(user.id, id);
  }
}
