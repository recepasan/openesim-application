import { Global, Module } from '@nestjs/common';
import { EsimcardProvisioningService } from './esimcard-provisioning.service';
import { EsimcardController } from './esimcard.controller';
import { EsimcardService } from './esimcard.service';

@Global()
@Module({
  controllers: [EsimcardController],
  providers: [EsimcardService, EsimcardProvisioningService],
  exports: [EsimcardService, EsimcardProvisioningService],
})
export class EsimcardModule {}
