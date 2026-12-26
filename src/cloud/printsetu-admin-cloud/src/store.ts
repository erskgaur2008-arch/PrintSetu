import type {
  AdminKeyBundle,
  ManagedShop,
  ShopEffectiveStatus,
  SubscriptionPlan,
} from './types';

// Only the offline ECDSA private signing key is kept in local browser storage;
// all shops, plans, and audit logs live in the cloud database.
export const KEY_BUNDLE_KEY = 'printsetu_super_admin_signing_key_v1';

const DAY_MS = 86_400_000;

export function getDaysRemaining(expiresAtIso: string, nowMs = Date.now()): number {
  const end = Date.parse(`${expiresAtIso}T23:59:59.999Z`);
  if (Number.isNaN(end)) return -9999;
  return Math.ceil((end - nowMs) / DAY_MS);
}

export function getShopStatus(shop: ManagedShop, nowMs = Date.now()): ShopEffectiveStatus {
  if (shop.suspended) return 'suspended';
  const days = getDaysRemaining(shop.expiresAtIso, nowMs);
  if (days > 7) return 'active';
  if (days >= 0) return 'expiring_soon';
  if (days >= -shop.graceDays) return 'grace_period';
  return 'expired';
}

export interface DashboardStats {
  total: number;
  active: number;
  expiringSoon: number;
  grace: number;
  expired: number;
  suspended: number;
  estimatedMrrInr: number;
}

export function computeDashboardStats(
  shops: ManagedShop[],
  plans: SubscriptionPlan[],
  nowMs = Date.now(),
): DashboardStats {
  const planMap = new Map(plans.map((p) => [p.code, p]));
  let active = 0;
  let expiringSoon = 0;
  let grace = 0;
  let expired = 0;
  let suspended = 0;
  let estimatedMrrInr = 0;

  for (const shop of shops) {
    const status = getShopStatus(shop, nowMs);
    const plan = planMap.get(shop.planCode);
    switch (status) {
      case 'active':
        active += 1;
        estimatedMrrInr += plan?.priceMonthlyInr ?? 0;
        break;
      case 'expiring_soon':
        expiringSoon += 1;
        estimatedMrrInr += plan?.priceMonthlyInr ?? 0;
        break;
      case 'grace_period':
        grace += 1;
        break;
      case 'expired':
        expired += 1;
        break;
      case 'suspended':
        suspended += 1;
        break;
    }
  }

  return {
    total: shops.length,
    active,
    expiringSoon,
    grace,
    expired,
    suspended,
    estimatedMrrInr,
  };
}

export function formatInr(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function escapeCsvCell(value: string | number | boolean): string {
  const str = String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function generateShopsCsv(
  shops: ManagedShop[],
  plans: SubscriptionPlan[],
  nowMs = Date.now(),
): string {
  const planMap = new Map(plans.map((p) => [p.code, p]));
  const header = [
    'Shop ID',
    'Slug',
    'Shop Name',
    'Owner',
    'Phone',
    'Email',
    'City',
    'Plan',
    'Monthly Price (INR)',
    'Status',
    'Started',
    'Expires',
    'Days Left',
    'Grace Days',
    'Max Counters',
    'Max Printers',
    'Last License ID',
  ];
  const rows = shops.map((shop) => {
    const plan = planMap.get(shop.planCode);
    return [
      shop.id,
      shop.slug,
      shop.name,
      shop.ownerName,
      shop.phone,
      shop.email,
      shop.city,
      plan?.name ?? shop.planCode,
      plan?.priceMonthlyInr ?? 0,
      getShopStatus(shop, nowMs),
      shop.startedAtIso,
      shop.expiresAtIso,
      getDaysRemaining(shop.expiresAtIso, nowMs),
      shop.graceDays,
      shop.maxCounters,
      shop.maxPrinters,
      shop.lastLicenseId ?? '',
    ]
      .map(escapeCsvCell)
      .join(',');
  });
  return [header.map(escapeCsvCell).join(','), ...rows].join('\r\n');
}

export function loadKeyBundle(): AdminKeyBundle | null {
  try {
    const raw = window.localStorage.getItem(KEY_BUNDLE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as AdminKeyBundle;
  } catch {
    return null;
  }
}

export function saveKeyBundle(bundle: AdminKeyBundle): void {
  try {
    window.localStorage.setItem(KEY_BUNDLE_KEY, JSON.stringify(bundle));
  } catch {
    // ignore storage errors
  }
}

export function downloadTextFile(content: string, fileName: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}
