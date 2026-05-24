// Shared types for the eSIMCard Reseller API (esimcard.com).
//
// Different vendor from eSIM Access — different field names, no shared
// encoding. Prices are in plain USD strings/numbers (no *10000 trick).

export interface EsimcardCoverage {
  id: number;
  country_name: string;
  code: string; // lowercase ISO Alpha-2 ("tr")
  iso: string;  // ISO Alpha-3 ("tur")
  country_image_url?: string;
  network_name?: string;
  network_code?: string;
  supported_networks_coverages?: string[];
}

export interface EsimcardPackage {
  id: string;
  name: string;
  price: number | string;          // USD, may arrive as string from the API
  data_quantity: number;           // -1 = unlimited
  data_unit: string;               // "GB" usually
  voice_quantity: number;
  voice_unit?: string;
  sms_quantity: number;
  package_validity: number;
  package_validity_unit: string;   // "Day"
  package_type: 'DATA-ONLY' | 'DATA-VOICE-SMS';
  scope?: string;                  // "local" | "regional" | "global"
  banner?: string | null;
  unlimited?: boolean;
  tether?: boolean;
  throttle?: boolean;
  unthrottle_data?: string;        // e.g. "1GB"
  throttle_speed?: string;         // e.g. "512kbps"
  connectivity?: string;           // e.g. "2G,3G,4G,5G"
  coverage?: EsimcardCoverage[];
  can_renew?: boolean;
  activation_type?: string;
  network?: string;
}

export interface EsimcardPackagesResponse {
  status: boolean;
  meta?: { total: number; perPage: number; currentPage: number; lastPage: number };
  data?: EsimcardPackage[];
}
