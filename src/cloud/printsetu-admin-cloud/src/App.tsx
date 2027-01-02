import { useEffect, useMemo, useRef, useState } from 'react';
import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  onSnapshot,
  query,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  createMobilePairingCode,
  createShop,
  deleteShop,
  disableShopRelay,
  enableShopRelay,
  extendShop,
  getShopRelayStatus,
  importBackupToCloud,
  listMobileDevices,
  recordShopLicense,
  revokeMobileDevice,
  revokeShopSessions,
  savePlan,
  savePublicKeyMeta,
  saveShopCredentials,
  seedDefaultPlans,
  setShopSuspended,
  updateShop,
} from './api';
import { generateAdminKeyBundle, signLicenseToken, verifyLicenseToken } from './crypto';
import {
  handleFirestoreError,
  initFirebaseFromServer,
  OperationType,
  type FirebaseRuntime,
} from './firebase';
import {
  computeDashboardStats,
  downloadTextFile,
  formatInr,
  generateShopsCsv,
  getDaysRemaining,
  getShopStatus,
  loadKeyBundle,
  saveKeyBundle,
} from './store';
import {
  ALL_FEATURES,
  type AdminKeyBundle,
  type AuditEntry,
  type EnableShopRelayResponse,
  type ManagedShop,
  type PairedMobileDevice,
  type ShopEffectiveStatus,
  type ShopRelayStatusResponse,
  type SubscriptionLicensePayload,
  type SubscriptionPlan,
} from './types';

type TabId = 'overview' | 'shops' | 'plans' | 'licenses' | 'backup';

const SUPER_ADMIN_EMAIL = 'erskgaur2008@gmail.com';
const SHOP_PORTAL_URL = 'https://erskgaur2008-arch.github.io/PrintSetu/site/';

const STATUS_LABELS: Record<ShopEffectiveStatus, string> = {
  active: 'Active',
  expiring_soon: 'Expiring Soon',
  grace_period: 'Grace Period',
  expired: 'Expired',
  suspended: 'Suspended',
};

const PAGE_META: Record<TabId, { title: string; subtitle: string }> = {
  overview: {
    title: 'Executive Overview',
    subtitle: 'Real-time snapshot of PrintMantra subscriptions, renewals, and shop health.',
  },
  shops: {
    title: 'Managed Shops',
    subtitle: 'Create shops, manage cloud logins & passwords, renew plans, and issue offline keys.',
  },
  plans: {
    title: 'Subscription Plans',
    subtitle: 'Configure INR pricing, billing durations, grace periods, limits, and feature gates.',
  },
  licenses: {
    title: 'Offline License Keys',
    subtitle: 'Manage your local ECDSA P-256 signing key and verify PSETU1 tokens offline.',
  },
  backup: {
    title: 'Backup & Audit Log',
    subtitle: 'Export JSON/CSV backups, import legacy backups, and inspect immutable admin events.',
  },
};

function isAuthorizedSuperAdmin(nextUser: User | null): boolean {
  return Boolean(
    nextUser &&
      nextUser.emailVerified &&
      nextUser.email?.trim().toLowerCase() === SUPER_ADMIN_EMAIL,
  );
}

function generateStrongPassword(length = 14): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%&*';
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDaysIso(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'PS';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function formatIstTimestamp(iso: string, includeSeconds = false): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, includeSeconds ? 19 : 16).replace('T', ' ');
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    ...(includeSeconds ? { second: '2-digit' } : {}),
    hour12: true,
  }).format(date);
}

function buildRenewalReminderMessage(shop: ManagedShop, plan: SubscriptionPlan | undefined): string {
  const days = getDaysRemaining(shop.expiresAtIso);
  const planName = plan?.name ?? shop.planCode;
  const priceText = plan ? formatInr(plan.priceMonthlyInr) : 'your plan rate';
  const statusLine =
    days > 0
      ? `expires in ${days} day${days === 1 ? '' : 's'} on ${shop.expiresAtIso}`
      : days === 0
        ? `expires today (${shop.expiresAtIso})`
        : `expired ${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'} ago (${shop.expiresAtIso})`;
  return [
    `Hello ${shop.ownerName || shop.name},`,
    `Friendly reminder from PrintMantra: your ${planName} subscription for "${shop.name}" ${statusLine}.`,
    `Renewal amount: ${priceText}/month.`,
    `Please reply after payment so we can extend your service immediately.`,
    `Thank you — PrintMantra Support`,
  ].join('\n');
}

function buildWhatsAppUrl(phone: string, message: string): string | null {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 10) return null;
  const normalized = digits.length === 10 ? `91${digits}` : digits;
  return `https://wa.me/${normalized}?text=${encodeURIComponent(message)}`;
}

