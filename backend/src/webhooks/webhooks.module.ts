import { MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common';
import { EsimAccessWebhookController } from './esimaccess.controller';
import { EsimAccessWebhookProcessor } from './esimaccess.processor';
import { EsimAccessIpAllowlistMiddleware } from './ip-allowlist.middleware';
import { StripeWebhookController } from './stripe.controller';

@Module({
  controllers: [EsimAccessWebhookController, StripeWebhookController],
  providers: [EsimAccessWebhookProcessor, EsimAccessIpAllowlistMiddleware],
})
export class WebhooksModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(EsimAccessIpAllowlistMiddleware)
      .forRoutes({ path: 'webhooks/esimaccess', method: RequestMethod.POST });
  }
}
