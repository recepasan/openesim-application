import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from './auth/auth.module';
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
import { UsersModule } from './users/users.module';
import { WebhooksModule } from './webhooks/webhooks.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    AppLoggerModule,
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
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
})
export class AppModule {}
