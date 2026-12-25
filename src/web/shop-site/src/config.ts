import type { ShopSiteConfig, SignedShopProfileEnvelope } from './types';

const FORBIDDEN_CONFIG_KEYS = [
  'password',
  'secret',
  'token',
  'apikey',
  'api_key',
  'privatekey',
  'private_key',
  'passphrase',
];

export function formatMoney(minorUnits: number, currencyCode = 'INR'): string {
  const value = minorUnits / 100;
  try {
    return new Intl.NumberFormat(currencyCode === 'INR' ? 'en-IN' : 'en-US', {
      style: 'currency',
      currency: currencyCode,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    return `${currencyCode} ${value.toFixed(2)}`;
  }
}

export function isSafeHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function buildWhatsAppHref(rawPhone: string): string | null {
  const digits = rawPhone.replace(/[^\d]/g, '');
  if (digits.length < 7 || digits.length > 15) return null;
  return `https://wa.me/${digits}`;
}

export function buildTelHref(rawPhone: string): string | null {
  const cleaned = rawPhone.replace(/[^\d+]/g, '');
  if (cleaned.replace(/\+/g, '').length < 6) return null;
  return `tel:${cleaned}`;
}

/**
 * Constructs a public QR URL containing ONLY non-secret shop/counter identifiers.
 */
export function buildCustomerQrUrl(
  baseUrl: string,
  shopSlug: string,
  counterCode?: string | null,
): string {
  const safeBase = isSafeHttpUrl(baseUrl) ? baseUrl.trim().replace(/\/+$/, '') : 'https://localhost';
  const params = new URLSearchParams();
  params.set('shop', shopSlug.trim() || 'demo');
  if (counterCode && counterCode.trim()) {
    params.set('counter', counterCode.trim());
  }
  return `${safeBase}/?${params.toString()}`;
}

export function validateImportedConfigJson(
  rawJson: string,
): { ok: true; config: Partial<ShopSiteConfig>; signedKeyId?: string } | { ok: false; error: string } {
  if (rawJson.length > 256 * 1024) {
    return { ok: false, error: 'Configuration file exceeds 256 KB limit.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: 'File is not valid JSON.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Configuration JSON must be an object.' };
  }

  const record = parsed as Record<string, unknown>;

  // Block accidental secret leakage in exported/imported public configs.
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_CONFIG_KEYS.some((bad) => key.toLowerCase().includes(bad))) {
      return { ok: false, error: `Refusing config containing forbidden secret field "${key}".` };
    }
  }

  // Handle signed envelope structure.
  if (record.format === 'printsetu-shop-profile-v1') {
    const env = record as unknown as SignedShopProfileEnvelope;
    if (
      env.algorithm !== 'ECDSA-P256-SHA256' ||
      typeof env.canonicalPayloadJson !== 'string' ||
      typeof env.signatureBase64 !== 'string' ||
      typeof env.publicKeySpkiBase64 !== 'string'
    ) {
      return { ok: false, error: 'Signed shop profile envelope is incomplete or uses an unsupported algorithm.' };
    }
    try {
      const inner = JSON.parse(env.canonicalPayloadJson) as Record<string, unknown>;
      return extractSafePartial(inner, env.keyId);
    } catch {
      return { ok: false, error: 'Signed envelope payload JSON is unreadable.' };
    }
  }

  return extractSafePartial(record);
}

function extractSafePartial(
  obj: Record<string, unknown>,
  signedKeyId?: string,
): { ok: true; config: Partial<ShopSiteConfig>; signedKeyId?: string } | { ok: false; error: string } {
  if (typeof obj.name !== 'string' || !obj.name.trim()) {
    return { ok: false, error: 'Shop name is required.' };
  }

  if (typeof obj.mapUrl === 'string' && obj.mapUrl.trim() && !isSafeHttpUrl(obj.mapUrl)) {
    return { ok: false, error: 'Map URL must start with https:// or http://.' };
  }

  let openingHours: Record<string, string> | undefined;
  if (typeof obj.openingHoursJson === 'string') {
    try {
      const parsedHours = JSON.parse(obj.openingHoursJson) as unknown;
      if (parsedHours && typeof parsedHours === 'object' && !Array.isArray(parsedHours)) {
        openingHours = parsedHours as Record<string, string>;
      }
    } catch {
      // Ignore malformed hours JSON and preserve existing.
    }
  } else if (obj.openingHours && typeof obj.openingHours === 'object' && !Array.isArray(obj.openingHours)) {
    openingHours = obj.openingHours as Record<string, string>;
  }

  const partial: Partial<ShopSiteConfig> = {
    slug: typeof obj.slug === 'string' && obj.slug.trim() ? obj.slug.trim() : undefined,
    name: obj.name.trim(),
    address: typeof obj.address === 'string' ? obj.address.trim() : '',
    phone: typeof obj.phone === 'string' ? obj.phone.trim() : '',
    whatsApp: typeof obj.whatsApp === 'string' ? obj.whatsApp.trim() : '',
    mapUrl: typeof obj.mapUrl === 'string' ? obj.mapUrl.trim() : '',
    supportInfo: typeof obj.supportInfo === 'string' ? obj.supportInfo.trim() : '',
    currencyCode: typeof obj.currencyCode === 'string' && obj.currencyCode.trim() ? obj.currencyCode.trim() : 'INR',
    openingHours,
    customerPageBaseUrl:
      typeof obj.customerPageBaseUrl === 'string' && isSafeHttpUrl(obj.customerPageBaseUrl)
        ? obj.customerPageBaseUrl.trim()
        : undefined,
    instructions: Array.isArray(obj.instructions)
      ? obj.instructions.filter((i): i is string => typeof i === 'string' && i.trim().length > 0)
      : undefined,
    gallery: Array.isArray(obj.gallery)
      ? obj.gallery.filter(
          (g): g is { url: string; caption: string } =>
            !!g &&
            typeof g === 'object' &&
            typeof (g as { url?: unknown }).url === 'string' &&
            isSafeHttpUrl((g as { url: string }).url) &&
            typeof (g as { caption?: unknown }).caption === 'string',
        )
      : undefined,
  };

  return { ok: true, config: partial, signedKeyId };
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Verifies an ECDSA P-256 SHA-256 signed shop profile envelope natively using Web Crypto.
 */
export async function verifySignedEnvelopeSignature(envelope: SignedShopProfileEnvelope): Promise<boolean> {
  if (
    typeof crypto === 'undefined' ||
    !crypto.subtle ||
    envelope.format !== 'printsetu-shop-profile-v1' ||
    envelope.algorithm !== 'ECDSA-P256-SHA256'
  ) {
    return false;
  }

  try {
    const spkiBytes = base64ToBytes(envelope.publicKeySpkiBase64);
    const sigBytes = base64ToBytes(envelope.signatureBase64);
    const payloadBytes = new TextEncoder().encode(envelope.canonicalPayloadJson);

    const key = await crypto.subtle.importKey(
      'spki',
      spkiBytes,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );

    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      sigBytes,
      payloadBytes,
    );
  } catch {
    return false;
  }
}
