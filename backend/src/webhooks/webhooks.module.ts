import { MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common';
import { EsimAccessWebhookController } from './esimaccess.controller';
import { EsimAccessWebhookProcessor } from './esimaccess.processor';
import { EsimAccessIpAllowlistMiddleware } from './ip-allowlist.middleware';
import { StripeWebhookController } from './stripe.controller';
import { StripeWebhookProcessor } from './stripe.processor';
import { WebhookReconciliationService } from './webhook-reconciliation.service';

@Module({
  controllers: [EsimAccessWebhookController, StripeWebhookController],
  providers: [
    EsimAccessWebhookProcessor,
    StripeWebhookProcessor,
    WebhookReconciliationService,
    EsimAccessIpAllowlistMiddleware,
  ],
})
export class WebhooksModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(EsimAccessIpAllowlistMiddleware)
      .forRoutes({ path: 'webhooks/esimaccess', method: RequestMethod.POST });
  }
}
