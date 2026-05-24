import { Module } from '@nestjs/common';
import { EsimcardController } from './esimcard.controller';
import { EsimcardService } from './esimcard.service';

@Module({
  controllers: [EsimcardController],
  providers: [EsimcardService],
  exports: [EsimcardService],
})
export class EsimcardModule {}
