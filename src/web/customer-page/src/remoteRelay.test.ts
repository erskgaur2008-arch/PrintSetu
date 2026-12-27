import { describe, expect, it } from 'vitest';
import {
  base64ToBytes,
  bytesToBase64,
  encryptRemoteEnvelope,
  getRelayParamsFromSearch,
  REMOTE_RELAY_FORMAT,
} from './remoteRelay';

describe('remoteRelay E2EE helpers', () => {
  it('parses valid https relay query params and rejects insecure http non-local urls', () => {
    expect(getRelayParamsFromSearch('?relay=shop-abc123')).toEqual({
      shopId: 'shop-abc123',
      relayUrl: 'https://printsetu-relay-556215778605.asia-east1.run.app',
    });
    expect(getRelayParamsFromSearch('?relay=shop-abc&relayUrl=http://evil.example')).toBeNull();
    expect(getRelayParamsFromSearch('?relay=shop-abc&relayUrl=http://127.0.0.1:8090/')).toEqual({
      shopId: 'shop-abc',
      relayUrl: 'http://127.0.0.1:8090',
    });
  });

  it('encrypts payloads into printsetu-remote-e2ee-v1 envelopes decryptable by the recipient private key', async () => {
    const recipient = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits'],
    );
    const recipientSpki = bytesToBase64(
      new Uint8Array(await crypto.subtle.exportKey('spki', recipient.publicKey)),
    );
    const plaintext = new TextEncoder().encode(JSON.stringify({ fileName: 'id-card.jpg', copies: 1 }));
    const env = await encryptRemoteEnvelope('shop-test1', recipientSpki, plaintext, 'env-12345678', 1735275600000);

    expect(env.format).toBe(REMOTE_RELAY_FORMAT);
    expect(env.shopId).toBe('shop-test1');
    expect(base64ToBytes(env.nonceBase64).byteLength).toBe(12);
    expect(base64ToBytes(env.tagBase64).byteLength).toBe(16);

    // Decrypt using recipient private key (matching RemoteEnvelopeCrypto.cs logic)
    const senderPub = await crypto.subtle.importKey(
      'spki',
      base64ToBytes(env.ephemeralSenderPublicKeySpkiBase64),
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      [],
    );
    const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: senderPub }, recipient.privateKey, 256);
    const hkdfKey = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    const aesKey = await crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: base64ToBytes(env.nonceBase64),
        info: new TextEncoder().encode('printsetu-remote-v1'),
      },
      hkdfKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt'],
    );
    const ct = base64ToBytes(env.ciphertextBase64);
    const tag = base64ToBytes(env.tagBase64);
    const combined = new Uint8Array(ct.byteLength + tag.byteLength);
    combined.set(ct, 0);
    combined.set(tag, ct.byteLength);
    const aad = new TextEncoder().encode(
      `${env.format}|${env.envelopeId}|${env.shopId}|${env.timestampMs}|${env.nonceBase64}`,
    );
    const decrypted = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: base64ToBytes(env.nonceBase64), additionalData: aad, tagLength: 128 },
        aesKey,
        combined,
      ),
    );
    expect(new TextDecoder().decode(decrypted)).toBe(new TextDecoder().decode(plaintext));
  });
});
