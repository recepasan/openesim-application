import { HttpException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosInstance } from 'axios';
import axiosRetry from 'axios-retry';
import { TokenBucket } from './rate-limiter';
import {
  BalanceObj,
  EsimAccessEnvelope,
  EsimActionRequest,
  LocationItem,
  OrderRequest,
  OrderResponseObj,
  PackageItem,
  PackageListObj,
  PackageListRequest,
  ProviderLocation,
  QueryRequest,
  QueryResponseObj,
  SendSmsRequest,
  TopUpRequest,
  TopUpResponse,
  UsageItem,
  UsageQueryRequest,
  WebhookSaveRequest,
} from './esimaccess.types';

/**
 * Single HTTP client for the eSIM Access provider API.
 * - Adds RT-AccessCode header from env
 * - Enforces 8 req/sec rate limit (token bucket)
 * - Retries idempotent failures with exponential backoff
 * - Normalizes the envelope: throws on success=false
 */
@Injectable()
export class EsimAccessService {
  private readonly log = new Logger(EsimAccessService.name);
  private readonly http: AxiosInstance;
  private readonly bucket = new TokenBucket(8, 8);

  constructor(private readonly config: ConfigService) {
    const baseURL = this.config.get<string>('ESIMACCESS_BASE_URL') ?? 'https://api.esimaccess.com';
    const accessCode = this.config.get<string>('ESIMACCESS_ACCESS_CODE');
    if (!accessCode) {
      this.log.warn('ESIMACCESS_ACCESS_CODE is not set — provider calls will fail.');
    }

    this.http = axios.create({
      baseURL,
      timeout: 20_000,
      headers: {
        'Content-Type': 'application/json',
        'RT-AccessCode': accessCode ?? '',
      },
    });

    axiosRetry(this.http, {
      retries: 3,
      retryDelay: axiosRetry.exponentialDelay,
      retryCondition: (err) => {
        if (axiosRetry.isNetworkOrIdempotentRequestError(err)) return true;
        const status = err.response?.status;
        return status === 429 || (status !== undefined && status >= 500);
      },
    });
  }

  private async post<TResp, TReq = unknown>(path: string, body?: TReq): Promise<TResp> {
    await this.bucket.acquire();
    const { data } = await this.http.post<EsimAccessEnvelope<TResp>>(path, body ?? {});
    if (!data || data.success !== true) {
      const code = data?.errorCode ?? 'unknown';
      const msg = data?.errorMessage ?? data?.errorMsg ?? 'eSIM Access call failed';
      this.log.error(`eSIM Access ${path} failed: ${code} — ${msg}`);
      throw new HttpException({ provider: 'esimaccess', code, message: msg }, 502);
    }
    return data.obj as TResp;
  }

  // ===== Balance =====
  getBalance(): Promise<BalanceObj> {
    return this.post<BalanceObj>('/api/v1/open/balance/query');
  }

  // ===== Packages =====
  async listPackages(req: PackageListRequest = {}): Promise<PackageItem[]> {
    const obj = await this.post<PackageListObj, PackageListRequest>(
      '/api/v1/open/package/list',
      req,
    );
    return obj?.packageList ?? [];
  }

  // ===== Regions =====
  async listRegions(): Promise<LocationItem[]> {
    const obj = await this.post<{ locationList: ProviderLocation[] }>(
      '/api/v1/open/location/list',
    );
    const list = obj?.locationList ?? [];
    return list.map((p) => ({
      locationCode: p.code,
      locationName: p.name,
      type: p.type === 1 ? 'COUNTRY' : 'REGION',
    }));
  }

  // ===== Order =====
  placeOrder(req: OrderRequest): Promise<OrderResponseObj> {
    return this.post<OrderResponseObj, OrderRequest>('/api/v1/open/esim/order', req);
  }

  // ===== Query allocated eSIMs =====
  queryEsim(req: QueryRequest): Promise<QueryResponseObj> {
    return this.post<QueryResponseObj, QueryRequest>('/api/v1/open/esim/query', req);
  }

  // ===== Usage =====
  async queryUsage(esimTranNoList: string[]): Promise<UsageItem[]> {
    const obj = await this.post<{ esimUsageList: UsageItem[] }, UsageQueryRequest>(
      '/api/v1/open/esim/usage/query',
      { esimTranNoList },
    );
    return obj?.esimUsageList ?? [];
  }

  // ===== Top-up =====
  topUp(req: TopUpRequest): Promise<TopUpResponse> {
    return this.post<TopUpResponse, TopUpRequest>('/api/v1/open/esim/topup', req);
  }

  // ===== Lifecycle =====
  cancel(req: EsimActionRequest): Promise<unknown> {
    return this.post('/api/v1/open/esim/cancel', req);
  }
  suspend(req: EsimActionRequest): Promise<unknown> {
    return this.post('/api/v1/open/esim/suspend', req);
  }
  unsuspend(req: EsimActionRequest): Promise<unknown> {
    return this.post('/api/v1/open/esim/unsuspend', req);
  }
  revoke(req: EsimActionRequest): Promise<unknown> {
    return this.post('/api/v1/open/esim/revoke', req);
  }

  // ===== Webhook config =====
  setWebhook(webhook: string): Promise<unknown> {
    return this.post<unknown, WebhookSaveRequest>('/api/v1/open/webhook/save', { webhook });
  }

  // ===== SMS =====
  sendSms(req: SendSmsRequest): Promise<unknown> {
    return this.post('/api/v1/open/esim/sendSms', req);
  }
}
