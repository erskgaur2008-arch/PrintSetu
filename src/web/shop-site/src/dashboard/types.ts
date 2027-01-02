export const CLOUD_API_BASE = 'https://printsetu-admin-cloud-556215778605.asia-east1.run.app';
export const WINDOWS_MSI_DOWNLOAD_URL =
  'https://github.com/erskgaur2008-arch/PrintSetu/releases/download/v0.2.5/PrintSetu-Setup-unsigned.msi';
export const SESSION_KEY = 'printsetu_staff_session_v1';

export type StaffToolId = 'pdf' | 'scan' | 'enhance' | 'resume' | 'passport' | 'idcard' | 'batch' | 'compress' | 'signature' | 'converter';

export type CustomerServiceKey =
  | 'document'
  | 'passport'
  | 'id_card'
  | 'batch_photo'
  | 'compressor'
  | 'signature'
  | 'converter';

export type CustomerServicesMap = Record<CustomerServiceKey, boolean>;

export interface CustomerServiceItem {
  key: CustomerServiceKey;
  label: string;
  description: string;
}

export const CUSTOMER_SERVICE_ITEMS: CustomerServiceItem[] = [
  { key: 'document', label: 'Document Print', description: 'PDF, JPG & PNG upload, scan crop & quote' },
  { key: 'passport', label: 'Passport Photo', description: 'Multi-photo sheets, sizes & background remover' },
  { key: 'id_card', label: 'ID Card A4', description: 'Aadhaar, PAN, Voter ID front + back layout' },
  { key: 'batch_photo', label: 'Name & Date Photo', description: 'Add name and click date on multiple photos' },
  { key: 'compressor', label: 'KB Compressor', description: 'Compress images & PDFs to target KB size' },
  { key: 'signature', label: 'Signature Tool', description: 'Crop, clean and compress exam signatures' },
  { key: 'converter', label: 'Image Converter', description: 'Convert JPG, PNG, WebP, BMP, TIFF, ICO, SVG & PDF' },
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

export function countEnabledCustomerServices(services: CustomerServicesMap): number {
  return CUSTOMER_SERVICE_ITEMS.filter((item) => services[item.key]).length;
}

export function areCustomerServicesEqual(a: CustomerServicesMap, b: CustomerServicesMap): boolean {
  return CUSTOMER_SERVICE_ITEMS.every((item) => a[item.key] === b[item.key]);
}

const CUSTOMER_SERVICES_LOCAL_PREFIX = 'printsetu_customer_services_v1:';

export function loadLocalCustomerServices(slug: string): CustomerServicesMap | null {
  try {
    const raw = window.localStorage.getItem(`${CUSTOMER_SERVICES_LOCAL_PREFIX}${slug.trim().toLowerCase() || 'demo'}`);
    if (!raw) return null;
    return normalizeCustomerServices(JSON.parse(raw) as Partial<Record<string, unknown>>);
  } catch {
    return null;
  }
}

export function saveLocalCustomerServices(slug: string, services: CustomerServicesMap): void {
  try {
    window.localStorage.setItem(
      `${CUSTOMER_SERVICES_LOCAL_PREFIX}${slug.trim().toLowerCase() || 'demo'}`,
      JSON.stringify(normalizeCustomerServices(services)),
    );
  } catch {
    // Ignore storage unavailability in restricted browser modes.
  }
}

export interface StaffSession {
  mode: 'cloud' | 'live' | 'demo';
  role: string;
  deviceName: string;
  token?: string;
  shopId?: string;
  shopSlug?: string;
  shopName?: string;
  planCode?: string;
  planName?: string;
  expiresAtIso?: string;
  daysRemaining?: number;
  graceDays?: number;
  maxCounters?: number;
  maxPrinters?: number;
  features?: string[];
  customerServices?: CustomerServicesMap;
  loginId?: string;
}

export interface SyncedPrinter {
  name: string;
  status: string;
  isDefault: boolean;
  isColourCapable?: boolean;
  supportsDuplex?: boolean;
  queueLength?: number;
}

export interface SyncedJob {
  jobId?: string;
  jobNumber: string;
  status: string;
  sourceChannel: string;
  quotedAmountPaise: number;
  paymentStatus: string;
  createdAtIso: string;
}

export interface PcSyncSnapshot {
  shopId: string;
  machineName: string;
  serviceVersion: string;
  databaseStatus: string;
  vaultStatus: string;
  pendingJobsCount: number;
  printingJobsCount: number;
  completedTodayCount: number;
  failedJobsCount: number;
  revenueTodayPaise: number;
  printers: SyncedPrinter[];
  recentJobs: SyncedJob[];
  syncedAtIso: string;
  syncedAtMs: number;
}

export interface CloudDashboardResponse {
  shop: {
    id: string;
    slug: string;
    name: string;
    city: string;
    planCode: string;
    planName: string;
    status: string;
    expiresAtIso: string;
    daysRemaining: number;
    graceDays: number;
    maxCounters: number;
    maxPrinters: number;
    features: string[];
    customerServices?: CustomerServicesMap;
    loginId: string;
  };
  sessionExpiresAtIso: string;
  pcLinked: boolean;
  pcOnline: boolean;
  lastSeenSecondsAgo: number | null;
  sync: PcSyncSnapshot | null;
}

export function loadSavedSession(): StaffSession | null {
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as StaffSession;
  } catch {
    return null;
  }
}

export function saveSession(next: StaffSession | null): void {
  try {
    if (!next) {
      window.sessionStorage.removeItem(SESSION_KEY);
    } else {
      window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore storage unavailability.
  }
}

export function formatInrFromPaise(paise: number): string {
  const rupees = Math.max(0, paise) / 100;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: rupees % 1 === 0 ? 0 : 2,
  }).format(rupees);
}

export function formatRelativeSeconds(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return 'Never';
  if (seconds < 10) return 'Just now';
  if (seconds < 60) return `${seconds}s ago`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function formatJobStatus(status: string): string {
  return status
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function jobStatusTone(status: string): 'ok' | 'warn' | 'err' | 'muted' {
  if (status === 'completed') return 'ok';
  if (status === 'failed' || status === 'cancelled' || status === 'spooler_uncertain' || status === 'expired') {
    return 'err';
  }
  if (
    status === 'processing' ||
    status === 'spooler_submitted' ||
    status === 'queued' ||
    status === 'awaiting_operator_confirmation'
  ) {
    return 'warn';
  }
  return 'muted';
}
