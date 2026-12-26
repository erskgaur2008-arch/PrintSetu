import type {
  AdminKeyBundle,
  AuditEntry,
  ManagedShop,
  ShopEffectiveStatus,
  SubscriptionPlan,
  SuperAdminState,
} from './types';

export const STATE_KEY = 'printsetu_super_admin_state_v1';
export const KEY_BUNDLE_KEY = 'printsetu_super_admin_signing_key_v1';

const DAY_MS = 86_400_000;

export const DEFAULT_PLANS: SubscriptionPlan[] = [
  {
    code: 'trial',
    name: 'Free Trial',
    priceMonthlyInr: 0,
    durationDays: 14,
    graceDays: 2,
    maxCounters: 1,
    maxPrinters: 2,
    features: ['customer_qr', 'passport_ai', 'id_card', 'enhance'],
    description: '14-day evaluation for new print shops.',
  },
  {
    code: 'basic',
    name: 'Basic',
    priceMonthlyInr: 299,
    durationDays: 30,
    graceDays: 5,
    maxCounters: 1,
    maxPrinters: 3,
    features: ['customer_qr', 'passport_ai', 'id_card', 'enhance'],
    description: 'Single-counter shop with QR printing, Passport AI & ID Card A4.',
  },
  {
    code: 'pro',
    name: 'Pro',
    priceMonthlyInr: 699,
    durationDays: 30,
    graceDays: 7,
    maxCounters: 3,
    maxPrinters: 8,
    features: ['customer_qr', 'passport_ai', 'id_card', 'pdf_editor', 'scan_mode', 'enhance', 'resume_maker'],
    description: 'Multi-counter shop with PDF Editor, Scan Mode & Resume Maker.',
  },
  {
    code: 'enterprise',
    name: 'Enterprise',
    priceMonthlyInr: 1499,
    durationDays: 30,
    graceDays: 10,
    maxCounters: 10,
    maxPrinters: 25,
    features: [
      'customer_qr',
      'passport_ai',
      'id_card',
      'pdf_editor',
      'scan_mode',
      'enhance',
      'resume_maker',
      'remote_relay',
    ],
    description: 'Large print hubs & multi-branch setups with optional 4G/5G remote relay.',
  },
];

export function createInitialState(): SuperAdminState {
  return {
    version: 1,
    profile: null,
    plans: DEFAULT_PLANS,
    shops: [],
    auditLog: [],
  };
}

export function createSampleShops(nowMs = Date.now()): ManagedShop[] {
  const iso = (offsetDays: number) => new Date(nowMs + offsetDays * DAY_MS).toISOString().slice(0, 10);
  return [
    {
      id: 'shop-demo-1',
      slug: 'sharma-digital',
      name: 'Sharma Digital Prints',
      ownerName: 'Rajesh Sharma',
      phone: '+91 98765 11001',
      email: 'sharma@example.com',
      city: 'Jaipur, RJ',
      planCode: 'pro',
      startedAtIso: iso(-12),
      expiresAtIso: iso(18),
      graceDays: 7,
      maxCounters: 3,
      maxPrinters: 8,
      suspended: false,
      notes: 'Sample demo shop — replace or delete anytime.',
    },
    {
      id: 'shop-demo-2',
      slug: 'metro-xerox',
      name: 'Metro Xerox & Photos',
      ownerName: 'Anita Verma',
      phone: '+91 98765 22002',
      email: 'metro@example.com',
      city: 'Indore, MP',
      planCode: 'basic',
      startedAtIso: iso(-26),
      expiresAtIso: iso(4),
      graceDays: 5,
      maxCounters: 1,
      maxPrinters: 3,
      suspended: false,
      notes: 'Expiring soon — follow up for monthly renewal.',
    },
    {
      id: 'shop-demo-3',
      slug: 'campus-copy-hub',
      name: 'Campus Copy Hub',
      ownerName: 'Vikram Patel',
      phone: '+91 98765 33003',
      email: 'campus@example.com',
      city: 'Pune, MH',
      planCode: 'enterprise',
      startedAtIso: iso(-33),
      expiresAtIso: iso(-3),
      graceDays: 10,
      maxCounters: 10,
      maxPrinters: 25,
      suspended: false,
      notes: 'In offline grace period.',
    },
  ];
}

export function getDaysRemaining(expiresAtIso: string, nowMs = Date.now()): number {
  const endMs = new Date(`${expiresAtIso.slice(0, 10)}T23:59:59.999Z`).getTime();
  if (Number.isNaN(endMs)) return 0;
  return Math.ceil((endMs - nowMs) / DAY_MS);
}

