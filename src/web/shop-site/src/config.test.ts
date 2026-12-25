import { describe, expect, it } from 'vitest';
import {
  buildCustomerQrUrl,
  buildTelHref,
  buildWhatsAppHref,
  isSafeHttpUrl,
  validateImportedConfigJson,
  verifySignedEnvelopeSignature,
} from './config';

describe('shop-site config, URL safety, and QR helpers', () => {
  it('builds public QR URLs containing only shop/counter identifiers', () => {
    expect(buildCustomerQrUrl('https://prints.example.in/', 'shakti-prints', 'C2')).toBe(
      'https://prints.example.in/?shop=shakti-prints&counter=C2',
    );
    expect(buildCustomerQrUrl('javascript:alert(1)', 'demo')).toBe('https://localhost/?shop=demo');
  });

  it('validates safe URLs, tel, and WhatsApp links', () => {
    expect(isSafeHttpUrl('https://maps.google.com/?q=12.9,77.6')).toBe(true);
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
    expect(buildWhatsAppHref('+91 98765 43210')).toBe('https://wa.me/919876543210');
    expect(buildTelHref('+91-98765-43210')).toBe('tel:+919876543210');
    expect(buildWhatsAppHref('123')).toBeNull();
  });

  it('rejects imported configs containing forbidden secret fields or unsafe URLs', () => {
    const withSecret = JSON.stringify({ name: 'Test Shop', apiKey: 'sk-live-secret' });
    expect(validateImportedConfigJson(withSecret).ok).toBe(false);

    const badMap = JSON.stringify({ name: 'Test Shop', mapUrl: 'javascript:evil()' });
    expect(validateImportedConfigJson(badMap).ok).toBe(false);

    const valid = JSON.stringify({ name: 'Bharat Prints', address: 'MG Road', phone: '9876543210' });
    const parsed = validateImportedConfigJson(valid);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.config.name).toBe('Bharat Prints');
    }
  });

  it('verifies ECDSA P-256 signed envelopes and rejects tampered payloads', async () => {
    const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const spki = new Uint8Array(await crypto.subtle.exportKey('spki', keyPair.publicKey));
    const canonicalPayloadJson = JSON.stringify({
      slug: 'signed-shop',
      name: 'Signed Shop',
      address: 'Pune',
      phone: '',
      whatsApp: '',
      openingHoursJson: '{}',
      supportInfo: '',
      currencyCode: 'INR',
      exportedAtMs: 1766640000000,
    });
    const sig = new Uint8Array(
      await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        keyPair.privateKey,
        new TextEncoder().encode(canonicalPayloadJson),
      ),
    );

    const toB64 = (arr: Uint8Array) => btoa(String.fromCharCode(...arr));
    const envelope = {
      format: 'printsetu-shop-profile-v1',
      algorithm: 'ECDSA-P256-SHA256',
      keyId: '0123456789abcdef',
      publicKeySpkiBase64: toB64(spki),
      canonicalPayloadJson,
      signatureBase64: toB64(sig),
    };

    expect(await verifySignedEnvelopeSignature(envelope)).toBe(true);
    expect(
      await verifySignedEnvelopeSignature({
        ...envelope,
        canonicalPayloadJson: canonicalPayloadJson.replace('Signed Shop', 'Tampered Shop'),
      }),
    ).toBe(false);
  });
});
