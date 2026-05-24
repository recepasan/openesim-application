import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { EsimcardService } from '../esimcard/esimcard.service';
import { CatalogService } from './catalog.service';

class PackageQueryDto {
  @IsOptional() @IsString() country?: string;       // Alpha-2 ISO, "!RG", "!GL"
  @IsOptional() @IsIn(['BASE', 'TOPUP']) type?: 'BASE' | 'TOPUP';
  @IsOptional() @IsIn(['1', '2']) dataType?: '1' | '2'; // 1=Fixed, 2=DayPass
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
   * Returns the catalog for the requested filter, merged from BOTH providers:
   *
   *   - eSIM Access:  the bulk of country/regional fixed-data plans, minus
   *                   any "FUP"-named SKU (those are duplicated below).
   *   - esimcard.com: unlimited (FUP-throttled) data plans for the country.
   *
   * The merge is only applied to BASE country queries — TOPUP requests stay
   * on the eSIM Access path because top-up flows are vendor-specific.
   */
  @Get('packages')
  async packages(@Query() q: PackageQueryDto) {
    const type = q.type ?? 'BASE';
    const access = await this.catalog.listPackages({
      locationCode: q.country,
      type,
      dataType: q.dataType,
    });

    if (type !== 'BASE') return access;

    const unlimited = await this.esimcard.listUnlimited(q.country);
    // Sort: cheapest first. Mobile re-sorts/filters anyway; this is just the
    // default order for callers who don't.
    return [...access, ...unlimited].sort(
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