export function getShopStatus(shop: ManagedShop, nowMs = Date.now()): ShopEffectiveStatus {
  if (shop.suspended) return 'suspended';
  const days = getDaysRemaining(shop.expiresAtIso, nowMs);
  if (days > 7) return 'active';
  if (days >= 0) return 'expiring_soon';
  const endMs = new Date(`${shop.expiresAtIso.slice(0, 10)}T23:59:59.999Z`).getTime();
  const graceEnd = endMs + Math.max(0, shop.graceDays) * DAY_MS;
  if (nowMs <= graceEnd) return 'grace_period';
  return 'expired';
}

export function extendExpiryDate(currentExpiresIso: string, addDays: number, nowMs = Date.now()): string {
  const currentEndMs = new Date(`${currentExpiresIso.slice(0, 10)}T00:00:00.000Z`).getTime();
  // If already expired, extend from today; otherwise stack on top of current expiry date.
  const baseMs = Number.isNaN(currentEndMs) || currentEndMs < nowMs ? nowMs : currentEndMs;
  return new Date(baseMs + addDays * DAY_MS).toISOString().slice(0, 10);
}

export interface DashboardStats {
  totalShops: number;
  activeCount: number;
  expiringSoonCount: number;
  graceCount: number;
  expiredCount: number;
  suspendedCount: number;
  estimatedMrrInr: number;
}

export function computeDashboardStats(
  shops: ManagedShop[],
  plans: SubscriptionPlan[],
  nowMs = Date.now(),
): DashboardStats {
  const planMap = new Map(plans.map((p) => [p.code, p]));
  let activeCount = 0;
  let expiringSoonCount = 0;
  let graceCount = 0;
  let expiredCount = 0;
  let suspendedCount = 0;
  let estimatedMrrInr = 0;

  for (const shop of shops) {
    const st = getShopStatus(shop, nowMs);
    const plan = planMap.get(shop.planCode);
    if (st === 'active') {
      activeCount += 1;
      estimatedMrrInr += plan?.priceMonthlyInr ?? 0;
    } else if (st === 'expiring_soon') {
      expiringSoonCount += 1;
      estimatedMrrInr += plan?.priceMonthlyInr ?? 0;
    } else if (st === 'grace_period') {
      graceCount += 1;
    } else if (st === 'expired') {
      expiredCount += 1;
    } else if (st === 'suspended') {
      suspendedCount += 1;
    }
  }

  return {
    totalShops: shops.length,
    activeCount,
    expiringSoonCount,
    graceCount,
    expiredCount,
    suspendedCount,
    estimatedMrrInr,
  };
}

export function formatInr(amount: number): string {
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    return `INR ${amount}`;
  }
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
    'Shop Name',
    'Slug',
    'Owner',
    'Phone',
    'Email',
    'City',
    'Plan',
    'Monthly INR',
    'Status',
    'Start Date',
    'Expiry Date',
    'Days Left',
    'Max Counters',
    'Max Printers',
    'Last License ID',
  ].join(',');

  const rows = shops.map((s) => {
    const plan = planMap.get(s.planCode);
    return [
      s.name,
      s.slug,
      s.ownerName,
      s.phone,
      s.email,
      s.city,
      plan?.name ?? s.planCode,
      plan?.priceMonthlyInr ?? 0,
      getShopStatus(s, nowMs),
      s.startedAtIso,
      s.expiresAtIso,
      getDaysRemaining(s.expiresAtIso, nowMs),
      s.maxCounters,
      s.maxPrinters,
      s.lastLicenseId ?? '',
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  return [header, ...rows].join('\n');
}

export function appendAudit(
  log: AuditEntry[],
  action: string,
  target: string,
  details: string,
): AuditEntry[] {
  const entry: AuditEntry = {
    id: crypto.randomUUID(),
    timestampIso: new Date().toISOString(),
    action,
    target,
    details,
  };
  return [entry, ...log].slice(0, 250);
}

export function loadState(): SuperAdminState {
  try {
    const raw = window.localStorage.getItem(STATE_KEY);
    if (!raw) return createInitialState();
    const parsed = JSON.parse(raw) as Partial<SuperAdminState>;
    return {
      version: 1,
      profile: parsed.profile ?? null,
      plans: Array.isArray(parsed.plans) && parsed.plans.length > 0 ? parsed.plans : DEFAULT_PLANS,
      shops: Array.isArray(parsed.shops) ? parsed.shops : [],
      auditLog: Array.isArray(parsed.auditLog) ? parsed.auditLog : [],
    };
  } catch {
    return createInitialState();
  }
}

export function saveState(state: SuperAdminState): void {
  try {
    window.localStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage unavailability.
  }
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
    // Ignore storage unavailability.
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
