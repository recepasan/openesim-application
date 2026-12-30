import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { EsimcardService } from '../esimcard/esimcard.service';
import { CatalogService } from './catalog.service';

class PackageQueryDto {
  @IsOptional() @IsString() country?: string;
  @IsOptional() @IsIn(['BASE', 'TOPUP']) type?: 'BASE' | 'TOPUP';
  @IsOptional() @IsIn(['1', '2']) dataType?: '1' | '2';
}

@Controller()
export class CatalogController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly esimcard: EsimcardService,
  ) {}

  @Get('regions')
  regions() {
    return this.catalog.listRegions();
  }

  /**
   * BASE catalog merges eSIM Access with eSIMCard unlimited plans. TOPUP stays
   * on eSIM Access because the supplied eSIMCard API exposes availability but
   * no documented top-up purchase endpoint.
   */
  @Get('packages')
  async packages(@Query() q: PackageQueryDto) {
    const type = q.type ?? 'BASE';
    const accessPlans = await this.catalog.listPackages({
      locationCode: q.country,
      type,
      dataType: q.dataType,
    });

    if (type === 'TOPUP') return accessPlans;

    const unlimitedPlans = await this.esimcard.listUnlimited(q.country);
    return [...accessPlans, ...unlimitedPlans].sort(
      (a, b) => (a.price ?? 0) - (b.price ?? 0),
    );
  }

  @Get('packages/:slug')
  async one(@Param('slug') slug: string) {
    const pkg = await this.catalog.getPackageBySlug(slug);
    if (!pkg) throw new NotFoundException('Package not found');
    return pkg;
  }
}
