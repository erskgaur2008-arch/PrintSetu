export const REMOTE_RELAY_FORMAT = 'printsetu-remote-e2ee-v1';
export const DEFAULT_RELAY_URL = 'https://printsetu-relay-556215778605.asia-east1.run.app';
const HKDF_INFO = new TextEncoder().encode('printsetu-remote-v1');

export interface RemoteRelayEnvelope {
  format: typeof REMOTE_RELAY_FORMAT;
  envelopeId: string;
  shopId: string;
  timestampMs: number;
  nonceBase64: string;
  ephemeralSenderPublicKeySpkiBase64: string;
  tagBase64: string;
  ciphertextBase64: string;
}

export interface RemotePrintPayload {
  fileName: string;
  contentType: string;
  fileBase64: string;
  copies: number;
  colorMode: 'bw' | 'color';
  duplex: 'simplex' | 'duplex';
  notes?: string;
}

export interface RelayPublicKeyResponse {
  shopId: string;
  format: string;
  publicKeySpkiBase64: string;
  maxCiphertextBytes?: number;
}

export interface RelaySubmitResponse {
  ok: boolean;
  duplicate: boolean;
  envelopeId: string;
  expiresAtIso?: string;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const buf = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function getRelayParamsFromSearch(search: string): { shopId: string; relayUrl: string } | null {
  const params = new URLSearchParams(search);
  const shopId = (params.get('relay') || '').trim();
  if (!shopId || !/^[a-zA-Z0-9_-]{3,80}$/.test(shopId)) return null;
  const rawUrl = (params.get('relayUrl') || DEFAULT_RELAY_URL).trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.protocol !== 'https:' &&
      !(parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'))
    ) {
      return null;
    }
    return { shopId, relayUrl: parsed.origin + parsed.pathname.replace(/\/+$/, '') };
  } catch {
    return null;
  }
}

export function generateEnvelopeId(): string {
  const raw = crypto.randomUUID().replace(/-/g, '');
  return `env-${raw.slice(0, 20)}`;
}

/**
 * Encrypts a UTF-8 plaintext payload using the exact ADR 0011 / RemoteEnvelopeCrypto.cs
 * wire format: ephemeral ECDH P-256 + HKDF-SHA256 (salt=nonce, info=printsetu-remote-v1)
 * + AES-256-GCM with AAD = "printsetu-remote-e2ee-v1|envelopeId|shopId|timestampMs|nonceBase64".
 */
export async function encryptRemoteEnvelope(
  shopId: string,
  recipientPublicKeySpkiBase64: string,
  plaintextBytes: Uint8Array,
  envelopeId: string = generateEnvelopeId(),
  timestampMs: number = Date.now(),
): Promise<RemoteRelayEnvelope> {
  const recipientSpki = base64ToBytes(recipientPublicKeySpkiBase64);
  const recipientPublicKey = await crypto.subtle.importKey(
    'spki',
    recipientSpki,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );

  const senderEphemeral = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  );

  const sharedSecret = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: recipientPublicKey },
    senderEphemeral.privateKey,
    256,
  );

  const nonceBuf = new ArrayBuffer(12);
  const nonce = new Uint8Array(nonceBuf);
  crypto.getRandomValues(nonce);
  const nonceBase64 = bytesToBase64(nonce);

  const hkdfKey = await crypto.subtle.importKey('raw', sharedSecret, 'HKDF', false, ['deriveKey']);
  const aesKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: nonce,
      info: HKDF_INFO,
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );

  const aad = new TextEncoder().encode(
    `${REMOTE_RELAY_FORMAT}|${envelopeId}|${shopId}|${timestampMs}|${nonceBase64}`,
  );
  const plaintextBuf = new Uint8Array(plaintextBytes.byteLength);
  plaintextBuf.set(plaintextBytes);

  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: aad, tagLength: 128 },
      aesKey,
      plaintextBuf,
    ),
  );
  const ciphertext = sealed.subarray(0, sealed.length - 16);
  const tag = sealed.subarray(sealed.length - 16);
  const senderSpki = new Uint8Array(
    await crypto.subtle.exportKey('spki', senderEphemeral.publicKey),
  );

  return {
    format: REMOTE_RELAY_FORMAT,
    envelopeId,
    shopId,
    timestampMs,
    nonceBase64,
    ephemeralSenderPublicKeySpkiBase64: bytesToBase64(senderSpki),
    tagBase64: bytesToBase64(tag),
    ciphertextBase64: bytesToBase64(ciphertext),
  };
}

export async function fetchShopRelayKey(
  relayUrl: string,
  shopId: string,
): Promise<RelayPublicKeyResponse> {
  const res = await fetch(`${relayUrl}/api/v1/public/shops/${encodeURIComponent(shopId)}/key`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  const body = (await res.json().catch(() => ({}))) as RelayPublicKeyResponse & { error?: string };
  if (!res.ok || !body.publicKeySpkiBase64) {
    throw new Error(body.error || '4G/5G remote relay is not enabled for this shop.');
  }
  return body;
}

export async function submitEncryptedRemoteJob(
  relayUrl: string,
  shopId: string,
  recipientPublicKeySpkiBase64: string,
  payload: RemotePrintPayload,
  maxCiphertextBytes = 637_000,
): Promise<RelaySubmitResponse> {
  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  if (encoded.byteLength > maxCiphertextBytes) {
    throw new Error(
      `File + print options (${Math.ceil(encoded.byteLength / 1024)} KB) exceed the 4G/5G relay limit (${Math.floor(maxCiphertextBytes / 1024)} KB). Use the File Compressor tab or connect to shop Wi-Fi.`,
    );
  }
  const envelope = await encryptRemoteEnvelope(shopId, recipientPublicKeySpkiBase64, encoded);
  const res = await fetch(`${relayUrl}/api/v1/public/shops/${encodeURIComponent(shopId)}/envelopes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(envelope),
  });
  const body = (await res.json().catch(() => ({}))) as RelaySubmitResponse & { error?: string };
  if (!res.ok) {
    throw new Error(body.error || `Relay upload failed (HTTP ${res.status}).`);
  }
  return body;
}