function NavIcon({ id }: { id: TabId }) {
  const common = { width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  switch (id) {
    case 'overview':
      return (
        <svg {...common}>
          <rect x="3" y="3" width="7" height="9" rx="1.5" />
          <rect x="14" y="3" width="7" height="5" rx="1.5" />
          <rect x="14" y="12" width="7" height="9" rx="1.5" />
          <rect x="3" y="16" width="7" height="5" rx="1.5" />
        </svg>
      );
    case 'shops':
      return (
        <svg {...common}>
          <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
          <polyline points="9 22 9 12 15 12 15 22" />
        </svg>
      );
    case 'plans':
      return (
        <svg {...common}>
          <rect x="2" y="5" width="20" height="14" rx="2" />
          <line x1="2" y1="10" x2="22" y2="10" />
        </svg>
      );
    case 'licenses':
      return (
        <svg {...common}>
          <circle cx="7.5" cy="15.5" r="4.5" />
          <path d="M21 2l-9.6 9.6" />
          <path d="M15.5 7.5l3 3L22 7l-3-3" />
        </svg>
      );
    case 'backup':
      return (
        <svg {...common}>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <line x1="8" y1="13" x2="16" y2="13" />
          <line x1="8" y1="17" x2="13" y2="17" />
        </svg>
      );
  }
}

function PrintSetuLogo({ size = 34 }: { size?: number }) {
  return (
    <svg viewBox="0 0 128 128" width={size} height={size} aria-hidden="true" style={{ display: 'block', flexShrink: 0, borderRadius: 9 }}>
      <rect width="128" height="128" rx="28" fill="#0F5C52" />
      <path d="M43 28h29l13 13v22c-6.6-2.8-13.7-4.3-21-4.3s-14.4 1.5-21 4.3V28z" fill="#FFFFFF" />
      <path d="M26 76c11.2-7.8 24.4-12 38-12s26.8 4.2 38 12v22H84c0-11-9-20-20-20s-20 9-20 20H26V76z" fill="#FFFFFF" />
      <circle cx="64" cy="91" r="6.5" fill="#C87A28" />
    </svg>
  );
}

function SmallIcon({ d, size = 15 }: { d: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}

export function App() {
  const backupInputRef = useRef<HTMLInputElement | null>(null);
  const keyInputRef = useRef<HTMLInputElement | null>(null);

  const [runtime, setRuntime] = useState<FirebaseRuntime | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [popupBlocked, setPopupBlocked] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [accessDeniedError, setAccessDeniedError] = useState<string | null>(null);

  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [shops, setShops] = useState<ManagedShop[]>([]);
  const [auditLog, setAuditLog] = useState<AuditEntry[]>([]);
  const [keyBundle, setKeyBundle] = useState<AdminKeyBundle | null>(() => loadKeyBundle());

  const [tab, setTab] = useState<TabId>('overview');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | ShopEffectiveStatus>('all');
  const [planFilter, setPlanFilter] = useState<string>('all');
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Shop editor modal
  const [editingShop, setEditingShop] = useState<ManagedShop | null>(null);
  const [showShopForm, setShowShopForm] = useState(false);
  const [shopName, setShopName] = useState('');
  const [shopSlug, setShopSlug] = useState('');
  const [shopOwner, setShopOwner] = useState('');
  const [shopPhone, setShopPhone] = useState('');
  const [shopEmail, setShopEmail] = useState('');
  const [shopCity, setShopCity] = useState('');
  const [shopPlanCode, setShopPlanCode] = useState('pro');
  const [shopExpires, setShopExpires] = useState(addDaysIso(30));
  const [shopGrace, setShopGrace] = useState(7);
  const [shopCounters, setShopCounters] = useState(3);
  const [shopPrinters, setShopPrinters] = useState(8);
  const [shopNotes, setShopNotes] = useState('');

  // Shop cloud login modal
  const [credShop, setCredShop] = useState<ManagedShop | null>(null);
  const [credLoginId, setCredLoginId] = useState('');
  const [credPassword, setCredPassword] = useState('');
  const [credEnabled, setCredEnabled] = useState(true);
  const [credShowPassword, setCredShowPassword] = useState(false);
  const [credError, setCredError] = useState<string | null>(null);
  const [credHandoff, setCredHandoff] = useState<{ loginId: string; password: string } | null>(null);

  // Plan editor modal
  const [editingPlan, setEditingPlan] = useState<SubscriptionPlan | null>(null);

  // License verification tool
  const [verifyInput, setVerifyInput] = useState('');
  const [verifyOutput, setVerifyOutput] = useState<string | null>(null);

  // Connect Android Phone modal
  const [showPhoneModal, setShowPhoneModal] = useState(false);
  const [pairedDevices, setPairedDevices] = useState<PairedMobileDevice[]>([]);
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [pairingExpiresMs, setPairingExpiresMs] = useState<number>(0);
  const [pairingSecondsLeft, setPairingSecondsLeft] = useState<number>(0);
  const [phoneLoading, setPhoneLoading] = useState(false);
  const [phoneError, setPhoneError] = useState<string | null>(null);

  // 4G/5G E2EE remote relay modal
  const [relayShop, setRelayShop] = useState<ManagedShop | null>(null);
  const [relayStatus, setRelayStatus] = useState<ShopRelayStatusResponse | null>(null);
  const [relayHandoff, setRelayHandoff] = useState<EnableShopRelayResponse | null>(null);
  const [relayLoading, setRelayLoading] = useState(false);
  const [relayError, setRelayError] = useState<string | null>(null);

  useEffect(() => {
    if (!showPhoneModal || !pairingExpiresMs) {
      setPairingSecondsLeft(0);
      return;
    }
    const tick = () => {
      const left = Math.max(0, Math.ceil((pairingExpiresMs - Date.now()) / 1000));
      setPairingSecondsLeft(left);
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [showPhoneModal, pairingExpiresMs]);

  const standaloneUrl = useMemo(() => {
    const u = new URL(window.location.href);
    if (u.hostname === '127.0.0.1') u.hostname = 'localhost';
    return u.toString();
  }, []);

  const isEmbedded = useMemo(() => {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  }, []);

  const notify = (kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  useEffect(() => {
    if (window.location.hostname === '127.0.0.1') {
      const next = new URL(window.location.href);
      next.hostname = 'localhost';
      window.location.replace(next.toString());
    }
  }, []);

  // Initialize sign-in + cloud sync strictly gated inside onAuthStateChanged.
  useEffect(() => {
    let active = true;
    let unsubAuth: Unsubscribe | null = null;
    let unsubs: Unsubscribe[] = [];

    const clearDataListeners = () => {
      unsubs.forEach((u) => u());
      unsubs = [];
    };

    initFirebaseFromServer()
      .then((rt) => {
        if (!active) return;
        setRuntime(rt);

        unsubAuth = onAuthStateChanged(rt.auth, async (nextUser) => {
          clearDataListeners();

          if (!nextUser) {
            setUser(null);
            setAuthReady(true);
            setShops([]);
            setPlans([]);
            setAuditLog([]);
            return;
          }

          if (!isAuthorizedSuperAdmin(nextUser)) {
            await signOut(rt.auth).catch(() => {});
            setUser(null);
            setAuthReady(true);
            setShops([]);
            setPlans([]);
            setAuditLog([]);
            setAccessDeniedError(
              `Access restricted: "${nextUser.email ?? 'this account'}" is not authorized. Only ${SUPER_ADMIN_EMAIL} can access the Super Admin Console.`,
            );
            return;
          }

          setAccessDeniedError(null);
          setUser(nextUser);
          setAuthReady(true);

          void seedDefaultPlans(rt.auth).catch((err) => {
            console.warn('Plan seed check skipped:', err);
          });

          const qShops = query(collection(rt.db, 'shops'), where('ownerId', '==', nextUser.uid));
          const qPlans = query(collection(rt.db, 'plans'), where('ownerId', '==', nextUser.uid));
          const qAudit = query(collection(rt.db, 'audit_logs'), where('ownerId', '==', nextUser.uid));

          unsubs.push(
            onSnapshot(
              qShops,
              (snap) => {
                const items = snap.docs.map((d) => d.data() as ManagedShop);
                items.sort((a, b) => a.expiresAtIso.localeCompare(b.expiresAtIso));
                setShops(items);
              },
              (err) => {
                const msg = handleFirestoreError(rt.auth, err, OperationType.LIST, 'shops');
                notify('err', `Could not sync shops: ${msg}`);
              },
            ),
          );

          unsubs.push(
            onSnapshot(
              qPlans,
              (snap) => {
                const items = snap.docs.map((d) => d.data() as SubscriptionPlan);
                items.sort((a, b) => a.priceMonthlyInr - b.priceMonthlyInr);
                setPlans(items);
              },
              (err) => {
                const msg = handleFirestoreError(rt.auth, err, OperationType.LIST, 'plans');
                notify('err', `Could not sync plans: ${msg}`);
              },
            ),
          );

          unsubs.push(
            onSnapshot(
              qAudit,
              (snap) => {
                const items = snap.docs.map((d) => d.data() as AuditEntry);
                items.sort((a, b) => b.timestampIso.localeCompare(a.timestampIso));
                setAuditLog(items.slice(0, 150));
              },
              (err) => {
                const msg = handleFirestoreError(rt.auth, err, OperationType.LIST, 'audit_logs');
                notify('err', `Could not sync audit log: ${msg}`);
              },
            ),
          );
        });
      })
      .catch((err) => {
        if (!active) return;
        setInitError(err instanceof Error ? err.message : 'Initialization failed.');
        setAuthReady(true);
      });

    return () => {
      active = false;
      clearDataListeners();
      unsubAuth?.();
    };
  }, []);

  const ensureSignedIn = async (): Promise<FirebaseRuntime | null> => {
    if (!runtime) return null;
    if (runtime.auth.currentUser) {
      if (!isAuthorizedSuperAdmin(runtime.auth.currentUser)) {
        await signOut(runtime.auth).catch(() => {});
        setAccessDeniedError(
          `Access restricted: only ${SUPER_ADMIN_EMAIL} can access the Super Admin Console.`,
        );
        return null;
      }
      return runtime;
    }
    try {
      setPopupBlocked(false);
      setAccessDeniedError(null);
      const cred = await signInWithPopup(runtime.auth, new GoogleAuthProvider());
      if (!isAuthorizedSuperAdmin(cred.user)) {
        await signOut(runtime.auth).catch(() => {});
        setAccessDeniedError(
          `Access restricted: "${cred.user.email ?? 'this account'}" is not authorized. Only ${SUPER_ADMIN_EMAIL} can access the Super Admin Console.`,
        );
        return null;
      }
      return runtime;
    } catch (err: unknown) {
      const code = typeof err === 'object' && err && 'code' in err ? String((err as { code: unknown }).code) : '';
      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/unauthorized-domain'
      ) {
        setPopupBlocked(true);
      }
      notify('err', err instanceof Error ? err.message : 'Sign-in cancelled.');
      return null;
    }
  };

  const handleSignInClick = async () => {
    const rt = await ensureSignedIn();
    if (rt?.auth.currentUser) {
      notify('ok', `Signed in as ${rt.auth.currentUser.email ?? 'Admin'}`);
    }
  };

  const handleSignOutClick = async () => {
    if (!runtime) return;
    await signOut(runtime.auth);
    setAccessDeniedError(null);
    notify('ok', 'Signed out.');
  };

  const ensureLocalSigningKey = async (rt?: FirebaseRuntime | null): Promise<AdminKeyBundle> => {
    if (keyBundle) return keyBundle;
    const generated = await generateAdminKeyBundle();
    saveKeyBundle(generated);
    setKeyBundle(generated);
    if (rt?.auth.currentUser) {
      void savePublicKeyMeta(rt.auth, generated.keyId, generated.publicKeySpkiBase64).catch(() => {});
    }
    return generated;
  };

  const planMap = useMemo(() => new Map(plans.map((p) => [p.code, p])), [plans]);
  const stats = useMemo(() => computeDashboardStats(shops, plans), [shops, plans]);

  const attentionShops = useMemo(
    () => shops.filter((s) => getShopStatus(s) !== 'active'),
    [shops],
  );

  const planMix = useMemo(() => {
    const counts = new Map<string, number>();
    for (const shop of shops) {
      counts.set(shop.planCode, (counts.get(shop.planCode) ?? 0) + 1);
    }
    return plans.map((plan) => {
      const count = counts.get(plan.code) ?? 0;
      const pct = shops.length > 0 ? Math.round((count / shops.length) * 100) : 0;
      return { plan, count, pct };
    });
  }, [plans, shops]);

  const filteredShops = useMemo(() => {
    const q = search.trim().toLowerCase();
    return shops.filter((shop) => {
      const st = getShopStatus(shop);
      if (statusFilter !== 'all' && st !== statusFilter) return false;
      if (planFilter !== 'all' && shop.planCode !== planFilter) return false;
      if (!q) return true;
      return (
        shop.name.toLowerCase().includes(q) ||
        shop.slug.toLowerCase().includes(q) ||
        shop.ownerName.toLowerCase().includes(q) ||
        shop.city.toLowerCase().includes(q) ||
        shop.phone.toLowerCase().includes(q) ||
        (shop.loginId ?? '').toLowerCase().includes(q)
      );
    });
  }, [shops, search, statusFilter, planFilter]);

  const openNewShopForm = () => {
    const defaultPlan = plans.find((p) => p.code === 'pro') ?? plans[0];
    setEditingShop(null);
    setShopName('');
    setShopSlug('');
    setShopOwner('');
    setShopPhone('');
    setShopEmail('');
    setShopCity('');
    setShopPlanCode(defaultPlan?.code ?? 'pro');
    setShopExpires(addDaysIso(defaultPlan?.durationDays ?? 30));
    setShopGrace(defaultPlan?.graceDays ?? 7);
    setShopCounters(defaultPlan?.maxCounters ?? 3);
    setShopPrinters(defaultPlan?.maxPrinters ?? 8);
    setShopNotes('');
    setShowShopForm(true);
  };

  const openEditShopForm = (shop: ManagedShop) => {
    setEditingShop(shop);
    setShopName(shop.name);
    setShopSlug(shop.slug);
    setShopOwner(shop.ownerName);
    setShopPhone(shop.phone);
    setShopEmail(shop.email);
    setShopCity(shop.city);
    setShopPlanCode(shop.planCode);
    setShopExpires(shop.expiresAtIso);
    setShopGrace(shop.graceDays);
    setShopCounters(shop.maxCounters);
    setShopPrinters(shop.maxPrinters);
    setShopNotes(shop.notes);
    setShowShopForm(true);
  };

  const handleSaveShop = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shopName.trim()) {
      notify('err', 'Shop name is required.');
      return;
    }
    const rt = await ensureSignedIn();
    if (!rt) return;

    setBusy(true);
    try {
      const payload = {
        name: shopName.trim(),
        slug: slugify(shopSlug || shopName),
        ownerName: shopOwner.trim(),
        phone: shopPhone.trim(),
        email: shopEmail.trim(),
        city: shopCity.trim(),
        planCode: shopPlanCode,
        startedAtIso: editingShop?.startedAtIso ?? todayIso(),
        expiresAtIso: shopExpires,
        graceDays: shopGrace,
        maxCounters: shopCounters,
        maxPrinters: shopPrinters,
        suspended: editingShop?.suspended ?? false,
        notes: shopNotes.trim(),
      };
      if (editingShop) {
        await updateShop(rt.auth, editingShop.id, payload);
        notify('ok', `Updated ${payload.name}.`);
      } else {
        await createShop(rt.auth, payload);
        notify('ok', `Added ${payload.name}.`);
      }
      setShowShopForm(false);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Could not save shop.');
    } finally {
      setBusy(false);
    }
  };

  const handleExtend = async (shop: ManagedShop, days: number) => {
    const rt = await ensureSignedIn();
    if (!rt) return;
    setBusy(true);
    try {
      const res = await extendShop(rt.auth, shop.id, days);
      notify('ok', `${shop.name} extended +${days}d (expires ${res.shop.expiresAtIso}).`);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Could not extend expiry.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleSuspend = async (shop: ManagedShop) => {
    const rt = await ensureSignedIn();
    if (!rt) return;
    setBusy(true);
    try {
      await setShopSuspended(rt.auth, shop.id, !shop.suspended);
      notify('ok', shop.suspended ? `${shop.name} reactivated.` : `${shop.name} suspended.`);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Could not update status.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteShop = async (shop: ManagedShop) => {
    if (!window.confirm(`Delete "${shop.name}" and revoke its logins & sessions?`)) return;
    const rt = await ensureSignedIn();
    if (!rt) return;
    setBusy(true);
    try {
      await deleteShop(rt.auth, shop.id);
      notify('ok', `Removed ${shop.name}.`);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Could not delete shop.');
    } finally {
      setBusy(false);
    }
  };

  const openCredModal = (shop: ManagedShop) => {
    setCredShop(shop);
    setCredLoginId(shop.loginId || shop.email || shop.slug);
    setCredPassword('');
    setCredEnabled(shop.loginEnabled !== false);
    setCredShowPassword(false);
    setCredError(null);
    setCredHandoff(null);
  };

  const closeCredModal = () => {
    setCredShop(null);
    setCredPassword('');
    setCredShowPassword(false);
    setCredError(null);
    setCredHandoff(null);
  };

  const handleSaveCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!credShop) return;
    const trimmedLogin = credLoginId.trim().toLowerCase();
    if (!trimmedLogin || trimmedLogin.length < 3) {
      setCredError('Login ID must be at least 3 characters.');
      return;
    }
    if (!credShop.loginId && credPassword.length < 8) {
      setCredError('Enter a password of at least 8 characters when creating a shop login.');
      return;
    }
    if (credPassword.length > 0 && credPassword.length < 8) {
      setCredError('New password must be at least 8 characters.');
      return;
    }

    const rt = await ensureSignedIn();
    if (!rt) return;

    setBusy(true);
    setCredError(null);
    try {
      const payload: { loginId: string; password?: string; enabled: boolean } = {
        loginId: trimmedLogin,
        enabled: credEnabled,
      };
      if (credPassword.length > 0) {
        payload.password = credPassword;
      }
      const res = await saveShopCredentials(rt.auth, credShop.id, payload);
      setCredShop({ ...credShop, loginId: res.loginId, loginEnabled: res.loginEnabled });
      if (credPassword.length > 0) {
        setCredHandoff({ loginId: res.loginId, password: credPassword });
        setCredPassword('');
      } else {
        setCredHandoff(null);
      }
      notify(
        'ok',
        `Saved login "${res.loginId}" for ${credShop.name}${res.sessionsRevoked ? ` (${res.sessionsRevoked} session(s) revoked)` : ''}.`,
      );
    } catch (err) {
      setCredError(err instanceof Error ? err.message : 'Could not save shop login.');
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeSessions = async () => {
    if (!credShop) return;
    const rt = await ensureSignedIn();
    if (!rt) return;
    setBusy(true);
    setCredError(null);
    try {
      const res = await revokeShopSessions(rt.auth, credShop.id);
      notify('ok', `Revoked ${res.revoked} active session(s) for ${credShop.name}.`);
    } catch (err) {
      setCredError(err instanceof Error ? err.message : 'Could not revoke sessions.');
    } finally {
      setBusy(false);
    }
  };

  const handleCopyCredentials = async () => {
    if (!credHandoff || !credShop) return;
    const text = [
      `PrintMantra Shop Login — ${credShop.name}`,
      `Portal URL: ${SHOP_PORTAL_URL}?view=login`,
      `Login ID: ${credHandoff.loginId}`,
      `Password: ${credHandoff.password}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      notify('ok', 'Copied shop login credentials to clipboard.');
    } catch {
      notify('err', 'Could not copy automatically — select and copy manually.');
    }
  };

  const handleIssueLicense = async (shop: ManagedShop) => {
    const rt = await ensureSignedIn();
    if (!rt) return;
    setBusy(true);
    try {
      const kb = await ensureLocalSigningKey(rt);
      const plan = planMap.get(shop.planCode);
      const issuedAtMs = Date.now();
      const expiresAtMs = Date.parse(`${shop.expiresAtIso}T23:59:59.999Z`);
      const licenseId = `LIC-${todayIso().replace(/-/g, '')}-${shop.slug.slice(0, 6).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;

      const payload: SubscriptionLicensePayload = {
        version: 1,
        licenseId,
        shopId: shop.id,
        shopSlug: shop.slug,
        shopName: shop.name,
        planCode: shop.planCode,
        planName: plan?.name ?? shop.planCode,
        maxCounters: shop.maxCounters,
        maxPrinters: shop.maxPrinters,
        features: plan?.features ?? ['customer_qr'],
        issuedAtMs,
        expiresAtMs,
        graceDays: shop.graceDays,
        issuerKeyId: kb.keyId,
      };

      const { token } = await signLicenseToken(payload, kb);
      await recordShopLicense(rt.auth, shop.id, licenseId, token);
      await navigator.clipboard?.writeText(token).catch(() => {});
      setTab('licenses');
      setVerifyInput(token);
      notify('ok', `Issued offline key ${licenseId} (copied to clipboard).`);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Could not issue license key.');
    } finally {
      setBusy(false);
    }
  };

  const handleSavePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPlan) return;
    const rt = await ensureSignedIn();
    if (!rt) return;
    setBusy(true);
    try {
      await savePlan(rt.auth, editingPlan);
      notify('ok', `Saved plan "${editingPlan.name}".`);
      setEditingPlan(null);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Could not save plan.');
    } finally {
      setBusy(false);
    }
  };

  const handleImportBackup = async (file: File | null) => {
    if (!file) return;
    const rt = await ensureSignedIn();
    if (!rt) return;
    setBusy(true);
    try {
      const parsed = JSON.parse(await file.text()) as { plans?: unknown[]; shops?: unknown[] };
      const res = await importBackupToCloud(rt.auth, parsed);
      notify('ok', `Imported ${res.importedShops} shop(s) and ${res.importedPlans} plan(s).`);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Invalid backup JSON file.');
    } finally {
      setBusy(false);
      if (backupInputRef.current) backupInputRef.current.value = '';
    }
  };

  const handleImportKey = async (file: File | null) => {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as AdminKeyBundle;
      if (!parsed.keyId || !parsed.publicKeySpkiBase64 || !parsed.privateKeyJwk) {
        notify('err', 'Invalid signing key backup file.');
        return;
      }
      saveKeyBundle(parsed);
      setKeyBundle(parsed);
      if (runtime?.auth.currentUser) {
        void savePublicKeyMeta(runtime.auth, parsed.keyId, parsed.publicKeySpkiBase64).catch(() => {});
      }
      notify('ok', `Imported signing key ${parsed.keyId}.`);
    } catch {
      notify('err', 'Could not read key backup file.');
    } finally {
      if (keyInputRef.current) keyInputRef.current.value = '';
    }
  };

  const handleVerify = async () => {
    if (!keyBundle) {
      notify('err', 'Generate or import your signing key first.');
      return;
    }
    const res = await verifyLicenseToken(verifyInput.trim(), keyBundle.publicKeySpkiBase64);
    setVerifyOutput(JSON.stringify(res, null, 2));
  };

  const refreshPairedDevices = async (rt: FirebaseRuntime) => {
    setPhoneLoading(true);
    setPhoneError(null);
    try {
      const res = await listMobileDevices(rt.auth);
      setPairedDevices(res.devices);
    } catch (err) {
      setPhoneError(err instanceof Error ? err.message : 'Could not load paired devices.');
    } finally {
      setPhoneLoading(false);
    }
  };

  const openPhoneModal = async () => {
    setShowPhoneModal(true);
    setPhoneError(null);
    const rt = await ensureSignedIn();
    if (!rt) return;
    await refreshPairedDevices(rt);
  };

  const handleGeneratePairingCode = async () => {
    const rt = await ensureSignedIn();
    if (!rt) return;
    setPhoneLoading(true);
    setPhoneError(null);
    try {
      const res = await createMobilePairingCode(rt.auth);
      setPairingCode(res.code);
      setPairingExpiresMs(Date.parse(res.expiresAtIso) || Date.now() + res.ttlSeconds * 1000);
      notify('ok', 'Generated 5-minute pairing code.');
    } catch (err) {
      setPhoneError(err instanceof Error ? err.message : 'Could not generate pairing code.');
    } finally {
      setPhoneLoading(false);
    }
  };

  const handleCopyPairingCode = async () => {
    if (!pairingCode) return;
    try {
      await navigator.clipboard.writeText(pairingCode);
      notify('ok', `Copied pairing code ${pairingCode}.`);
    } catch {
      notify('err', 'Could not copy automatically — select and copy manually.');
    }
  };

  const handleRevokeDevice = async (device: PairedMobileDevice) => {
    if (!window.confirm(`Disconnect "${device.deviceName}" from live Cloud sync?`)) return;
    const rt = await ensureSignedIn();
    if (!rt) return;
    setPhoneLoading(true);
    setPhoneError(null);
    try {
      await revokeMobileDevice(rt.auth, device.deviceId);
      setPairedDevices((prev) => prev.filter((d) => d.deviceId !== device.deviceId));
      notify('ok', `Disconnected ${device.deviceName}.`);
    } catch (err) {
      setPhoneError(err instanceof Error ? err.message : 'Could not revoke device.');
    } finally {
      setPhoneLoading(false);
    }
  };

  const openRelayModal = async (shop: ManagedShop) => {
    setRelayShop(shop);
    setRelayStatus(null);
    setRelayHandoff(null);
    setRelayError(null);
    const rt = await ensureSignedIn();
    if (!rt) return;
    setRelayLoading(true);
    try {
      const status = await getShopRelayStatus(rt.auth, shop.id);
      setRelayStatus(status);
    } catch (err) {
      setRelayError(err instanceof Error ? err.message : 'Could not load 4G/5G relay status.');
    } finally {
      setRelayLoading(false);
    }
  };

  const closeRelayModal = () => {
    setRelayShop(null);
    setRelayStatus(null);
    setRelayHandoff(null);
    setRelayError(null);
  };

  const handleEnableRelay = async (resetPcKey = false) => {
    if (!relayShop) return;
    const rt = await ensureSignedIn();
    if (!rt) return;
    setRelayLoading(true);
    setRelayError(null);
    try {
      const res = await enableShopRelay(rt.auth, relayShop.id, { resetPcKey });
      setRelayHandoff(res);
      setRelayStatus({
        shopId: res.shopId,
        configured: true,
        enabled: true,
        hasPcKey: res.hasPcKey,
        relayUrl: res.relayUrl,
        customerQrUrl: res.customerQrUrl,
        updatedAtIso: res.updatedAtIso,
        updatedBy: rt.auth.currentUser?.email ?? SUPER_ADMIN_EMAIL,
      });
      notify(
        'ok',
        relayStatus?.configured
          ? `Rotated 4G/5G relay token for ${relayShop.name}.`
          : `Enabled 4G/5G relay for ${relayShop.name}.`,
      );
    } catch (err) {
      setRelayError(err instanceof Error ? err.message : 'Could not enable 4G/5G relay.');
    } finally {
      setRelayLoading(false);
    }
  };

  const handleDisableRelay = async () => {
    if (!relayShop) return;
    if (!window.confirm(`Disable 4G/5G remote relay for "${relayShop.name}" and purge any queued encrypted files?`)) {
      return;
    }
    const rt = await ensureSignedIn();
    if (!rt) return;
    setRelayLoading(true);
    setRelayError(null);
    try {
      const res = await disableShopRelay(rt.auth, relayShop.id);
      setRelayHandoff(null);
      setRelayStatus((prev) =>
        prev
          ? { ...prev, enabled: false, updatedAtIso: res.updatedAtIso }
          : null,
      );
      notify(
        'ok',
        `Disabled 4G/5G relay for ${relayShop.name}${res.purgedEnvelopes ? ` (${res.purgedEnvelopes} queued purged)` : ''}.`,
      );
    } catch (err) {
      setRelayError(err instanceof Error ? err.message : 'Could not disable 4G/5G relay.');
    } finally {
      setRelayLoading(false);
    }
  };

  const handleCopyRelayText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify('ok', `Copied ${label}.`);
    } catch {
      notify('err', 'Could not copy automatically — select and copy manually.');
    }
  };

  // ---------- Signed-Out Executive Auth Gate ----------
  if (!user) {
    return (
      <div className="auth-page">
        <div className="auth-split">
          <div className="auth-main">
            <div className="auth-brand">
              <PrintSetuLogo size={34} />
              <span>
                Print<span>Setu</span>
              </span>
            </div>

            <div>
              <h1 className="auth-heading">Super Admin Console</h1>
              <p className="auth-copy" style={{ marginTop: 8 }}>
                Private cloud console for managing PrintMantra shops, subscription plans, shop logins &amp; passwords, and offline license keys.
              </p>
            </div>

            <div className="auth-lock-pill">
              <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2}>
                <rect x="3" y="11" width="18" height="11" rx="2" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
              </svg>
              Authorized only: <strong>{SUPER_ADMIN_EMAIL}</strong>
            </div>

            {initError && (
              <div className="alert alert-err" role="alert">
                {initError}
              </div>
            )}

            {accessDeniedError && (
              <div className="alert alert-err" role="alert">
                {accessDeniedError}
              </div>
            )}

            {(isEmbedded || popupBlocked) && (
              <div className="alert alert-warn" role="alert">
                Google Sign-In popups may be blocked inside embedded previews.{' '}
                <a href={standaloneUrl} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 700, color: 'inherit' }}>
                  Open in Browser to Sign In
                </a>
              </div>
            )}

            {toast && (
              <div className={`alert ${toast.kind === 'ok' ? 'alert-ok' : 'alert-err'}`} role="status">
                {toast.text}
              </div>
            )}

            <button
              type="button"
              className="btn btn-primary google-btn"
              disabled={!authReady || busy}
              onClick={() => void handleSignInClick()}
            >
              {authReady ? 'Continue with Google' : 'Loading console…'}
            </button>
          </div>

          <aside className="auth-side">
            <div>
              <span className="auth-side-kicker">Founder Control Plane</span>
              <h2>Every shop, plan, and login — under one roof.</h2>
            </div>

            <ul className="auth-feature-list">
              <li>
                <span className="auth-feature-dot" aria-hidden="true" />
                <span>Real-time Firestore sync across laptop and phone with strict 3-layer email allowlist enforcement.</span>
              </li>
              <li>
                <span className="auth-feature-dot" aria-hidden="true" />
                <span>Create, reset, enable/disable, and revoke shop portal logins with salted <code>scrypt</code> password hashing.</span>
              </li>
              <li>
                <span className="auth-feature-dot" aria-hidden="true" />
                <span>One-click +30d / +90d / +1yr renewals, suspensions, MRR breakdown, and expiring-soon alerts.</span>
              </li>
              <li>
                <span className="auth-feature-dot" aria-hidden="true" />
                <span>Browser-local ECDSA P-256 signing for tamper-proof offline <code>PSETU1.</code> Windows license keys.</span>
              </li>
            </ul>

            <div className="auth-side-foot">
              PrintMantra Cloud • Secured in asia-east1 • Zero customer files stored
            </div>
          </aside>
        </div>
      </div>
    );
  }

  // ---------- Signed-In SaaS Console ----------
  const navItems: Array<{ id: TabId; label: string; shortLabel: string; count?: number }> = [
    { id: 'overview', label: 'Overview', shortLabel: 'Overview' },
    { id: 'shops', label: 'Shops', shortLabel: 'Shops', count: shops.length },
    { id: 'plans', label: 'Plans', shortLabel: 'Plans', count: plans.length },
    { id: 'licenses', label: 'Offline Licenses', shortLabel: 'Keys' },
    { id: 'backup', label: 'Backup & Audit', shortLabel: 'Audit', count: auditLog.length },
  ];

  const meta = PAGE_META[tab];

  return (
    <div className="console-layout">
      <aside className="sidebar" aria-label="Primary sidebar navigation">
        <div className="sidebar-top-row">
          <div className="sidebar-brand">
            <PrintSetuLogo size={34} />
            <div>
              <div className="sidebar-brand-title">PrintMantra</div>
              <div className="sidebar-brand-role">Super Admin</div>
            </div>
          </div>
          <div className="mobile-admin-actions">
            <div className="admin-avatar admin-avatar-sm" title={user.email ?? 'Super Admin'}>
              {getInitials(user.displayName ?? user.email ?? 'Admin')}
            </div>
            <button
              type="button"
              className="mobile-signout-btn"
              onClick={() => void handleSignOutClick()}
              aria-label="Sign out"
              title="Sign out"
            >
              <SmallIcon d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" size={16} />
            </button>
          </div>
        </div>

        <nav className="side-nav" role="tablist" aria-label="Admin sections">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={`side-nav-btn ${tab === item.id ? 'active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              <span className="nav-icon-wrap">
                <NavIcon id={item.id} />
                {typeof item.count === 'number' && <span className="nav-mobile-badge">{item.count}</span>}
              </span>
              <span className="nav-label-full">{item.label}</span>
              <span className="nav-label-short">{item.shortLabel}</span>
              {typeof item.count === 'number' && <span className="side-count">{item.count}</span>}
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="admin-profile">
            <div className="admin-avatar">{getInitials(user.displayName ?? user.email ?? 'Admin')}</div>
            <div className="admin-profile-meta">
              <div className="admin-profile-name">{user.displayName ?? 'Super Admin'}</div>
              <div className="admin-profile-email">{user.email}</div>
            </div>
          </div>

          {keyBundle && <div className="sidebar-key-pill">Signing Key: {keyBundle.keyId}</div>}

          <button type="button" className="sidebar-signout" onClick={() => void handleSignOutClick()}>
            Sign out
          </button>
        </div>
      </aside>

      <div className="console-main">
        <header className="console-topbar">
          <div>
            <h1 className="console-title">{meta.title}</h1>
            <p className="console-subtitle">{meta.subtitle}</p>
          </div>
          <div className="topbar-actions">
            <button type="button" className="btn btn-secondary" onClick={() => void openPhoneModal()}>
              <SmallIcon d="M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM12 18h.01" size={14} />
              <span>Phone</span>
            </button>
            {shops.length > 0 && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() =>
                  downloadTextFile(
                    generateShopsCsv(shops, plans),
                    `printsetu-shops-${todayIso()}.csv`,
                    'text/csv;charset=utf-8',
                  )
                }
              >
                <SmallIcon d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" size={14} />
                <span>CSV</span>
              </button>
            )}
            <button type="button" className="btn btn-primary" disabled={busy} onClick={openNewShopForm}>
              <SmallIcon d="M12 5v14M5 12h14" size={14} />
              <span>Add Shop</span>
            </button>
          </div>
        </header>

        {toast && (
          <div className={`alert toast-float ${toast.kind === 'ok' ? 'alert-ok' : 'alert-err'}`} role="status">
            {toast.text}
          </div>
        )}

        <main className="console-body">
          {/* KPI Strip (visible on Overview and Shops) */}
          {(tab === 'overview' || tab === 'shops') && (
            <section className="kpi-grid" aria-label="Subscription KPIs">
              <div className="kpi-card kpi-accent">
                <div className="kpi-head">
                  <span className="kpi-label">Estimated MRR</span>
                  <span className="kpi-icon"><SmallIcon d="M6 4h12M6 9h12M6 13l8.5 8M6 13h3a4 4 0 0 0 0-8" size={15} /></span>
                </div>
                <span className="kpi-value tabular">{formatInr(stats.estimatedMrrInr)}</span>
                <span className="kpi-meta">Active &amp; expiring plans</span>
              </div>
              <div className="kpi-card">
                <div className="kpi-head">
                  <span className="kpi-label">Total Shops</span>
                  <span className="kpi-icon"><SmallIcon d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" size={14} /></span>
                </div>
                <span className="kpi-value tabular">{stats.total}</span>
                <span className="kpi-meta">{plans.length} plans</span>
              </div>
              <div className="kpi-card kpi-ok">
                <div className="kpi-head">
                  <span className="kpi-label">Active</span>
                  <span className="kpi-icon"><SmallIcon d="M22 11.08V12a10 10 0 1 1-5.93-9.14M22 4L12 14.01l-3-3" size={14} /></span>
                </div>
                <span className="kpi-value tabular">{stats.active}</span>
                <span className="kpi-meta">&gt; 7 days left</span>
              </div>
              <div className="kpi-card kpi-warn">
                <div className="kpi-head">
                  <span className="kpi-label">Expiring ≤ 7d</span>
                  <span className="kpi-icon"><SmallIcon d="M12 6v6l4 2M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z" size={14} /></span>
                </div>
                <span className="kpi-value tabular">{stats.expiringSoon}</span>
                <span className="kpi-meta">Follow up soon</span>
              </div>
              <div className="kpi-card kpi-danger">
                <div className="kpi-head">
                  <span className="kpi-label">Needs Attention</span>
                  <span className="kpi-icon"><SmallIcon d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0zM12 9v4M12 17h.01" size={14} /></span>
                </div>
                <span className="kpi-value tabular">{stats.grace + stats.expired + stats.suspended}</span>
                <span className="kpi-meta">
                  {stats.grace} grace • {stats.expired} exp. • {stats.suspended} susp.
                </span>
              </div>
            </section>
          )}

          {/* ---------- TAB: OVERVIEW ---------- */}
          {tab === 'overview' && (
            <div className="overview-grid">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                <section className="card">
                  <div className="card-head">
                    <div>
                      <h2 className="card-title">Shops Needing Attention</h2>
                      <p className="muted">Expiring, grace period, expired, or suspended.</p>
                    </div>
                    <button type="button" className="btn btn-secondary btn-compact" onClick={() => setTab('shops')}>
                      Manage All →
                    </button>
                  </div>

                  {attentionShops.length === 0 ? (
                    <div className="empty-state">
                      <span className="empty-icon">
                        <SmallIcon d="M22 11.08V12a10 10 0 1 1-5.93-9.14M22 4L12 14.01l-3-3" size={20} />
                      </span>
                      <strong>{shops.length === 0 ? 'Add your first print shop' : 'All shops are healthy'}</strong>
                      <p className="muted">
                        {shops.length === 0
                          ? 'Create a shop record to assign a plan, expiry date, and portal login.'
                          : 'No renewals, grace periods, or suspensions need action.'}
                      </p>
                      {shops.length === 0 && (
                        <button type="button" className="btn btn-primary" onClick={openNewShopForm}>
                          + Add Your First Shop
                        </button>
                      )}
                    </div>
                  ) : (
                    <>
                      <div className="table-wrap desktop-only-table">
                        <table className="data-table">
                          <thead>
                            <tr>
                              <th>Shop</th>
                              <th>Status</th>
                              <th>Expiry</th>
                              <th>Quick Action</th>
                            </tr>
                          </thead>
                          <tbody>
                            {attentionShops.slice(0, 6).map((shop) => {
                              const st = getShopStatus(shop);
                              const days = getDaysRemaining(shop.expiresAtIso);
                              return (
                                <tr key={shop.id}>
                                  <td>
                                    <strong>{shop.name}</strong>
                                    <div className="sub">{shop.city || shop.ownerName || shop.slug}</div>
                                  </td>
                                  <td>
                                    <span className={`pill pill-${st}`}>{STATUS_LABELS[st]}</span>
                                  </td>
                                  <td className="tabular">
                                    <div>{shop.expiresAtIso}</div>
                                    <div className="sub">{days >= 0 ? `${days}d left` : `${Math.abs(days)}d overdue`}</div>
                                  </td>
                                  <td>
                                    <div className="action-row">
                                      <button type="button" className="mini-btn primary" disabled={busy} onClick={() => void handleExtend(shop, 30)}>
                                        +30d
                                      </button>
                                      {(() => {
                                        const msg = buildRenewalReminderMessage(shop, planMap.get(shop.planCode));
                                        const waUrl = buildWhatsAppUrl(shop.phone, msg);
                                        return (
                                          <>
                                            {waUrl && (
                                              <a
                                                href={waUrl}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="mini-btn"
                                              >
                                                WhatsApp
                                              </a>
                                            )}
                                            <button
                                              type="button"
                                              className="mini-btn"
                                              onClick={() => {
                                                void navigator.clipboard?.writeText(msg)
                                                  .then(() => notify('ok', `Copied renewal reminder for ${shop.name}.`))
                                                  .catch(() => notify('err', 'Could not copy reminder message.'));
                                              }}
                                            >
                                              Remind
                                            </button>
                                          </>
                                        );
                                      })()}
                                      {shop.suspended && (
                                        <button type="button" className="mini-btn" disabled={busy} onClick={() => void handleToggleSuspend(shop)}>
                                          Activate
                                        </button>
                                      )}
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      <div className="mobile-card-list">
                        {attentionShops.slice(0, 6).map((shop) => {
                          const st = getShopStatus(shop);
                          const days = getDaysRemaining(shop.expiresAtIso);
                          const msg = buildRenewalReminderMessage(shop, planMap.get(shop.planCode));
                          const waUrl = buildWhatsAppUrl(shop.phone, msg);
                          return (
                            <article className="m-card" key={`m-att-${shop.id}`}>
                              <div className="m-card-head">
                                <div>
                                  <strong>{shop.name}</strong>
                                  <div className="sub">{shop.city || shop.ownerName || shop.slug}</div>
                                </div>
                                <span className={`pill pill-${st}`}>{STATUS_LABELS[st]}</span>
                              </div>
                              <div className="m-card-meta tabular">
                                <span>Expiry: <strong>{shop.expiresAtIso}</strong></span>
                                <span>{days >= 0 ? `${days}d left` : `${Math.abs(days)}d overdue`}</span>
                              </div>
                              <div className="m-card-actions">
                                <button type="button" className="mini-btn primary" disabled={busy} onClick={() => void handleExtend(shop, 30)}>
                                  +30d
                                </button>
                                {waUrl && (
                                  <a href={waUrl} target="_blank" rel="noopener noreferrer" className="mini-btn">
                                    WhatsApp
                                  </a>
                                )}
                                <button
                                  type="button"
                                  className="mini-btn"
                                  onClick={() => {
                                    void navigator.clipboard?.writeText(msg)
                                      .then(() => notify('ok', `Copied renewal reminder for ${shop.name}.`))
                                      .catch(() => notify('err', 'Could not copy reminder message.'));
                                  }}
                                >
                                  Remind
                                </button>
                                {shop.suspended && (
                                  <button type="button" className="mini-btn" disabled={busy} onClick={() => void handleToggleSuspend(shop)}>
                                    Activate
                                  </button>
                                )}
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </>
                  )}
                </section>

                <section className="card">
                  <div className="card-head">
                    <div>
                      <h2 className="card-title">Recent Activity</h2>
                      <p className="muted">Latest shop, login, and license events.</p>
                    </div>
                    <button type="button" className="btn btn-secondary btn-compact" onClick={() => setTab('backup')}>
                      Audit Log →
                    </button>
                  </div>

                  {auditLog.length === 0 ? (
                    <p className="muted">No activity recorded yet.</p>
                  ) : (
                    <ul className="activity-list">
                      {auditLog.slice(0, 6).map((entry) => (
                        <li key={entry.id} className="activity-item">
                          <span className="activity-dot" aria-hidden="true" />
                          <div className="activity-content">
                            <div className="activity-top">
                              <strong>{entry.target}</strong>
                              <span className="mono activity-time">
                                {formatIstTimestamp(entry.timestampIso)}
                              </span>
                            </div>
                            <div className="activity-meta">
                              <span className="login-chip">{entry.action}</span>
                              <span className="sub">{entry.details}</span>
                            </div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                <section className="card">
                  <div className="card-head">
                    <h2 className="card-title">Plan Distribution</h2>
                  </div>
                  <div className="mix-list">
                    {planMix.map(({ plan, count, pct }) => (
                      <div key={plan.code} className="mix-row">
                        <div className="mix-row-head">
                          <span>{plan.name}</span>
                          <span className="tabular sub">
                            {count} • {pct}%
                          </span>
                        </div>
                        <div className="mix-track">
                          <div className="mix-fill" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    ))}
                    {planMix.length === 0 && <p className="muted">No plans configured yet.</p>}
                  </div>
                </section>

                <section className="card">
                  <div className="card-head">
                    <h2 className="card-title">Quick Shortcuts</h2>
                  </div>
                  <div className="shortcut-grid">
                    <button type="button" className="shortcut-tile primary" onClick={openNewShopForm}>
                      <SmallIcon d="M12 5v14M5 12h14" size={16} />
                      <span>Add Shop</span>
                    </button>
                    <button type="button" className="shortcut-tile" onClick={() => void openPhoneModal()}>
                      <SmallIcon d="M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM12 18h.01" size={16} />
                      <span>Connect App</span>
                    </button>
                    <button type="button" className="shortcut-tile" onClick={() => setTab('plans')}>
                      <SmallIcon d="M2 5h20v14H2zM2 10h20" size={16} />
                      <span>Edit Plans</span>
                    </button>
                    <a
                      href={`${SHOP_PORTAL_URL}?view=login`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="shortcut-tile"
                    >
                      <SmallIcon d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14L21 3" size={16} />
                      <span>Shop Portal</span>
                    </a>
                  </div>
                </section>
              </div>
            </div>
          )}

          {/* ---------- TAB: SHOPS ---------- */}
          {tab === 'shops' && (
            <section className="card">
              <div className="toolbar">
                <input
                  type="search"
                  className="input"
                  placeholder="Search shop name, owner, phone, city, or login ID…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <select
                  className="input"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as 'all' | ShopEffectiveStatus)}
                >
                  <option value="all">All statuses</option>
                  <option value="active">Active</option>
                  <option value="expiring_soon">Expiring soon</option>
                  <option value="grace_period">Grace period</option>
                  <option value="expired">Expired</option>
                  <option value="suspended">Suspended</option>
                </select>
                <select className="input" value={planFilter} onChange={(e) => setPlanFilter(e.target.value)}>
                  <option value="all">All plans</option>
                  {plans.map((p) => (
                    <option key={p.code} value={p.code}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <button type="button" className="btn btn-secondary" onClick={() => { setSearch(''); setStatusFilter('all'); setPlanFilter('all'); }}>
                  Reset
                </button>
              </div>

              {filteredShops.length === 0 ? (
                <div className="empty-state">
                  <strong>No matching shops</strong>
                  <p className="muted">
                    {shops.length === 0
                      ? 'Add your first shop or import a backup JSON from Backup & Audit.'
                      : 'Try clearing your search or status filter.'}
                  </p>
                  {shops.length === 0 && (
                    <button type="button" className="btn btn-primary" onClick={openNewShopForm}>
                      + Add Shop
                    </button>
                  )}
                </div>
              ) : (
                <>
                  <div className="table-wrap desktop-only-table">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Shop</th>
                          <th>Plan</th>
                          <th>Status</th>
                          <th>Expiry</th>
                          <th>Limits</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredShops.map((shop) => {
                          const st = getShopStatus(shop);
                          const days = getDaysRemaining(shop.expiresAtIso);
                          const plan = planMap.get(shop.planCode);
                          const statusUrl = `/api/v1/public/license-status?shopId=${encodeURIComponent(shop.id)}`;
                          return (
                            <tr key={shop.id}>
                              <td>
                                <div className="shop-cell">
                                  <div className="shop-avatar">{getInitials(shop.name)}</div>
                                  <div>
                                    <strong>{shop.name}</strong>
                                    <div className="sub">
                                      {shop.ownerName || '—'}
                                      {shop.phone ? ` • ${shop.phone}` : ''}
                                      {shop.city ? ` • ${shop.city}` : ''}
                                    </div>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4, alignItems: 'center' }}>
                                      {shop.loginId ? (
                                        <span className={`login-chip ${shop.loginEnabled === false ? 'off' : 'on'}`}>
                                          Login: {shop.loginId}{shop.loginEnabled === false ? ' (off)' : ''}
                                        </span>
                                      ) : (
                                        <span className="login-chip">No login</span>
                                      )}
                                      {shop.relayEnabled && (
                                        <span className="login-chip on">4G/5G Relay</span>
                                      )}
                                      <a href={statusUrl} target="_blank" rel="noopener noreferrer" className="mono sub" style={{ fontSize: 11 }}>
                                        status API
                                      </a>
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td>
                                <strong>{plan?.name ?? shop.planCode}</strong>
                                <div className="sub tabular">{formatInr(plan?.priceMonthlyInr ?? 0)}/mo</div>
                              </td>
                              <td>
                                <span className={`pill pill-${st}`}>{STATUS_LABELS[st]}</span>
                              </td>
                              <td className="tabular">
                                <div><strong>{shop.expiresAtIso}</strong></div>
                                <div className="sub">{days >= 0 ? `${days}d left` : `${Math.abs(days)}d overdue`}</div>
                              </td>
                              <td className="tabular sub">
                                {shop.maxCounters} ctr • {shop.maxPrinters} prt
                              </td>
                              <td>
                                <div className="action-row">
                                  <button type="button" className="mini-btn primary" disabled={busy} onClick={() => openCredModal(shop)}>
                                    Login
                                  </button>
                                  <button type="button" className="mini-btn" disabled={busy} onClick={() => void openRelayModal(shop)}>
                                    4G/5G
                                  </button>
                                  {(() => {
                                    const msg = buildRenewalReminderMessage(shop, plan);
                                    const waUrl = buildWhatsAppUrl(shop.phone, msg);
                                    return waUrl ? (
                                      <a href={waUrl} target="_blank" rel="noopener noreferrer" className="mini-btn">
                                        WhatsApp
                                      </a>
                                    ) : (
                                      <button
                                        type="button"
                                        className="mini-btn"
                                        onClick={() => {
                                          void navigator.clipboard?.writeText(msg)
                                            .then(() => notify('ok', `Copied renewal reminder for ${shop.name}.`))
                                            .catch(() => notify('err', 'Could not copy reminder message.'));
                                        }}
                                      >
                                        Remind
                                      </button>
                                    );
                                  })()}
                                  <button type="button" className="mini-btn" disabled={busy} onClick={() => void handleExtend(shop, 30)}>
                                    +30d
                                  </button>
                                  <button type="button" className="mini-btn" disabled={busy} onClick={() => void handleExtend(shop, 90)}>
                                    +90d
                                  </button>
                                  <button type="button" className="mini-btn" disabled={busy} onClick={() => void handleExtend(shop, 365)}>
                                    +1yr
                                  </button>
                                  <button type="button" className="mini-btn" disabled={busy} onClick={() => void handleIssueLicense(shop)}>
                                    Key
                                  </button>
                                  <button type="button" className="mini-btn" onClick={() => openEditShopForm(shop)}>
                                    Edit
                                  </button>
                                  <button type="button" className="mini-btn" disabled={busy} onClick={() => void handleToggleSuspend(shop)}>
                                    {shop.suspended ? 'Activate' : 'Suspend'}
                                  </button>
                                  <button type="button" className="mini-btn danger" disabled={busy} onClick={() => void handleDeleteShop(shop)}>
                                    Del
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  <div className="mobile-card-list">
                    {filteredShops.map((shop) => {
                      const st = getShopStatus(shop);
                      const days = getDaysRemaining(shop.expiresAtIso);
                      const plan = planMap.get(shop.planCode);
                      const statusUrl = `/api/v1/public/license-status?shopId=${encodeURIComponent(shop.id)}`;
                      const msg = buildRenewalReminderMessage(shop, plan);
                      const waUrl = buildWhatsAppUrl(shop.phone, msg);
                      return (
                        <article className="m-card" key={`m-shop-${shop.id}`}>
                          <div className="m-card-head">
                            <div className="shop-cell">
                              <div className="shop-avatar">{getInitials(shop.name)}</div>
                              <div style={{ minWidth: 0 }}>
                                <strong className="m-card-title">{shop.name}</strong>
                                <div className="sub">
                                  {shop.ownerName || '—'}
                                  {shop.city ? ` • ${shop.city}` : ''}
                                </div>
                              </div>
                            </div>
                            <span className={`pill pill-${st}`}>{STATUS_LABELS[st]}</span>
                          </div>

                          <div className="m-card-chips">
                            {shop.loginId ? (
                              <span className={`login-chip ${shop.loginEnabled === false ? 'off' : 'on'}`}>
                                {shop.loginId}{shop.loginEnabled === false ? ' (off)' : ''}
                              </span>
                            ) : (
                              <span className="login-chip">No login</span>
                            )}
                            {shop.relayEnabled && <span className="login-chip on">4G/5G Relay</span>}
                            <a href={statusUrl} target="_blank" rel="noopener noreferrer" className="login-chip mono">
                              API
                            </a>
                          </div>

                          <div className="m-card-stats tabular">
                            <div>
                              <span>Plan</span>
                              <strong>{plan?.name ?? shop.planCode} ({formatInr(plan?.priceMonthlyInr ?? 0)}/mo)</strong>
                            </div>
                            <div>
                              <span>Expiry</span>
                              <strong>{shop.expiresAtIso} ({days >= 0 ? `${days}d` : `-${Math.abs(days)}d`})</strong>
                            </div>
                            <div>
                              <span>Limits</span>
                              <strong>{shop.maxCounters} ctr • {shop.maxPrinters} prt</strong>
                            </div>
                          </div>

                          <div className="m-card-actions">
                            <button type="button" className="mini-btn primary" disabled={busy} onClick={() => openCredModal(shop)}>
                              Login
                            </button>
                            <button type="button" className="mini-btn" disabled={busy} onClick={() => void openRelayModal(shop)}>
                              4G/5G
                            </button>
                            {waUrl ? (
                              <a href={waUrl} target="_blank" rel="noopener noreferrer" className="mini-btn">
                                WhatsApp
                              </a>
                            ) : (
                              <button
                                type="button"
                                className="mini-btn"
                                onClick={() => {
                                  void navigator.clipboard?.writeText(msg)
                                    .then(() => notify('ok', `Copied renewal reminder for ${shop.name}.`))
                                    .catch(() => notify('err', 'Could not copy reminder message.'));
                                }}
                              >
                                Remind
                              </button>
                            )}
                            <button type="button" className="mini-btn" disabled={busy} onClick={() => void handleExtend(shop, 30)}>
                              +30d
                            </button>
                            <button type="button" className="mini-btn" disabled={busy} onClick={() => void handleExtend(shop, 90)}>
                              +90d
                            </button>
                            <button type="button" className="mini-btn" disabled={busy} onClick={() => void handleExtend(shop, 365)}>
                              +1yr
                            </button>
                            <button type="button" className="mini-btn" disabled={busy} onClick={() => void handleIssueLicense(shop)}>
                              Key
                            </button>
                            <button type="button" className="mini-btn" onClick={() => openEditShopForm(shop)}>
                              Edit
                            </button>
                            <button type="button" className="mini-btn" disabled={busy} onClick={() => void handleToggleSuspend(shop)}>
                              {shop.suspended ? 'Activate' : 'Suspend'}
                            </button>
                            <button type="button" className="mini-btn danger" disabled={busy} onClick={() => void handleDeleteShop(shop)}>
                              Del
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </>
              )}
            </section>
          )}

          {/* ---------- TAB: PLANS ---------- */}
          {tab === 'plans' && (
            <section className="card">
              <div className="card-head">
                <div>
                  <h2 className="card-title">INR Subscription Plans</h2>
                  <p className="muted">Changes reflect immediately for new renewals and shop status checks.</p>
                </div>
              </div>

              <div className="plan-grid">
                {plans.map((plan) => (
                  <article key={plan.code} className={`plan-card ${plan.code === 'pro' ? 'plan-card-featured' : ''}`}>
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                        <strong style={{ fontSize: 16 }}>{plan.name}</strong>
                        <span className="login-chip mono">{plan.code}</span>
                      </div>
                      <div className="plan-price tabular" style={{ marginTop: 6 }}>
                        {formatInr(plan.priceMonthlyInr)}
                        <span className="sub" style={{ fontWeight: 500 }}> / mo</span>
                      </div>
                    </div>
                    <p className="muted">{plan.description}</p>
                    <div className="sub tabular">
                      <strong>{plan.durationDays}d</strong> duration • <strong>{plan.graceDays}d</strong> grace •{' '}
                      <strong>{plan.maxCounters}</strong> ctr • <strong>{plan.maxPrinters}</strong> prt
                    </div>
                    <div className="feat-list">
                      {plan.features.map((f) => (
                        <span key={f} className="feat-chip">{f}</span>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ marginTop: 'auto' }}
                      onClick={() => setEditingPlan({ ...plan, features: [...plan.features] })}
                    >
                      Edit Plan
                    </button>
                  </article>
                ))}
              </div>
            </section>
          )}

          {/* ---------- TAB: OFFLINE LICENSES ---------- */}
          {tab === 'licenses' && (
            <div className="two-col">
              <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div>
                  <h2 className="card-title">ECDSA P-256 Signing Key</h2>
                  <p className="muted" style={{ marginTop: 4 }}>
                    Private signing keys stay strictly inside this browser and are never uploaded to Cloud Run or Firestore.
                  </p>
                </div>

                <div className={`alert ${keyBundle ? 'alert-ok' : 'alert-warn'}`}>
                  {keyBundle ? `Active key ready: ${keyBundle.keyId}` : 'No signing key found in this browser yet.'}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void ensureLocalSigningKey(runtime).then((kb) => notify('ok', `Signing key ready: ${kb.keyId}`))}
                  >
                    {keyBundle ? 'Signing Key Ready' : 'Generate Signing Key'}
                  </button>
                  {keyBundle && (
                    <>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => {
                          downloadTextFile(
                            JSON.stringify(keyBundle, null, 2),
                            `printsetu-signing-key-${keyBundle.keyId}.secret.json`,
                            'application/json',
                          );
                          notify('ok', 'Exported private key backup — keep it strictly secret!');
                        }}
                      >
                        Export Private Key Backup
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => {
                          void navigator.clipboard?.writeText(keyBundle.publicKeySpkiBase64);
                          notify('ok', 'Copied public verification key (SPKI base64).');
                        }}
                      >
                        Copy Public Verification Key
                      </button>
                    </>
                  )}
                  <label htmlFor="import-key-input" className="btn btn-secondary" style={{ cursor: 'pointer' }}>
                    Import Key Backup JSON
                    <input
                      ref={keyInputRef}
                      id="import-key-input"
                      type="file"
                      accept=".json"
                      hidden
                      onChange={(e) => void handleImportKey(e.target.files?.[0] ?? null)}
                    />
                  </label>
                </div>
              </section>

              <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div>
                  <h2 className="card-title">Verify PSETU1 Token</h2>
                  <p className="muted" style={{ marginTop: 4 }}>
                    Paste any issued token to verify its signature, expiry, and feature payload offline.
                  </p>
                </div>
                <label className="field">
                  <span>License Token</span>
                  <textarea
                    className="input mono"
                    rows={4}
                    placeholder="PSETU1.xxx.yyy"
                    value={verifyInput}
                    onChange={(e) => setVerifyInput(e.target.value)}
                  />
                </label>
                <button type="button" className="btn btn-primary" onClick={() => void handleVerify()}>
                  Verify Token
                </button>
                {verifyOutput && <pre className="code-box mono">{verifyOutput}</pre>}
              </section>
            </div>
          )}

          {/* ---------- TAB: BACKUP & AUDIT ---------- */}
          {tab === 'backup' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <section className="card">
                <div className="card-head">
                  <div>
                    <h2 className="card-title">Backups &amp; Migration</h2>
                    <p className="muted">All data syncs automatically to Firestore. Export snapshots or import legacy JSON backups here.</p>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => {
                      downloadTextFile(
                        JSON.stringify({ version: 1, exportedAtIso: new Date().toISOString(), plans, shops, auditLog }, null, 2),
                        `printsetu-cloud-backup-${todayIso()}.json`,
                        'application/json',
                      );
                      notify('ok', 'Exported JSON backup.');
                    }}
                  >
                    Export JSON Backup
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() =>
                      downloadTextFile(
                        generateShopsCsv(shops, plans),
                        `printsetu-shops-${todayIso()}.csv`,
                        'text/csv;charset=utf-8',
                      )
                    }
                  >
                    Export CSV
                  </button>
                  <label htmlFor="import-backup-input" className="btn btn-primary" style={{ cursor: 'pointer' }}>
                    Import Local Backup JSON
                    <input
                      ref={backupInputRef}
                      id="import-backup-input"
                      type="file"
                      accept=".json"
                      hidden
                      onChange={(e) => void handleImportBackup(e.target.files?.[0] ?? null)}
                    />
                  </label>
                </div>
              </section>

              <section className="card">
                <div className="card-head">
                  <div>
                    <h2 className="card-title">Audit Log ({auditLog.length})</h2>
                    <p className="muted">Immutable server-side record of every administrative action.</p>
                  </div>
                </div>
                {auditLog.length === 0 ? (
                  <p className="muted">No audit entries yet.</p>
                ) : (
                  <>
                    <div className="table-wrap desktop-only-table">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Time (IST)</th>
                            <th>Action</th>
                            <th>Target</th>
                            <th>Details</th>
                          </tr>
                        </thead>
                        <tbody>
                          {auditLog.map((entry) => (
                            <tr key={entry.id}>
                              <td className="mono sub">{formatIstTimestamp(entry.timestampIso, true)}</td>
                              <td>
                                <span className="login-chip mono">{entry.action}</span>
                              </td>
                              <td><strong>{entry.target}</strong></td>
                              <td className="sub">{entry.details}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <ul className="activity-list mobile-card-list">
                      {auditLog.map((entry) => (
                        <li key={`m-audit-${entry.id}`} className="activity-item">
                          <span className="activity-dot" aria-hidden="true" />
                          <div className="activity-content">
                            <div className="activity-top">
                              <strong>{entry.target}</strong>
                              <span className="mono activity-time">{formatIstTimestamp(entry.timestampIso, true)}</span>
                            </div>
                            <div className="activity-meta">
                              <span className="login-chip mono">{entry.action}</span>
                              <span className="sub">{entry.details}</span>
                            </div>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </section>
            </div>
          )}
        </main>
      </div>

      {/* ---------- MODAL: ADD / EDIT SHOP ---------- */}
      {showShopForm && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="shop-modal-title">
          <div className="card modal-card">
            <div className="modal-head">
              <div>
                <h2 id="shop-modal-title" className="card-title">
                  {editingShop ? `Edit ${editingShop.name}` : 'Add New Print Shop'}
                </h2>
                <p className="muted">Configure shop profile, subscription plan, expiry date, and limits.</p>
              </div>
              <button type="button" className="btn btn-secondary" onClick={() => setShowShopForm(false)}>
                Close
              </button>
            </div>

            <form onSubmit={(e) => void handleSaveShop(e)} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="form-grid">
                <label className="field">
                  <span>Shop Name *</span>
                  <input required value={shopName} onChange={(e) => setShopName(e.target.value)} />
                </label>
                <label className="field">
                  <span>Slug (optional)</span>
                  <input placeholder="auto-generated" value={shopSlug} onChange={(e) => setShopSlug(e.target.value)} />
                </label>
                <label className="field">
                  <span>Owner Name</span>
                  <input value={shopOwner} onChange={(e) => setShopOwner(e.target.value)} />
                </label>
                <label className="field">
                  <span>Phone</span>
                  <input value={shopPhone} onChange={(e) => setShopPhone(e.target.value)} />
                </label>
                <label className="field">
                  <span>Email</span>
                  <input type="email" value={shopEmail} onChange={(e) => setShopEmail(e.target.value)} />
                </label>
                <label className="field">
                  <span>City</span>
                  <input value={shopCity} onChange={(e) => setShopCity(e.target.value)} />
                </label>
                <label className="field">
                  <span>Plan</span>
                  <select
                    value={shopPlanCode}
                    onChange={(e) => {
                      const code = e.target.value;
                      setShopPlanCode(code);
                      const p = planMap.get(code);
                      if (p && !editingShop) {
                        setShopGrace(p.graceDays);
                        setShopCounters(p.maxCounters);
                        setShopPrinters(p.maxPrinters);
                        setShopExpires(addDaysIso(p.durationDays));
                      }
                    }}
                  >
                    {plans.map((p) => (
                      <option key={p.code} value={p.code}>
                        {p.name} ({formatInr(p.priceMonthlyInr)}/mo)
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Expiry Date</span>
                  <input type="date" required value={shopExpires} onChange={(e) => setShopExpires(e.target.value)} />
                </label>
                <label className="field">
                  <span>Grace Days</span>
                  <input type="number" min={0} max={90} value={shopGrace} onChange={(e) => setShopGrace(Number(e.target.value))} />
                </label>
                <label className="field">
                  <span>Max Counters</span>
                  <input type="number" min={1} max={100} value={shopCounters} onChange={(e) => setShopCounters(Number(e.target.value))} />
                </label>
                <label className="field">
                  <span>Max Printers</span>
                  <input type="number" min={1} max={200} value={shopPrinters} onChange={(e) => setShopPrinters(Number(e.target.value))} />
                </label>
              </div>
              <label className="field">
                <span>Internal Notes</span>
                <input value={shopNotes} onChange={(e) => setShopNotes(e.target.value)} />
              </label>

              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setShowShopForm(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  {editingShop ? 'Save Changes' : 'Create Shop'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ---------- MODAL: EDIT PLAN ---------- */}
      {editingPlan && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="plan-modal-title">
          <div className="card modal-card">
            <div className="modal-head">
              <div>
                <h2 id="plan-modal-title" className="card-title">Edit Plan: {editingPlan.name}</h2>
                <p className="muted">Code: <code>{editingPlan.code}</code></p>
              </div>
              <button type="button" className="btn btn-secondary" onClick={() => setEditingPlan(null)}>
                Close
              </button>
            </div>

            <form onSubmit={(e) => void handleSavePlan(e)} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="form-grid">
                <label className="field">
                  <span>Plan Name</span>
                  <input required value={editingPlan.name} onChange={(e) => setEditingPlan({ ...editingPlan, name: e.target.value })} />
                </label>
                <label className="field">
                  <span>Monthly Price (INR)</span>
                  <input type="number" min={0} value={editingPlan.priceMonthlyInr} onChange={(e) => setEditingPlan({ ...editingPlan, priceMonthlyInr: Number(e.target.value) })} />
                </label>
                <label className="field">
                  <span>Duration (days)</span>
                  <input type="number" min={1} value={editingPlan.durationDays} onChange={(e) => setEditingPlan({ ...editingPlan, durationDays: Number(e.target.value) })} />
                </label>
                <label className="field">
                  <span>Grace Days</span>
                  <input type="number" min={0} value={editingPlan.graceDays} onChange={(e) => setEditingPlan({ ...editingPlan, graceDays: Number(e.target.value) })} />
                </label>
                <label className="field">
                  <span>Max Counters</span>
                  <input type="number" min={1} value={editingPlan.maxCounters} onChange={(e) => setEditingPlan({ ...editingPlan, maxCounters: Number(e.target.value) })} />
                </label>
                <label className="field">
                  <span>Max Printers</span>
                  <input type="number" min={1} value={editingPlan.maxPrinters} onChange={(e) => setEditingPlan({ ...editingPlan, maxPrinters: Number(e.target.value) })} />
                </label>
              </div>

              <div>
                <div className="sub" style={{ fontWeight: 700, marginBottom: 6 }}>Enabled Features</div>
                <div className="feat-check-grid">
                  {ALL_FEATURES.map((feat) => {
                    const checked = editingPlan.features.includes(feat.code);
                    return (
                      <label key={feat.code} className="check-row">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const next = e.target.checked
                              ? [...editingPlan.features, feat.code]
                              : editingPlan.features.filter((f) => f !== feat.code);
                            setEditingPlan({ ...editingPlan, features: next });
                          }}
                        />
                        {feat.label}
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setEditingPlan(null)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  Save Plan
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ---------- MODAL: SHOP LOGIN & PASSWORD ---------- */}
      {credShop && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="cred-modal-title">
          <div className="card modal-card">
            <div className="modal-head">
              <div>
                <h2 id="cred-modal-title" className="card-title">
                  Shop Login &amp; Password — {credShop.name}
                </h2>
                <p className="muted">
                  Create or reset login credentials for the{' '}
                  <a href={`${SHOP_PORTAL_URL}?view=login`} target="_blank" rel="noopener noreferrer">
                    Shop Portal
                  </a>
                  . Passwords are stored as salted <code>scrypt</code> hashes and never shown again after closing.
                </p>
              </div>
              <button type="button" className="btn btn-secondary" onClick={closeCredModal}>
                Close
              </button>
            </div>

            {credError && (
              <div className="alert alert-err" role="alert">
                {credError}
              </div>
            )}

            {credHandoff && (
              <div className="alert alert-ok" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <strong>Credentials saved — copy &amp; share securely (shown once):</strong>
                <div className="mono" style={{ fontSize: 12, lineHeight: 1.65 }}>
                  <div>Portal: {SHOP_PORTAL_URL}?view=login</div>
                  <div>Login ID: {credHandoff.loginId}</div>
                  <div>Password: {credHandoff.password}</div>
                </div>
                <div>
                  <button type="button" className="btn btn-primary" onClick={() => void handleCopyCredentials()}>
                    Copy Credentials
                  </button>
                </div>
              </div>
            )}

            <form onSubmit={(e) => void handleSaveCredentials(e)} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <label className="field">
                <span>Login ID / Email *</span>
                <input
                  required
                  minLength={3}
                  maxLength={120}
                  autoComplete="off"
                  placeholder="e.g. sharma-prints or owner@shop.com"
                  value={credLoginId}
                  onChange={(e) => setCredLoginId(e.target.value)}
                />
              </label>

              <label className="field">
                <span>
                  {credShop.loginId ? 'New Password (leave blank to keep current)' : 'Password * (min 8 characters)'}
                </span>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <input
                    style={{ flex: 1, minWidth: 180 }}
                    type={credShowPassword ? 'text' : 'password'}
                    minLength={credShop.loginId && credPassword.length === 0 ? undefined : 8}
                    maxLength={128}
                    autoComplete="new-password"
                    placeholder={credShop.loginId ? 'Enter new password to reset' : 'Min 8 characters'}
                    value={credPassword}
                    onChange={(e) => setCredPassword(e.target.value)}
                  />
                  <button type="button" className="btn btn-secondary" onClick={() => setCredShowPassword((prev) => !prev)}>
                    {credShowPassword ? 'Hide' : 'Show'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => {
                      const pw = generateStrongPassword(14);
                      setCredPassword(pw);
                      setCredShowPassword(true);
                    }}
                  >
                    Generate
                  </button>
                </div>
              </label>

              <label className="check-row">
                <input
                  type="checkbox"
                  checked={credEnabled}
                  onChange={(e) => setCredEnabled(e.target.checked)}
                />
                Enable shop cloud login (unchecking blocks sign-in &amp; revokes active sessions)
              </label>

              <div className="modal-actions">
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="submit" className="btn btn-primary" disabled={busy}>
                    {busy ? 'Saving…' : 'Save Login'}
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={closeCredModal}>
                    Cancel
                  </button>
                </div>
                {credShop.loginId && (
                  <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void handleRevokeSessions()}>
                    Revoke Active Sessions
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}
      {/* ---------- MODAL: CONNECT ANDROID PHONE ---------- */}
      {showPhoneModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="phone-modal-title">
          <div className="card modal-card" style={{ maxWidth: 560 }}>
            <div className="modal-head">
              <div>
                <h2 id="phone-modal-title" className="card-title">
                  Connect Android Super Admin App
                </h2>
                <p className="muted">
                  Generate a one-time 5-minute code to sync your PrintMantra Super Admin phone app live with Cloud Firestore.
                </p>
              </div>
              <button type="button" className="btn btn-secondary" onClick={() => setShowPhoneModal(false)}>
                Close
              </button>
            </div>

            {phoneError && (
              <div className="alert alert-err" role="alert">
                {phoneError}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={phoneLoading}
                  onClick={() => void handleGeneratePairingCode()}
                >
                  {phoneLoading ? 'Working…' : pairingCode && pairingSecondsLeft > 0 ? 'Generate New Code' : 'Generate Pairing Code'}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={phoneLoading}
                  onClick={() => runtime && void refreshPairedDevices(runtime)}
                >
                  Refresh Devices
                </button>
              </div>

              {pairingCode && (
                <div
                  className={`alert ${pairingSecondsLeft > 0 ? 'alert-ok' : 'alert-warn'}`}
                  style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <div>
                      <div className="sub" style={{ fontWeight: 700, marginBottom: 4 }}>
                        {pairingSecondsLeft > 0
                          ? `One-time code (expires in ${Math.floor(pairingSecondsLeft / 60)}:${String(pairingSecondsLeft % 60).padStart(2, '0')})`
                          : 'Code expired — generate a new code'}
                      </div>
                      <div className="mono" style={{ fontSize: 28, fontWeight: 800, letterSpacing: '0.14em' }}>
                        {pairingCode}
                      </div>
                    </div>
                    {pairingSecondsLeft > 0 && (
                      <button type="button" className="btn btn-primary" onClick={() => void handleCopyPairingCode()}>
                        Copy Code
                      </button>
                    )}
                  </div>
                  <div className="sub" style={{ lineHeight: 1.5 }}>
                    Open <strong>PrintMantra Super Admin</strong> on your Android phone → <strong>Cloud</strong> tab → enter this code → tap <strong>Connect &amp; Sync</strong>.
                  </div>
                </div>
              )}

              <div style={{ marginTop: 6 }}>
                <h3 style={{ fontSize: 14, fontWeight: 700, marginBottom: 8 }}>
                  Paired Android Devices ({pairedDevices.length})
                </h3>
                {pairedDevices.length === 0 ? (
                  <p className="muted" style={{ fontSize: 13 }}>
                    No phones paired yet. Generate a code above to link your phone.
                  </p>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Device</th>
                          <th>Last Seen (IST)</th>
                          <th>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pairedDevices.map((d) => (
                          <tr key={d.deviceId}>
                            <td>
                              <strong>{d.deviceName}</strong>
                              <div className="mono sub" style={{ fontSize: 11 }}>{d.deviceId}</div>
                            </td>
                            <td className="mono sub" style={{ fontSize: 12 }}>
                              {formatIstTimestamp(d.lastSeenAtIso)}
                              <div style={{ fontSize: 11 }}>
                                Paired {d.createdAtIso ? d.createdAtIso.slice(0, 10) : '—'}
                              </div>
                            </td>
                            <td>
                              <button
                                type="button"
                                className="mini-btn danger"
                                disabled={phoneLoading}
                                onClick={() => void handleRevokeDevice(d)}
                              >
                                Revoke
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ---------- MODAL: 4G/5G E2EE REMOTE RELAY ---------- */}
      {relayShop && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="relay-modal-title">
          <div className="card modal-card" style={{ maxWidth: 600 }}>
            <div className="modal-head">
              <div>
                <h2 id="relay-modal-title" className="card-title">
                  4G/5G Remote Relay — {relayShop.name}
                </h2>
                <p className="muted">
                  Enable zero-knowledge end-to-end encrypted mobile uploads when customers are not on shop Wi-Fi. Only ciphertext touches Cloud Run/Firestore.
                </p>
              </div>
              <button type="button" className="btn btn-secondary" onClick={closeRelayModal}>
                Close
              </button>
            </div>

            {relayError && (
              <div className="alert alert-err" role="alert">
                {relayError}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div
                className={`alert ${
                  relayStatus?.enabled && relayStatus.hasPcKey
                    ? 'alert-ok'
                    : relayStatus?.enabled
                      ? 'alert-warn'
                      : ''
                }`}
              >
                {relayLoading && !relayStatus ? (
                  'Checking 4G/5G relay status…'
                ) : relayStatus?.enabled && relayStatus.hasPcKey ? (
                  <>
                    <strong>Active &amp; Ready</strong> — Windows PC encryption key is registered. Customers can upload encrypted files over 4G/5G.
                  </>
                ) : relayStatus?.enabled ? (
                  <>
                    <strong>Enabled (Waiting for PC Key)</strong> — Paste the Shop Token below into the Windows PrintMantra Desktop app (<strong>4G/5G Relay</strong> tab) and click <strong>Enable 4G/5G Relay</strong>.
                  </>
                ) : (
                  <>
                    <strong>Disabled</strong> — Local Wi-Fi printing works independently. Click below to generate a one-time Shop Token and activate 4G/5G relay.
                  </>
                )}
              </div>

              {relayHandoff && (
                <div className="alert alert-ok" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <strong>One-Time Relay Token Generated (shown once — only SHA-256 hash is stored):</strong>
                  <div className="mono" style={{ fontSize: 12, lineHeight: 1.65, wordBreak: 'break-all' }}>
                    <div><strong>Relay URL:</strong> {relayHandoff.relayUrl}</div>
                    <div><strong>Shop ID:</strong> {relayHandoff.shopId}</div>
                    <div><strong>Shop Token:</strong> {relayHandoff.shopToken}</div>
                    <div><strong>Customer QR URL:</strong> {relayHandoff.customerQrUrl}</div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => void handleCopyRelayText(relayHandoff.shopToken, 'relay token')}
                    >
                      Copy Token
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() =>
                        void handleCopyRelayText(
                          [
                            `PrintMantra 4G/5G Relay — ${relayShop.name}`,
                            `Relay URL: ${relayHandoff.relayUrl}`,
                            `Shop ID: ${relayHandoff.shopId}`,
                            `Shop Token: ${relayHandoff.shopToken}`,
                            `Customer 4G/5G QR Link: ${relayHandoff.customerQrUrl}`,
                          ].join('\n'),
                          'relay setup details',
                        )
                      }
                    >
                      Copy Full Setup
                    </button>
                  </div>
                </div>
              )}

              {relayStatus && (
                <div className="mono sub" style={{ fontSize: 12, lineHeight: 1.65, wordBreak: 'break-all' }}>
                  <div>Shop ID: <strong>{relayStatus.shopId}</strong></div>
                  <div>Relay Endpoint: {relayStatus.relayUrl}</div>
                  <div>
                    Customer 4G/5G QR Link:{' '}
                    <a href={relayStatus.customerQrUrl} target="_blank" rel="noopener noreferrer">
                      {relayStatus.customerQrUrl}
                    </a>
                  </div>
                  {relayStatus.updatedAtIso && (
                    <div>Last Updated: {formatIstTimestamp(relayStatus.updatedAtIso, true)}</div>
                  )}
                </div>
              )}

              <div className="modal-actions">
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={relayLoading}
                    onClick={() => void handleEnableRelay(false)}
                  >
                    {relayLoading
                      ? 'Working…'
                      : relayStatus?.enabled
                        ? 'Rotate Token'
                        : 'Enable 4G/5G Relay'}
                  </button>
                  {relayStatus && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={relayLoading}
                      onClick={() => void handleCopyRelayText(relayStatus.customerQrUrl, 'Customer 4G/5G QR link')}
                    >
                      Copy QR Link
                    </button>
                  )}
                  <button type="button" className="btn btn-secondary" onClick={closeRelayModal}>
                    Close
                  </button>
                </div>
                {relayStatus?.enabled && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={relayLoading}
                    onClick={() => void handleDisableRelay()}
                  >
                    Disable Relay
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
