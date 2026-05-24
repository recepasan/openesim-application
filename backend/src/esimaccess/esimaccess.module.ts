import { Global, Module } from '@nestjs/common';
import { EsimAccessService } from './esimaccess.service';
import { WebhookBootstrap } from './webhook-bootstrap.service';

@Global()
@Module({
  providers: [EsimAccessService, WebhookBootstrap],
  exports: [EsimAccessService],
})
export class EsimAccessModule {}
