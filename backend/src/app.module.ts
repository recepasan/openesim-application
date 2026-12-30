import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from './auth/auth.module';
import { validateEnv } from './config/env';
import { CatalogModule } from './catalog/catalog.module';
import { EsimAccessModule } from './esimaccess/esimaccess.module';
import { EsimcardModule } from './esimcard/esimcard.module';
import { EsimModule } from './esim/esim.module';
import { HealthController } from './health/health.controller';
import { MailerModule } from './mailer/mailer.module';
import { NotificationsModule } from './notifications/notifications.module';
import { OrdersModule } from './orders/orders.module';
import { PaymentsModule } from './payments/payments.module';
import { PrismaModule } from './prisma/prisma.module';
import { QueueModule } from './queue/queue.module';
import { AppLoggerModule } from './shared/logger.module';
import { RateLimitGuard } from './shared/rate-limit.guard';
import { UsersModule } from './users/users.module';
import { WebhooksModule } from './webhooks/webhooks.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: process.env.NODE_ENV === 'test',
      validate: validateEnv,
    }),
    AppLoggerModule,
    PrismaModule,
    QueueModule,
    MailerModule,
    NotificationsModule,
    EsimAccessModule,
    EsimcardModule,
    PaymentsModule,
    AuthModule,
    UsersModule,
    CatalogModule,
    OrdersModule,
    EsimModule,
    WebhooksModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: RateLimitGuard }],
})
export class AppModule {}
