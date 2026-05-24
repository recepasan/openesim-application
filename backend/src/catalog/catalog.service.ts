import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import { EsimAccessService } from '../esimaccess/esimaccess.service';
import {
  LocationItem,
  PackageItem,
  PackageListRequest,
} from '../esimaccess/esimaccess.types';
import { EsimcardService } from '../esimcard/esimcard.service';
import { REDIS } from '../queue/queue.module';

const PACKAGES_TTL_SECONDS = 3600; // 1h
const REGIONS_TTL_SECONDS = 86_400; // 24h

/**
 * Read-through cache around eSIM Access listing endpoints.
 *
 * Why cache: 8 req/sec is shared across all callers, and the catalog rarely
 * changes within an hour. Caching also lets us answer ~all package requests
 * from Redis instead of round-tripping to the upstream.
 *
 * Key shape: `cat:packages:<country>:<type>:<dataType>` etc.
 */
@Injectable()
export class CatalogService {
  private readonly log = new Logger(CatalogService.name);
  private readonly margin: number;
  private readonly flatCents: number;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly esimAccess: EsimAccessService,
    private readonly esimcard: EsimcardService,
    private readonly config: ConfigService,
  ) {
    // PRICE_MARGIN: multiplier on the provider wholesale `price`. 1.25 = +25%.
    // PRICE_FLAT_USD: flat USD surcharge on top, in dollars. 0 by default.
    this.margin = Number(this.config.get('PRICE_MARGIN') ?? '1.25');
    this.flatCents = Math.round(Number(this.config.get('PRICE_FLAT_USD') ?? '0') * 100);
    this.log.log(`Price markup: margin=${this.margin}x, flat=$${this.flatCents / 100}`);
  }

  /**
   * Apply margin and round UP to the next cent. Cent precision is what
   * customers expect on payment surfaces ($0.45, $7.67, $10.00); coarser
   * rounding either gives away cents ($0.45 → $0.40) or surprises users
   * with bumps ($0.45 → $0.50). Always ceil so we never undershoot the
   * configured margin.
   *
   * Output keeps the vendor encoding (USD * 10_000) on a single `price`
   * field. We strip `retailPrice`, `currencyCode` and other vendor-only
   * fields the mobile client doesn't need so the wire shape stays small
   * and there's exactly one number to display.
   */
  private withMarkup(items: PackageItem[]): Partial<PackageItem>[] {
    return items.flatMap((p) => {
      // Upstream occasionally returns a package without a usable `price`
      // field (seen on TR after a vendor catalog change). A 0 / NaN price
      // would render as "$0" in the app, which is worse than not seeing
      // the row at all — skip it and warn so we notice.
      if (typeof p.price !== 'number' || !Number.isFinite(p.price) || p.price <= 0) {
        this.log.warn(
          `Dropping package ${p.slug ?? p.packageCode}: invalid upstream price ${p.price}`,
        );
        return [];
      }
      const wholesaleUsd = p.price / 10000;
      const flatUsd = this.flatCents / 100;
      const raw = wholesaleUsd * this.margin + flatUsd;
      // Ceil to cents: 6.13×1.25=7.6625 → 7.67, 0.30×1.5=0.45 → 0.45.
      const customerUsd = Math.ceil(raw * 100) / 100;
      const encoded = Math.round(customerUsd * 10000);

      // Strip vendor-only / redundant fields. Keep what the mobile uses.
      const {
        // dropped:
        retailPrice: _r,
        currencyCode: _c,
        favorite: _f,
        smsStatus: _s,
        activeType: _a,
        ipExport: _i,
        ...keep
      } = p;
      return [{ ...keep, price: encoded }];
    });
  }

  // ===== Regions / countries =====
  async listRegions(): Promise<LocationItem[]> {
    const key = 'cat:regions';
    const cached = await this.redis.get(key);
    if (cached) return JSON.parse(cached);

    const fresh = await this.esimAccess.listRegions();
    await this.redis.set(key, JSON.stringify(fresh), 'EX', REGIONS_TTL_SECONDS);
    return fresh;
  }

  // ===== Packages =====
  async listPackages(filters: PackageListRequest = {}): Promise<Partial<PackageItem>[]> {
    const key = this.packagesKey(filters);
    const cached = await this.redis.get(key);
    if (cached) return JSON.parse(cached);

    const fresh = await this.esimAccess.listPackages(filters);
    const narrowed = this.narrowToCountry(fresh, filters.locationCode);
    const withoutFup = this.dropFupThrottled(narrowed);
    const marked = this.withMarkup(withoutFup);
    await this.redis.set(key, JSON.stringify(marked), 'EX', PACKAGES_TTL_SECONDS);
    return marked;
  }

  /**
   * Drop any plan that's actually FUP-throttled. Two upstream encodings:
   *   - explicit "FUP" in the package name (e.g. "Turkey 1GB/Day FUP1Mbps")
   *   - a non-empty `fupPolicy` field carrying just the throttle speed
   *     (seen on "Turkey 500MB/Day", "Turkey 5GB/Day" — name says nothing
   *     about FUP, only the metadata does)
   *
   * The unlimited catalog (esimcard) covers this niche better and is
   * already merged into the same response, so we drop FUP-throttled
   * eSIM Access rows to avoid duplicate-looking listings.
   */
  private dropFupThrottled(items: PackageItem[]): PackageItem[] {
    return items.filter((p) => {
      if (/FUP/i.test(p.name ?? '')) return false;
      if ((p.fupPolicy ?? '').trim() !== '') return false;
      return true;
    });
  }

  /**
   * Provider's `locationCode` filter is "coverage-inclusive": asking for TR
   * also returns every regional/global plan that *includes* TR. For per-
   * country browsing we want country-specific plans only — regional bundles
   * are surfaced separately via the !RG scope. Keep packages whose `location`
   * is *exactly* the requested 2-letter code.
   *
   * For `!RG` / `!GL` we pass through unchanged.
   */
  private narrowToCountry(items: PackageItem[], code: string | undefined): PackageItem[] {
    if (!code || code.startsWith('!') || code.length !== 2) return items;
    const want = code.toUpperCase();
    return items.filter((p) => (p.location ?? '').trim().toUpperCase() === want);
  }

  async getPackageBySlug(slug: string): Promise<Partial<PackageItem> | null> {
    // Hot path: scan existing cached buckets (typically a country-scoped list
    // browsed seconds before checkout already contains the slug). Avoids a
    // per-slug upstream call and per-slug cache key for slugs the user has
    // already seen.
    const keys = await this.redis.keys('cat:packages:*');
    for (const key of keys) {
      const raw = await this.redis.get(key);
      if (!raw) continue;
      const list = JSON.parse(raw) as Partial<PackageItem>[];
      const hit = list.find((p) => p.slug === slug || p.packageCode === slug);
      if (hit) return hit;
    }
    // Second provider: esimcard slugs are upstream UUIDs and won't be in any
    // eSIM Access cache. Try the esimcard catalog before falling back to a
    // cold upstream call (which would 502 on a UUID).
    const fromEsimcard = await this.esimcard.findBySlug(slug);
    if (fromEsimcard) return fromEsimcard;
    // Cold path: ask eSIM Access with the slug filter (small response).
    const fresh = await this.listPackages({ slug });
    return fresh.find((p) => p.slug === slug || p.packageCode === slug) ?? null;
  }

  /** Top-up plans available for a specific eSIM (by ICCID). */
  async listTopUpsForIccid(iccid: string): Promise<Partial<PackageItem>[]> {
    return this.listPackages({ type: 'TOPUP', iccid });
  }

  async invalidate(): Promise<void> {
    const keys = await this.redis.keys('cat:*');
    if (keys.length) await this.redis.del(keys);
    this.log.log(`Invalidated ${keys.length} catalog cache key(s)`);
  }

  private packagesKey(f: PackageListRequest): string {
    // Bump the version segment whenever the cached shape or filtering logic
    // changes — old entries are then orphaned and naturally expire via TTL,
    // sparing us a manual FLUSHDB on deploy.
    const parts = [
      'cat:packages:v6',
      f.locationCode ?? '_',
      f.type ?? 'BASE',
      f.dataType ?? '_',
      f.packageCode ?? '_',
      f.slug ?? '_',
      f.iccid ?? '_',
    ];
    return parts.join(':');
  }
}
