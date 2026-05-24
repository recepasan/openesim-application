import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import { EsimcardService } from './esimcard.service';

class UnlimitedQueryDto {
  @IsOptional() @IsString() country?: string; // ISO Alpha-2 ("TR")
}

@ApiTags('catalog')
@Controller()
export class EsimcardController {
  constructor(private readonly svc: EsimcardService) {}

  /**
   * Unlimited packages from the esimcard.com reseller catalog.
   *
   *   GET /packages/unlimited            → all unlimited plans
   *   GET /packages/unlimited?country=TR → unlimited plans covering TR
   *
   * Same wire shape as /packages (PackageItem-ish) with two extras:
   *   - `unlimited: true`
   *   - `provider: "esimcard"`
   */
  @Get('packages/unlimited')
  list(@Query() q: UnlimitedQueryDto) {
    return this.svc.listUnlimited(q.country);
  }
}
