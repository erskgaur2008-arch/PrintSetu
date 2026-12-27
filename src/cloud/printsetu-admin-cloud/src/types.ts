export interface FeatureOption {
  code: string;
  label: string;
}

export const ALL_FEATURES: FeatureOption[] = [
  { code: 'customer_qr', label: 'Customer QR Page' },
  { code: 'passport_ai', label: 'Passport AI BG Remover' },
  { code: 'id_card', label: 'ID Card A4 Auto-Crop' },
  { code: 'pdf_editor', label: 'PDF Editor' },
  { code: 'scan_mode', label: 'Scan Mode (Multi-Page PDF)' },
  { code: 'enhance', label: 'Photo & Doc Enhance' },
  { code: 'resume_maker', label: 'Resume Maker' },
  { code: 'remote_relay', label: '4G/5G Remote Relay' },
];

export interface SubscriptionPlan {
  code: string;
  name: string;
  priceMonthlyInr: number;
  durationDays: number;
  graceDays: number;
  maxCounters: number;
  maxPrinters: number;
  features: string[];
  description: string;
}

export interface ManagedShop {
  id: string;
  slug: string;
  name: string;
  ownerName: string;
  phone: string;
  email: string;
  city: string;
  planCode: string;
  startedAtIso: string;
  expiresAtIso: string;
  graceDays: number;
  maxCounters: number;
  maxPrinters: number;
  suspended: boolean;
  notes: string;
  lastLicenseId?: string;
  lastIssuedAtIso?: string;
  lastLicenseToken?: string;
  loginId?: string;
  loginEnabled?: boolean;
  relayEnabled?: boolean;
  relayUpdatedAtIso?: string;
}

export type ShopEffectiveStatus = 'active' | 'expiring_soon' | 'grace_period' | 'expired' | 'suspended';

export interface AuditEntry {
  id: string;
  timestampIso: string;
  action: string;
  target: string;
  details: string;
}

export interface AdminProfile {
  name: string;
  email: string;
  createdAtIso: string;
  passcodeSaltB64?: string;
  passcodeHashB64?: string;
}

export interface AdminKeyBundle {
  keyId: string;
  publicKeySpkiBase64: string;
  privateKeyJwk: JsonWebKey;
  createdAtIso: string;
}

export interface SubscriptionLicensePayload {
  version: number;
  licenseId: string;
  shopId: string;
  shopSlug: string;
  shopName: string;
  planCode: string;
  planName: string;
  maxCounters: number;
  maxPrinters: number;
  features: string[];
  issuedAtMs: number;
  expiresAtMs: number;
  graceDays: number;
  issuerKeyId: string;
}

export interface SuperAdminState {
  version: 1;
  profile: AdminProfile | null;
  plans: SubscriptionPlan[];
  shops: ManagedShop[];
  auditLog: AuditEntry[];
}

export interface PairedMobileDevice {
  deviceId: string;
  deviceName: string;
  createdAtIso: string;
  lastSeenAtIso: string;
}

export interface MobilePairingCodeResponse {
  code: string;
  expiresAtIso: string;
  ttlSeconds: number;
}

export interface ShopRelayStatusResponse {
  shopId: string;
  configured: boolean;
  enabled: boolean;
  hasPcKey: boolean;
  relayUrl: string;
  customerQrUrl: string;
  updatedAtIso: string | null;
  updatedBy: string | null;
}

export interface EnableShopRelayResponse {
  ok: boolean;
  shopId: string;
  enabled: boolean;
  hasPcKey: boolean;
  relayUrl: string;
  customerQrUrl: string;
  shopToken: string;
  updatedAtIso: string;
}

export interface DisableShopRelayResponse {
  ok: boolean;
  shopId: string;
  enabled: boolean;
  purgedEnvelopes: number;
  updatedAtIso: string;
}
