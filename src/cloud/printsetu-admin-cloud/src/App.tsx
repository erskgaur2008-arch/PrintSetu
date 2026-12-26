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
  createShop,
  deleteShop,
  extendShop,
  importBackupToCloud,
  recordShopLicense,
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
  type ManagedShop,
  type ShopEffectiveStatus,
  type SubscriptionLicensePayload,
  type SubscriptionPlan,
} from './types';

type TabId = 'shops' | 'plans' | 'licenses' | 'backup';

const SUPER_ADMIN_EMAIL = 'erskgaur2008@gmail.com';
const SHOP_PORTAL_URL = 'https://erskgaur2008-arch.github.io/PrintSetu/site/';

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

const STATUS_LABELS: Record<ShopEffectiveStatus, string> = {
  active: 'Active',
  expiring_soon: 'Expiring Soon',
  grace_period: 'Grace Period',
  expired: 'Expired',
  suspended: 'Suspended',
};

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

  const [tab, setTab] = useState<TabId>('shops');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | ShopEffectiveStatus>('all');
  const [planFilter, setPlanFilter] = useState<string>('all');
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Shop editor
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

  // Plan editor
  const [editingPlan, setEditingPlan] = useState<SubscriptionPlan | null>(null);

  // License verification tool
  const [verifyInput, setVerifyInput] = useState('');
  const [verifyOutput, setVerifyOutput] = useState<string | null>(null);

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

  // Redirect 127.0.0.1 -> localhost so Google Sign-In works smoothly.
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

          // Seed default INR plans automatically for a first-time admin.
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
        shop.phone.toLowerCase().includes(q)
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
        notify('ok', `Added ${payload.name} to your account.`);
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
    if (!window.confirm(`Delete "${shop.name}" from your dashboard?`)) return;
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
        `Saved login "${res.loginId}" for ${credShop.name}${res.sessionsRevoked ? ` (${res.sessionsRevoked} old session(s) revoked)` : ''}.`,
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
      `PrintSetu Shop Login — ${credShop.name}`,
      `Portal URL: ${SHOP_PORTAL_URL}`,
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

  return (
    <div className="admin-shell">
      <header className="topbar">
        <div>
          <div className="brand-mark">
            <img src="./favicon.svg" alt="" width={24} height={24} style={{ borderRadius: 6, flexShrink: 0 }} />
            PrintSetu
          </div>
          <h1 className="page-title">Super Admin Console</h1>
        </div>

        <div className="topbar-actions">
          {keyBundle && (
            <span className="key-chip" title="Local offline signing key ID">
              Key {keyBundle.keyId}
            </span>
          )}
          {user ? (
            <>
              <span className="admin-chip">{user.email ?? user.displayName ?? 'Admin'}</span>
              <button type="button" className="btn btn-secondary" onClick={() => void handleSignOutClick()}>
                Sign out
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-primary" disabled={!authReady || busy} onClick={() => void handleSignInClick()}>
              Sign in with Google
            </button>
          )}
        </div>
      </header>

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

      {(isEmbedded || popupBlocked) && !user && (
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

      {!user && authReady && (
        <div className="sheet" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <h2 className="section-title">Super Admin Sign-In</h2>
            <p className="muted">
              Restricted to authorized Super Admin (<strong>{SUPER_ADMIN_EMAIL}</strong>). Manage shops, subscription plans, shop logins &amp; passwords, and audit history.
            </p>
          </div>
          <button type="button" className="btn btn-primary" onClick={() => void handleSignInClick()}>
            Sign in with Google
          </button>
        </div>
      )}

      <section className="kpi-grid" aria-label="Subscription KPIs">
        <div className="kpi-card">
          <div className="kpi-label">Total Shops</div>
          <div className="kpi-value tabular">{stats.total}</div>
        </div>
        <div className="kpi-card kpi-ok">
          <div className="kpi-label">Active</div>
          <div className="kpi-value tabular">{stats.active}</div>
        </div>
        <div className="kpi-card kpi-warn">
          <div className="kpi-label">Expiring ≤ 7d</div>
          <div className="kpi-value tabular">{stats.expiringSoon}</div>
        </div>
        <div className="kpi-card kpi-danger">
          <div className="kpi-label">Grace / Expired / Suspended</div>
          <div className="kpi-value tabular">{stats.grace + stats.expired + stats.suspended}</div>
        </div>
        <div className="kpi-card kpi-accent">
          <div className="kpi-label">Est. MRR</div>
          <div className="kpi-value tabular">{formatInr(stats.estimatedMrrInr)}</div>
        </div>
      </section>

      <nav className="tab-bar" role="tablist" aria-label="Admin sections">
        {(
          [
            ['shops', `Shops (${shops.length})`],
            ['plans', `Plans (${plans.length})`],
            ['licenses', 'Offline Licenses'],
            ['backup', `Backup & Audit (${auditLog.length})`],
          ] as Array<[TabId, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`tab-btn ${tab === id ? 'active' : ''}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </nav>

      {tab === 'shops' && (
        <section className="sheet">
          <div className="section-head">
            <div>
              <h2 className="section-title">Managed Shops</h2>
              <p className="muted">Track plans, renewals, suspensions, and instant online status checks.</p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={openNewShopForm}>
                + Add Shop
              </button>
            </div>
          </div>

          <div className="toolbar">
            <input
              type="search"
              className="input"
              placeholder="Search shop name, owner, phone, city…"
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
            <button
              type="button"
              className="btn btn-secondary"
              disabled={shops.length === 0}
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
          </div>

          {showShopForm && (
            <form className="editor-card" onSubmit={(e) => void handleSaveShop(e)}>
              <h3 className="section-title" style={{ marginBottom: 10 }}>
                {editingShop ? `Edit ${editingShop.name}` : 'Add New Shop'}
              </h3>
              <div className="form-grid">
                <label className="field">
                  <span>Shop Name *</span>
                  <input className="input" required value={shopName} onChange={(e) => setShopName(e.target.value)} />
                </label>
                <label className="field">
                  <span>Slug (optional)</span>
                  <input className="input" placeholder="auto-generated" value={shopSlug} onChange={(e) => setShopSlug(e.target.value)} />
                </label>
                <label className="field">
                  <span>Owner Name</span>
                  <input className="input" value={shopOwner} onChange={(e) => setShopOwner(e.target.value)} />
                </label>
                <label className="field">
                  <span>Phone</span>
                  <input className="input" value={shopPhone} onChange={(e) => setShopPhone(e.target.value)} />
                </label>
                <label className="field">
                  <span>Email</span>
                  <input className="input" type="email" value={shopEmail} onChange={(e) => setShopEmail(e.target.value)} />
                </label>
                <label className="field">
                  <span>City</span>
                  <input className="input" value={shopCity} onChange={(e) => setShopCity(e.target.value)} />
                </label>
                <label className="field">
                  <span>Plan</span>
                  <select
                    className="input"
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
                  <input className="input" type="date" required value={shopExpires} onChange={(e) => setShopExpires(e.target.value)} />
                </label>
                <label className="field">
                  <span>Grace Days</span>
                  <input className="input" type="number" min={0} max={90} value={shopGrace} onChange={(e) => setShopGrace(Number(e.target.value))} />
                </label>
                <label className="field">
                  <span>Max Counters</span>
                  <input className="input" type="number" min={1} max={100} value={shopCounters} onChange={(e) => setShopCounters(Number(e.target.value))} />
                </label>
                <label className="field">
                  <span>Max Printers</span>
                  <input className="input" type="number" min={1} max={200} value={shopPrinters} onChange={(e) => setShopPrinters(Number(e.target.value))} />
                </label>
              </div>
              <label className="field" style={{ marginTop: 10 }}>
                <span>Notes</span>
                <input className="input" value={shopNotes} onChange={(e) => setShopNotes(e.target.value)} />
              </label>
              <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  {editingShop ? 'Save Changes' : 'Create Shop'}
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setShowShopForm(false)}>
                  Cancel
                </button>
              </div>
            </form>
          )}

          {filteredShops.length === 0 ? (
            <p className="muted" style={{ padding: '18px 0' }}>
              {user
                ? 'No shops yet. Click "+ Add Shop" or import a JSON backup from the Backup & Audit tab.'
                : 'Sign in with Google above to view and manage your shops.'}
            </p>
          ) : (
            <div className="table-wrap">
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
                          <strong>{shop.name}</strong>
                          <div className="sub">
                            {shop.ownerName || '—'} {shop.phone ? `• ${shop.phone}` : ''} {shop.city ? `• ${shop.city}` : ''}
                          </div>
                          <div className="sub mono">
                            {shop.id} •{' '}
                            <a href={statusUrl} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)' }}>
                              status API
                            </a>
                            {shop.loginId ? (
                              <>
                                {' '}
                                • Login: <strong>{shop.loginId}</strong>
                                {shop.loginEnabled === false ? ' (disabled)' : ''}
                              </>
                            ) : (
                              ' • No login yet'
                            )}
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
                          <div>{shop.expiresAtIso}</div>
                          <div className="sub">{days >= 0 ? `${days}d left` : `${Math.abs(days)}d overdue`}</div>
                        </td>
                        <td className="tabular sub">
                          {shop.maxCounters} ctr • {shop.maxPrinters} prt
                        </td>
                        <td>
                          <div className="action-row">
                            <button type="button" className="mini-btn" disabled={busy} onClick={() => void handleExtend(shop, 30)}>
                              +30d
                            </button>
                            <button type="button" className="mini-btn" disabled={busy} onClick={() => void handleExtend(shop, 90)}>
                              +90d
                            </button>
                            <button type="button" className="mini-btn" disabled={busy} onClick={() => void handleExtend(shop, 365)}>
                              +1yr
                            </button>
                            <button type="button" className="mini-btn primary" disabled={busy} onClick={() => openCredModal(shop)}>
                              Login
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
          )}
        </section>
      )}

      {tab === 'plans' && (
        <section className="sheet">
          <div className="section-head">
            <div>
              <h2 className="section-title">Subscription Plans (INR)</h2>
              <p className="muted">Configure pricing, duration, grace period, and enabled features per plan.</p>
            </div>
          </div>

          <div className="plan-grid">
            {plans.map((plan) => (
              <div key={plan.code} className="plan-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                  <strong>{plan.name}</strong>
                  <span className="tabular" style={{ fontSize: 18, fontWeight: 700, color: 'var(--accent)' }}>
                    {formatInr(plan.priceMonthlyInr)}/mo
                  </span>
                </div>
                <p className="sub">{plan.description}</p>
                <div className="sub tabular">
                  {plan.durationDays}d duration • {plan.graceDays}d grace • {plan.maxCounters} ctr • {plan.maxPrinters} prt
                </div>
                <div className="sub" style={{ marginTop: 6 }}>
                  {plan.features.join(', ')}
                </div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ marginTop: 10 }}
                  onClick={() => setEditingPlan({ ...plan, features: [...plan.features] })}
                >
                  Edit Plan
                </button>
              </div>
            ))}
          </div>

          {editingPlan && (
            <form className="editor-card" style={{ marginTop: 16 }} onSubmit={(e) => void handleSavePlan(e)}>
              <h3 className="section-title">Edit Plan: {editingPlan.code}</h3>
              <div className="form-grid">
                <label className="field">
                  <span>Plan Name</span>
                  <input
                    className="input"
                    required
                    value={editingPlan.name}
                    onChange={(e) => setEditingPlan({ ...editingPlan, name: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>Monthly Price (INR)</span>
                  <input
                    className="input"
                    type="number"
                    min={0}
                    value={editingPlan.priceMonthlyInr}
                    onChange={(e) => setEditingPlan({ ...editingPlan, priceMonthlyInr: Number(e.target.value) })}
                  />
                </label>
                <label className="field">
                  <span>Duration (days)</span>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    value={editingPlan.durationDays}
                    onChange={(e) => setEditingPlan({ ...editingPlan, durationDays: Number(e.target.value) })}
                  />
                </label>
                <label className="field">
                  <span>Grace Days</span>
                  <input
                    className="input"
                    type="number"
                    min={0}
                    value={editingPlan.graceDays}
                    onChange={(e) => setEditingPlan({ ...editingPlan, graceDays: Number(e.target.value) })}
                  />
                </label>
                <label className="field">
                  <span>Max Counters</span>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    value={editingPlan.maxCounters}
                    onChange={(e) => setEditingPlan({ ...editingPlan, maxCounters: Number(e.target.value) })}
                  />
                </label>
                <label className="field">
                  <span>Max Printers</span>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    value={editingPlan.maxPrinters}
                    onChange={(e) => setEditingPlan({ ...editingPlan, maxPrinters: Number(e.target.value) })}
                  />
                </label>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 10 }}>
                {ALL_FEATURES.map((feat) => {
                  const checked = editingPlan.features.includes(feat.code);
                  return (
                    <label key={feat.code} className="sub" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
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
              <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  Save Plan
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setEditingPlan(null)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
        </section>
      )}

      {tab === 'licenses' && (
        <section className="sheet">
          <h2 className="section-title">Offline License Keys &amp; Verification</h2>
          <p className="muted" style={{ marginBottom: 14 }}>
            Your private signing key stays strictly inside this browser and is never uploaded. Issue a signed <code>PSETU1.</code> key from any shop row for offline verification on Windows.
          </p>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
            <button
              type="button"
              className="btn btn-secondary"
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
                  Copy Public Key
                </button>
              </>
            )}
            <label htmlFor="import-key-input" className="btn btn-secondary" style={{ cursor: 'pointer' }}>
              Import Key Backup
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

          <label className="field">
            <span>Verify a PSETU1 License Token</span>
            <textarea
              className="input mono"
              rows={3}
              placeholder="Paste PSETU1.xxx.yyy token here…"
              value={verifyInput}
              onChange={(e) => setVerifyInput(e.target.value)}
            />
          </label>
          <button type="button" className="btn btn-primary" style={{ marginTop: 8 }} onClick={() => void handleVerify()}>
            Verify Token
          </button>
          {verifyOutput && (
            <pre className="code-box mono" style={{ marginTop: 12 }}>
              {verifyOutput}
            </pre>
          )}
        </section>
      )}

      {tab === 'backup' && (
        <section className="sheet">
          <h2 className="section-title">Backup, Import &amp; Audit Log</h2>
          <p className="muted" style={{ marginBottom: 14 }}>
            Your shops, plans, and audit history sync automatically to your account. You can also export backups or import an older local JSON export here.
          </p>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 18 }}>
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

          <h3 className="section-title" style={{ fontSize: 15 }}>Recent Audit Log</h3>
          {auditLog.length === 0 ? (
            <p className="muted">No audit entries yet.</p>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Action</th>
                    <th>Target</th>
                    <th>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {auditLog.map((entry) => (
                    <tr key={entry.id}>
                      <td className="mono sub">{entry.timestampIso.slice(0, 19).replace('T', ' ')}</td>
                      <td className="mono">{entry.action}</td>
                      <td>{entry.target}</td>
                      <td className="sub">{entry.details}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {credShop && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="cred-modal-title">
          <div className="sheet modal-card">
            <div className="section-head" style={{ marginBottom: 0 }}>
              <div>
                <h2 id="cred-modal-title" className="section-title">
                  Shop Login &amp; Password — {credShop.name}
                </h2>
                <p className="muted">
                  Create or reset login credentials for this shop on the{' '}
                  <a href={SHOP_PORTAL_URL} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--accent)' }}>
                    Shop Portal
                  </a>
                  . Passwords are stored as salted <code>scrypt</code> hashes and never visible again after closing this window.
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
                <strong>Credentials saved! Share securely with the shop owner (shown once):</strong>
                <div className="mono" style={{ fontSize: 12, lineHeight: 1.6 }}>
                  <div>Portal: {SHOP_PORTAL_URL}</div>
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

            <form onSubmit={(e) => void handleSaveCredentials(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <label className="field">
                <span>Login ID / Email *</span>
                <input
                  className="input"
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
                    className="input"
                    style={{ flex: 1, minWidth: 180 }}
                    type={credShowPassword ? 'text' : 'password'}
                    minLength={credShop.loginId && credPassword.length === 0 ? undefined : 8}
                    maxLength={128}
                    autoComplete="new-password"
                    placeholder={credShop.loginId ? 'Enter new password to reset' : 'Min 8 characters'}
                    value={credPassword}
                    onChange={(e) => setCredPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setCredShowPassword((prev) => !prev)}
                  >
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

              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="submit" className="btn btn-primary" disabled={busy}>
                    {busy ? 'Saving…' : 'Save Login'}
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={closeCredModal}>
                    Cancel
                  </button>
                </div>
                {credShop.loginId && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy}
                    onClick={() => void handleRevokeSessions()}
                  >
                    Revoke Active Sessions
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
