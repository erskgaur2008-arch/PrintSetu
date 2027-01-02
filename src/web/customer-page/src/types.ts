export interface ApiErrorPayload {
  code: string;
  message: string;
  details?: Record<string, string>;
}

export interface PublicCounter {
  id: string;
  code: string;
  name: string;
}

export interface PublicService {
  id: string;
  code: string;
  name: string;
  description: string;
}

export interface PublicPriceRule {
  id: string;
  serviceCode: string;
  counterId: string | null;
  paperSize: string;
  isColour: boolean;
  isDuplex: boolean;
  unitPricePaise: number;
  minChargePaise: number;
  currencyCode: string;
  ruleVersion: number;
}

export interface PublicTaxRule {
  id: string;
  name: string;
  rateBasisPoints: number;
  isInclusive: boolean;
}

export interface PublicShop {
  id: string;
  slug: string;
  name: string;
  address: string;
  phone: string;
  whatsApp: string;
  openingHoursJson: string;
  supportInfo: string;
  currencyCode: string;
  counters: PublicCounter[];
  services: PublicService[];
  priceRules: PublicPriceRule[];
  taxRules: PublicTaxRule[];
}

export interface UploadedDocument {
  documentId: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  pageCount: number;
  uploadToken: string;
  uploadTokenExpiresAtMs: number;
  previewUrl?: string;
}

export interface JobReceipt {
  jobId: string;
  jobNumber: string;
  isDuplicate: boolean;
  status: string;
  quoteVersion: number;
  quotedAmountPaise: number;
  currencyCode: string;
  pricingBreakdownJson: string;
  statusToken: string | null;
  statusTokenExpiresAtMs: number | null;
}

export interface QuoteBreakdownSnapshot {
  currencyCode: string;
  subtotalPaise: number;
  discountPaise: number;
  taxPaise: number;
  taxRateBasisPoints: number;
  taxInclusive: boolean;
  totalPaise: number;
  maxRuleVersion: number;
}

export interface JobItemSummary {
  documentName: string;
  contentType: string;
  copies: number;
  pageRange: string;
  colorMode: string;
  paperSize: string;
  orientation: string;
  duplexMode: string;
  scalingMode: string;
  pageCount: number;
  lineAmountPaise: number;
}

export interface JobTimelineEntry {
  fromStatus: string;
  toStatus: string;
  reason: string;
  occurredAtMs: number;
}

export interface JobStatus {
  jobId: string;
  jobNumber: string;
  status: string;
  quotedAmountPaise: number;
  currencyCode: string;
  quoteVersion: number;
  paymentStatus: string;
  createdAtMs: number;
  updatedAtMs: number;
  completedAtMs: number | null;
  items: JobItemSummary[];
  timeline: JobTimelineEntry[];
}

export interface PrintConfig {
  serviceCode: string;
  paperSize: string;
  colorMode: 'bw' | 'colour';
  orientation: 'portrait' | 'landscape';
  duplexMode: 'simplex' | 'duplex_long' | 'duplex_short';
  scalingMode: 'fit' | 'actual' | 'shrink';
  copies: number;
  pageRange: string;
}

export type CustomerServiceKey =
  | 'document'
  | 'passport'
  | 'id_card'
  | 'batch_photo'
  | 'compressor'
  | 'signature'
  | 'converter';

export type CustomerServicesMap = Record<CustomerServiceKey, boolean>;

export const CUSTOMER_SERVICE_ORDER: CustomerServiceKey[] = [
  'document',
  'passport',
  'id_card',
  'batch_photo',
  'compressor',
  'signature',
  'converter',
];

export const DEFAULT_CUSTOMER_SERVICES: CustomerServicesMap = {
  document: true,
  passport: true,
  id_card: true,
  batch_photo: true,
  compressor: true,
  signature: true,
  converter: true,
};

export function normalizeCustomerServices(raw?: Partial<Record<string, unknown>> | null): CustomerServicesMap {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    document: typeof source.document === 'boolean' ? source.document : true,
    passport: typeof source.passport === 'boolean' ? source.passport : true,
    id_card: typeof source.id_card === 'boolean' ? source.id_card : true,
    batch_photo: typeof source.batch_photo === 'boolean' ? source.batch_photo : true,
    compressor: typeof source.compressor === 'boolean' ? source.compressor : true,
    signature: typeof source.signature === 'boolean' ? source.signature : true,
    converter: typeof source.converter === 'boolean' ? source.converter : true,
  };
}

export function getFirstEnabledService(services: CustomerServicesMap): CustomerServiceKey | null {
  return CUSTOMER_SERVICE_ORDER.find((key) => services[key]) ?? null;
}
