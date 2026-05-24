import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosInstance } from 'axios';
import axiosRetry from 'axios-retry';
import type { Redis } from 'ioredis';
import { REDIS } from '../queue/queue.module';
import { EsimcardPackage, EsimcardPackagesResponse } from './esimcard.types';

/**
 * Client for the esimcard.com Reseller API.
 *
 * Two upstream endpoints, both cached in Redis:
 *
 *   1. /packages/country         → 214-row ISO ⇄ internal-id map (24h TTL)
 *   2. /packages/country/:id     → packages for one country (~30 rows, 6h TTL)
 *
 * Country-scoped lookups are ~1s; the global all-pages paginate (~60s for
 * 6500 packages) is reserved for the unfiltered `listUnlimited()` path.
 */
@Injectable()
export class EsimcardService {
  private readonly log = new Logger(EsimcardService.name);
  private readonly http: AxiosInstance;
  private readonly margin: number;
  private readonly flatCents: number;

  private static readonly PAGE_SIZE = 100;
  private static readonly PKG_TTL_SECONDS = 6 * 3600;
  private static readonly COUNTRIES_TTL_SECONDS = 24 * 3600;
  private static readonly CACHE_VERSION = 'v3';

  constructor(
    private readonly config: ConfigService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {
    const baseURL =
      this.config.get<string>('ESIMCARD_BASE_URL') ??
      'https://portal.esimcard.com/api/developer/reseller';
    const token = this.config.get<string>('ESIMCARD_API_TOKEN');
    if (!token) {
      this.log.warn(
        'ESIMCARD_API_TOKEN is not set — esimcard calls will fail.',
      );
    }

    this.http = axios.create({
      baseURL,
      timeout: 20_000,
      headers: {
        Accept: 'application/json',
        Authorization: token ? `Bearer ${token}` : '',
      },
    });

    axiosRetry(this.http, {
      retries: 2,
      retryDelay: axiosRetry.exponentialDelay,
      retryCondition: (err) => {
        if (axiosRetry.isNetworkOrIdempotentRequestError(err)) return true;
        const status = err.response?.status;
        return status === 429 || (status !== undefined && status >= 500);
      },
    });

    this.margin = Number(this.config.get('PRICE_MARGIN') ?? '1.5');
    this.flatCents = Math.round(
      Number(this.config.get('PRICE_FLAT_USD') ?? '0') * 100,
    );
  }

  /**
   * Unlimited packages, optionally narrowed to a country.
   *
   * Country path (fast, default):
   *   - resolve ISO Alpha-2 → upstream country id via cached lookup table
   *   - fetch that country's package list (1 request)
   *   - keep unlimited rows
   *
   * Global path (slow, fallback for `country == null`):
   *   - paginate the global `/packages` endpoint
   *
   * Fail-soft: any upstream error returns []. The caller composes this
   * with the primary catalog and must not 500 if the unlimited tier
   * fails.
   */
  async listUnlimited(country?: string): Promise<NormalizedPackage[]> {
    try {
      if (country) {
        return await this.listUnlimitedByCountry(country);
      }
      const all = await this.fetchAllUnlimitedPaginated();
      return all.map((p) => this.normalize(p));
    } catch (e) {
      this.log.error(
        `esimcard listUnlimited failed: ${(e as Error).message}`,
      );
      return [];
    }
  }

  /**
   * Lookup a single package by id (== slug, since we use the upstream uuid
   * verbatim). Scans whatever country-scoped caches happen to be warm — for
   * the typical "user just browsed TR, now opens detail" flow this is a hit
   * on the first key. Returns null when nothing matches, so callers can try
   * the eSIM Access path instead.
   */
  async findBySlug(slug: string): Promise<NormalizedPackage | null> {
    try {
      const keys = await this.redis.keys(
        `esimcard:country:${EsimcardService.CACHE_VERSION}:*`,
      );
      for (const key of keys) {
        const raw = await this.redis.get(key);
        if (!raw) continue;
        let list: EsimcardPackage[];
        try {
          list = JSON.parse(raw) as EsimcardPackage[];
        } catch {
          continue;
        }
        const hit = list.find((p) => p.id === slug);
        if (hit) return this.normalize(hit);
      }
      return null;
    } catch (e) {
      this.log.warn(
        `esimcard findBySlug(${slug}) failed: ${(e as Error).message}`,
      );
      return null;
    }
  }

  // ===== Country-scoped fast path =========================================

  private async listUnlimitedByCountry(
    country: string,
  ): Promise<NormalizedPackage[]> {
    const id = await this.countryIdFor(country);
    if (!id) return [];
    const pkgs = await this.cachedCountryPackages(id);
    return pkgs
      .filter((p) => p.unlimited === true || p.data_quantity === -1)
      .map((p) => this.normalize(p));
  }

  /**
   * Lookup map: lowercase ISO Alpha-2 → upstream country id.
   * The country list is small (~214 rows) and changes rarely.
   */
  private async countryIdFor(iso: string): Promise<number | null> {
    const key = `esimcard:countries:${EsimcardService.CACHE_VERSION}`;
    let map: Record<string, number> | null = null;
    const cached = await this.redis.get(key);
    if (cached) {
      try { map = JSON.parse(cached) as Record<string, number>; } catch { /* refetch */ }
    }
    if (!map) {
      const { data } = await this.http.get<{
        status: boolean;
        data: Array<{ id: number; code: string }>;
      }>('/packages/country');
      if (!data?.status) {
        throw new HttpException(
          { provider: 'esimcard', message: 'country list failed' },
          502,
        );
      }
      map = {};
      for (const c of data.data ?? []) {
        map[c.code.toLowerCase()] = c.id;
      }
      await this.redis.set(
        key,
        JSON.stringify(map),
        'EX',
        EsimcardService.COUNTRIES_TTL_SECONDS,
      );
    }
    return map[iso.toLowerCase()] ?? null;
  }

  private async cachedCountryPackages(id: number): Promise<EsimcardPackage[]> {
    const key = `esimcard:country:${EsimcardService.CACHE_VERSION}:${id}`;
    const cached = await this.redis.get(key);
    if (cached) {
      try { return JSON.parse(cached) as EsimcardPackage[]; } catch { /* refetch */ }
    }
    const { data } = await this.http.get<EsimcardPackagesResponse>(
      `/packages/country/${id}`,
      { params: { package_type: 'DATA-ONLY' } },
    );
    if (!data?.status) {
      throw new HttpException(
        { provider: 'esimcard', message: `country ${id} packages failed` },
        502,
      );
    }
    const pkgs = data.data ?? [];
    await this.redis.set(
      key,
      JSON.stringify(pkgs),
      'EX',
      EsimcardService.PKG_TTL_SECONDS,
    );
    return pkgs;
  }

  // ===== Global paginate fallback =========================================

  /** Used only when caller passes no country filter; ~60s on cold path. */
  private async fetchAllUnlimitedPaginated(): Promise<EsimcardPackage[]> {
    const collected: EsimcardPackage[] = [];
    let page = 1;
    let lastPage = 1;
    do {
      const { data } = await this.http.get<EsimcardPackagesResponse>(
        '/packages',
        {
          params: {
            page,
            per_page: EsimcardService.PAGE_SIZE,
            package_type: 'DATA-ONLY',
          },
        },
      );
      if (!data?.status) {
        throw new HttpException(
          { provider: 'esimcard', message: 'packages call failed' },
          502,
        );
      }
      for (const p of data.data ?? []) {
        if (p.unlimited === true || p.data_quantity === -1) {
          collected.push(p);
        }
      }
      lastPage = data.meta?.lastPage ?? page;
      page++;
    } while (page <= lastPage);
    return collected;
  }

  // ===== Normalization ====================================================

  /**
   * Normalize an upstream package into the wire shape the mobile already
   * understands (PackageItem-ish). Applies the same markup we use for the
   * eSIM Access catalog so the displayed prices have consistent margin.
   */
  private normalize(p: EsimcardPackage): NormalizedPackage {
    const wholesaleUsd = Number(p.price);
    const flatUsd = this.flatCents / 100;
    const customerUsd =
      Math.ceil((wholesaleUsd * this.margin + flatUsd) * 100) / 100;
    const priceEncoded = Math.round(customerUsd * 10000);

    const coverageCodes = (p.coverage ?? [])
      .map((c) => c.code.toUpperCase())
      .filter((c, i, arr) => arr.indexOf(c) === i);

    return {
      packageCode: p.id,
      slug: p.id,
      name: cleanName(p.name),
      price: priceEncoded,
      volume: -1,
      duration: p.package_validity,
      durationUnit: (p.package_validity_unit ?? 'Day').toUpperCase(),
      location: coverageCodes.join(','),
      description: p.name.trim(),
      dataType: 2,
      speed: p.connectivity ?? null,
      fupPolicy:
        p.unthrottle_data && p.throttle_speed
          ? `${p.unthrottle_data} → ${p.throttle_speed}`
          : null,
      supportTopUpType: p.can_renew ? 2 : 1,
      unlimited: true,
      tier: detectTier(p.name),
      provider: 'esimcard',
    };
  }
}

/**
 * esimcard offers two unlimited grades, distinguished only by name:
 *   - "Unlimited"      → standard FUP (e.g. 1GB → 512kbps)
 *   - "Unlimited Plus" → relaxed FUP (e.g. 2GB → 2mbps)
 *
 * We surface the tier as a discrete field so the mobile can label cards
 * without re-parsing the upstream name.
 */
function detectTier(name: string): 'plus' | null {
  return /unlimited\s+plus/i.test(name) ? 'plus' : null;
}

export interface NormalizedPackage {
  packageCode: string;
  slug: string;
  name: string;
  price: number;
  volume: number;
  duration: number;
  durationUnit: string;
  location: string;
  description: string;
  dataType: number;
  speed: string | null;
  fupPolicy: string | null;
  supportTopUpType: number;
  unlimited: boolean;
  /** Tier within the unlimited grade — `'plus'` for the relaxed-FUP variant,
   *  null for the standard one. */
  tier: 'plus' | null;
  provider: 'esimcard';
}

function cleanName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}
