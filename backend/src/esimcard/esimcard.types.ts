// Shared types for the eSIMCard Reseller API.
// Prices are plain USD strings/numbers, unlike eSIM Access' USD * 10_000.

export interface EsimcardCoverage {
  id: number;
  country_name: string;
  code: string;
  iso: string;
  country_image_url?: string;
  network_name?: string;
  network_code?: string;
  supported_networks_coverages?: string[];
}

export interface EsimcardPackage {
  id: string;
  name: string;
  price: number | string;
  data_quantity: number;
  data_unit: string;
  voice_quantity: number;
  voice_unit?: string;
  sms_quantity: number;
  package_validity: number;
  package_validity_unit: string;
  package_type: 'DATA-ONLY' | 'DATA-VOICE-SMS';
  scope?: string;
  banner?: string | null;
  unlimited?: boolean;
  tether?: boolean;
  throttle?: boolean;
  unthrottle_data?: string;
  throttle_speed?: string;
  connectivity?: string;
  coverage?: EsimcardCoverage[];
  can_renew?: boolean;
  activation_type?: string;
  network?: string;
}

export interface EsimcardPackagesResponse {
  status: boolean;
  message?: string;
  meta?: {
    total: number;
    perPage: number;
    currentPage: number;
    lastPage: number;
  };
  data?: EsimcardPackage[];
}

export interface EsimcardPackageDetailResponse {
  status: boolean;
  message?: string;
  data?: EsimcardPackage & {
    countries?: Array<{
      id: number;
      name: string;
      image_url?: string;
    }>;
    romaing_countries?: Array<{
      id: number;
      name: string;
      image_url?: string;
    }>;
  };
}

export interface EsimcardSimSummary {
  id: string;
  iccid: string;
  status: string;
  created_at?: string;
  last_bundle?: string;
  total_bundles?: number;
  universal_link?: string;
}

export interface EsimcardPurchaseResponse {
  status: boolean;
  message?: string;
  data?: {
    sim_applied?: boolean;
    message?: string;
    sim?: EsimcardSimSummary;
  };
}

export interface EsimcardMyEsimsResponse {
  status: boolean;
  message?: string;
  meta?: {
    total: number;
    perPage: number;
    currentPage: number;
    lastPage: number;
  };
  data?: EsimcardSimSummary[];
}

export interface EsimcardSimDetailResponse {
  status: boolean;
  message?: string;
  data?: {
    sim?: EsimcardSimSummary;
    in_use_packages?: Array<{
      id: string;
      package: string;
      status: string;
    }>;
  };
}

export interface EsimcardUsageResponse {
  status: boolean;
  message?: string;
  data?: {
    initial_data_quantity: number | string;
    initial_data_unit: string;
    rem_data_quantity: number | string;
    rem_data_unit: string;
  };
}

export interface EsimcardBalanceResponse {
  status: boolean;
  message?: string;
  balance?: number | string;
}
