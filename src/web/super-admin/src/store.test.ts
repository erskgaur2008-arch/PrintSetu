import { describe, expect, it } from 'vitest';
import {
  generateAdminKeyBundle,
  signLicenseToken,
  verifyLicenseToken,
} from './crypto';
import {
  DEFAULT_PLANS,
  computeDashboardStats,
  createSampleShops,
  extendExpiryDate,
  generateShopsCsv,
  getShopStatus,
} from './store';

describe('super-admin store & expiry logic', () => {
  it('classifies active, expiring soon, grace period, expired, and suspended shops accurately', () => {
    const now = new Date('2026-12-26T10:00:00.000Z').getTime();
    const [active, soon, grace] = createSampleShops(now);

    expect(getShopStatus(active, now)).toBe('active');
    expect(getShopStatus(soon, now)).toBe('expiring_soon');
    expect(getShopStatus(grace, now)).toBe('grace_period');
    expect(getShopStatus({ ...active, suspended: true }, now)).toBe('suspended');
    expect(getShopStatus({ ...grace, graceDays: 0 }, now)).toBe('expired');
  });

  it('extends expiry from current date when expired or stacks when active', () => {
    const now = new Date('2026-12-26T10:00:00.000Z').getTime();
    expect(extendExpiryDate('2026-12-30', 30, now)).toBe('2027-01-29');
    expect(extendExpiryDate('2026-12-01', 30, now)).toBe('2027-01-25');
  });

  it('computes dashboard MRR and exports valid CSV', () => {
    const now = new Date('2026-12-26T10:00:00.000Z').getTime();
    const shops = createSampleShops(now);
    const stats = computeDashboardStats(shops, DEFAULT_PLANS, now);

    expect(stats.totalShops).toBe(3);
    expect(stats.activeCount).toBe(1);
    expect(stats.expiringSoonCount).toBe(1);
    expect(stats.graceCount).toBe(1);
    expect(stats.estimatedMrrInr).toBe(699 + 299);

    const csv = generateShopsCsv(shops, DEFAULT_PLANS, now);
    expect(csv).toContain('Sharma Digital Prints');
    expect(csv).toContain('expiring_soon');
  });
});

describe('super-admin WebCrypto ECDSA P-256 license signing', () => {
  it('signs valid PSETU1 license tokens and rejects tampering or wrong issuer keys', async () => {
    const adminKey = await generateAdminKeyBundle();
    const otherKey = await generateAdminKeyBundle();
    const now = Date.now();

    const { token } = await signLicenseToken(
      {
        version: 1,
        licenseId: 'lic-test-1',
        shopId: 'shop-1',
        shopSlug: 'demo-shop',
        shopName: 'Demo Shop',
        planCode: 'pro',
        planName: 'Pro',
        maxCounters: 3,
        maxPrinters: 8,
        features: ['customer_qr', 'pdf_editor'],
        issuedAtMs: now - 1000,
        expiresAtMs: now + 30 * 86_400_000,
        graceDays: 7,
      },
      adminKey,
    );

    expect(token.startsWith('PSETU1.')).toBe(true);

    const ok = await verifyLicenseToken(token, adminKey.publicKeySpkiBase64, now);
    expect(ok.valid).toBe(true);
    expect(ok.status).toBe('valid');
    expect(ok.payload?.shopSlug).toBe('demo-shop');

    const wrongIssuer = await verifyLicenseToken(token, otherKey.publicKeySpkiBase64, now);
    expect(wrongIssuer.valid).toBe(false);
    expect(wrongIssuer.status).toBe('untrusted_issuer');

    const parts = token.split('.');
    const flipped = parts[1][4] === 'A' ? 'B' : 'A';
    const tampered = `${parts[0]}.${parts[1].slice(0, 4)}${flipped}${parts[1].slice(5)}.${parts[2]}`;
    const bad = await verifyLicenseToken(tampered, adminKey.publicKeySpkiBase64, now);
    expect(bad.valid).toBe(false);
  });
});
