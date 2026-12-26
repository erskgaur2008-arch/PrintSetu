/**
 * Native WebCrypto ECDSA P-256 (SHA-256) license signer & verifier producing
 * "PSETU1.<payloadB64Url>.<sigB64Url>" tokens interoperable with .NET 10
 * PrintSetu.Core.SubscriptionLicenseService (IEEE P1363 raw 64-byte signature).
 *
 * Also provides PBKDF2-SHA256 local unlock passcode hashing (never stores plaintext).
 */

import type { AdminKeyBundle, SubscriptionLicensePayload } from './types';

export const TOKEN_PREFIX = 'PSETU1';

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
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

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  let padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const rem = padded.length % 4;
  if (rem === 2) padded += '==';
  else if (rem === 3) padded += '=';
  return base64ToBytes(padded);
}

function toHexLower(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function computeKeyIdFromSpki(spkiBytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', spkiBytes);
  return toHexLower(new Uint8Array(hash)).slice(0, 16);
}

export async function generateAdminKeyBundle(): Promise<AdminKeyBundle> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );

  const spkiBuffer = await crypto.subtle.exportKey('spki', pair.publicKey);
  const spkiBytes = new Uint8Array(spkiBuffer);
  const publicKeySpkiBase64 = bytesToBase64(spkiBytes);
  const keyId = await computeKeyIdFromSpki(spkiBytes);
  const privateKeyJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);

  return {
    keyId,
    publicKeySpkiBase64,
    privateKeyJwk,
    createdAtIso: new Date().toISOString(),
  };
}

export async function signLicenseToken(
  payload: Omit<SubscriptionLicensePayload, 'issuerKeyId'>,
  keyBundle: AdminKeyBundle,
): Promise<{ token: string; fullPayload: SubscriptionLicensePayload }> {
  const privateKey = await crypto.subtle.importKey(
    'jwk',
    keyBundle.privateKeyJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );

  const fullPayload: SubscriptionLicensePayload = {
    version: 1,
    licenseId: payload.licenseId,
    shopId: payload.shopId,
    shopSlug: payload.shopSlug,
    shopName: payload.shopName,
    planCode: payload.planCode,
    planName: payload.planName,
    maxCounters: payload.maxCounters,
    maxPrinters: payload.maxPrinters,
    features: payload.features,
    issuedAtMs: payload.issuedAtMs,
    expiresAtMs: payload.expiresAtMs,
    graceDays: payload.graceDays,
    issuerKeyId: keyBundle.keyId,
  };

  const json = JSON.stringify(fullPayload);
  const payloadBytes = new TextEncoder().encode(json);

  // WebCrypto ECDSA returns IEEE P1363 raw (r || s) 64-byte signature, matching .NET 10.
  const sigBuffer = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    payloadBytes,
  );
  const sigBytes = new Uint8Array(sigBuffer);

  return {
    token: `${TOKEN_PREFIX}.${bytesToBase64Url(payloadBytes)}.${bytesToBase64Url(sigBytes)}`,
    fullPayload,
  };
}

export interface BrowserVerifyResult {
  valid: boolean;
  status: 'valid' | 'grace_period' | 'expired' | 'invalid_format' | 'invalid_signature' | 'untrusted_issuer';
  payload: SubscriptionLicensePayload | null;
  daysRemaining: number;
  message: string;
}

export async function verifyLicenseToken(
  token: string,
  trustedPublicKeySpkiBase64: string,
  nowMs = Date.now(),
): Promise<BrowserVerifyResult> {
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) {
    return {
      valid: false,
      status: 'invalid_format',
      payload: null,
      daysRemaining: 0,
      message: 'Token must start with PSETU1. and contain 3 dot-separated parts.',
    };
  }

  let payloadBytes: Uint8Array<ArrayBuffer>;
  let sigBytes: Uint8Array<ArrayBuffer>;
  let spkiBytes: Uint8Array<ArrayBuffer>;
  try {
    payloadBytes = base64UrlToBytes(parts[1]);
    sigBytes = base64UrlToBytes(parts[2]);
    spkiBytes = base64ToBytes(trustedPublicKeySpkiBase64.trim());
  } catch {
    return {
      valid: false,
      status: 'invalid_format',
      payload: null,
      daysRemaining: 0,
      message: 'Token or public key contains invalid base64 encoding.',
    };
  }

  let payload: SubscriptionLicensePayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as SubscriptionLicensePayload;
  } catch {
    return {
      valid: false,
      status: 'invalid_format',
      payload: null,
      daysRemaining: 0,
      message: 'License payload JSON could not be parsed.',
    };
  }

  if (!payload || payload.version !== 1 || !payload.shopId || !payload.expiresAtMs) {
    return {
      valid: false,
      status: 'invalid_format',
      payload: null,
      daysRemaining: 0,
      message: 'License payload is missing required fields.',
    };
  }

  const expectedKeyId = await computeKeyIdFromSpki(spkiBytes);
  if ((payload.issuerKeyId || '').toLowerCase() !== expectedKeyId.toLowerCase()) {
    return {
      valid: false,
      status: 'untrusted_issuer',
      payload: null,
      daysRemaining: 0,
      message: 'Signed by a different / untrusted Super Admin key.',
    };
  }

  let verified = false;
  try {
    const publicKey = await crypto.subtle.importKey(
      'spki',
      spkiBytes,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    verified = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      sigBytes,
      payloadBytes,
    );
  } catch {
    verified = false;
  }

  if (!verified) {
    return {
      valid: false,
      status: 'invalid_signature',
      payload: null,
      daysRemaining: 0,
      message: 'Signature mismatch — license token may have been modified.',
    };
  }

  const DAY_MS = 86_400_000;
  const daysRemaining = Math.ceil((payload.expiresAtMs - nowMs) / DAY_MS);
  if (nowMs <= payload.expiresAtMs) {
    return {
      valid: true,
      status: 'valid',
      payload,
      daysRemaining: Math.max(0, daysRemaining),
      message: `Valid license for ${payload.shopName} (${payload.planName}, ${Math.max(0, daysRemaining)} day(s) left).`,
    };
  }

  const graceEnd = payload.expiresAtMs + Math.max(0, payload.graceDays) * DAY_MS;
  if (nowMs <= graceEnd) {
    const graceLeft = Math.ceil((graceEnd - nowMs) / DAY_MS);
    return {
      valid: true,
      status: 'grace_period',
      payload,
      daysRemaining: 0,
      message: `Expired — offline grace period active (${graceLeft} day(s) remaining).`,
    };
  }

  return {
    valid: false,
    status: 'expired',
    payload,
    daysRemaining: 0,
    message: `License expired for ${payload.shopName}.`,
  };
}

export async function hashLocalPasscode(passcode: string, saltB64?: string): Promise<{ saltB64: string; hashB64: string }> {
  const salt = saltB64
    ? base64ToBytes(saltB64)
    : crypto.getRandomValues(new Uint8Array(16));

  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passcode),
    { name: 'PBKDF2' },
    false,
    ['deriveBits'],
  );

  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: 100_000, hash: 'SHA-256' },
    keyMaterial,
    256,
  );

  return {
    saltB64: bytesToBase64(salt),
    hashB64: bytesToBase64(new Uint8Array(bits)),
  };
}
