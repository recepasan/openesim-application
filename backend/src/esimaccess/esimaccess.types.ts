// Shared types for the eSIM Access provider API.
// All endpoints respond with this envelope:
export interface EsimAccessEnvelope<T> {
  success: boolean;
  errorCode: string | null;
  errorMsg?: string | null;
  errorMessage?: string | null;
  obj: T | null;
}

// ===== /balance/query =====
export interface BalanceObj {
  balance: number; // value * 10000 = USD
  currencyCode: string;
  lastUpdate?: string;
}

// ===== /package/list =====
export type PackageType = 'BASE' | 'TOPUP';

export interface PackageListRequest {
  locationCode?: string; // Alpha-2 ISO, or "!RG" / "!GL"
  type?: PackageType;
  packageCode?: string;
  slug?: string;
  iccid?: string;
  dataType?: '1' | '2'; // 1=Fixed, 2=Day Pass
}

export interface PackageItem {
  packageCode: string;
  slug: string;
  name: string;
  price: number; // * 10000 = USD
  currencyCode: string;
  volume: number; // bytes
  smsStatus: number;
  dataType: number;
  unusedValidTime: number;
  duration: number;
  durationUnit: string;
  location: string; // comma-separated Alpha-2 ISO
  description: string;
  activeType: number;
  favorite: boolean;
  retailPrice: number;
  speed?: string | null;
  locationNetworkList?: Array<{ locationName: string; locationLogo: string }>;
  operatorList?: Array<{ operatorName: string; networkType: string }>;
  ipExport?: string;
  supportTopUpType?: number;
  fupPolicy?: string | null;
  /** Catalog source used for fulfillment routing. */
  provider?: 'esimaccess' | 'esimcard';
}

export interface PackageListObj {
  packageList: PackageItem[];
}

// ===== /esim/order =====
export interface OrderRequest {
  transactionId: string;
  amount?: number; // total in * 10000 USD
  packageInfoList: Array<{
    packageCode: string;
    count: number;
    price?: number;
    periodNum?: number;
  }>;
}

export interface OrderResponseObj {
  orderNo: string;
  transactionId?: string;
}

// ===== /esim/query =====
export interface QueryRequest {
  orderNo?: string;
  esimTranNo?: string;
  iccid?: string;
  pager?: { pageNum: number; pageSize: number };
}

export interface EsimProfile {
  esimTranNo: string;
  orderNo: string;
  transactionId: string;
  imsi?: string;
  iccid: string;
  smsStatus: number;
  msisdn?: string;
  ac: string; // activation code: "LPA:1$smdp$matchingId"
  qrCodeUrl: string;
  shortUrl?: string;
  smdpStatus: string;
  eid?: string;
  activeType: number;
  dataType: number;
  activateTime: string | null;
  expiredTime: string | null;
  totalVolume: number;
  totalDuration: number;
  durationUnit: string;
  orderUsage: number;
  esimStatus: string;
  pin?: string;
  puk?: string;
  apn?: string;
  packageList: Array<{
    packageName: string;
    packageCode: string;
    slug: string;
    duration: number;
    volume: number;
    locationCode: string;
    createTime: string;
  }>;
}

export interface QueryResponseObj {
  esimList: EsimProfile[];
  pager?: { pageSize: number; pageNum: number; total: number };
}

// ===== /esim/topup =====
export interface TopUpRequest {
  transactionId: string;
  amount?: number;
  iccid?: string;
  esimTranNo?: string;
  packageCode: string;
  price?: number;
  periodNum?: number;
}

export interface TopUpResponse {
  transactionId: string;
  iccid: string;
  orderNo?: string;
  expiredTime?: string | null;
  totalVolume: number;
  totalDuration?: number;
  orderUsage: number;
}

// ===== /esim/usage/query =====
export interface UsageQueryRequest {
  esimTranNoList: string[];
}

export interface UsageItem {
  esimTranNo: string;
  totalData: number;
  dataUsage: number;
  lastUpdateTime?: string;
}

// ===== /location/list =====
// Provider returns { code, name, type, subLocationList } — we expose a
// normalized shape upstream so the mobile API doesn't track the vendor.
export interface ProviderLocation {
  code: string;
  name: string;
  type: number; // 1 = country (others reserved by provider)
  subLocationList?: ProviderLocation[] | null;
}

export interface LocationItem {
  locationCode: string;
  locationName: string;
  locationLogo?: string;
  type: string; // "COUNTRY" | "REGION"
}

// ===== /esim/cancel|suspend|unsuspend|revoke =====
export interface EsimActionRequest {
  esimTranNoList?: string[];
  iccidList?: string[];
}

// ===== /webhook/save =====
// Note: the field name is `webhook`, not `url`. The provider rejects
// payloads with any other key as "000105 webhook:must not be blank".
export interface WebhookSaveRequest {
  webhook: string;
}

// ===== /esim/sendSms =====
export interface SendSmsRequest {
  iccid: string;
  content: string;
}
