import { useEffect, useMemo, useRef, useState } from 'react';
import {
  generateAdminKeyBundle,
  hashLocalPasscode,
  signLicenseToken,
  verifyLicenseToken,
  type BrowserVerifyResult,
} from './crypto';
import {
  DEFAULT_PLANS,
  appendAudit,
  computeDashboardStats,
  createSampleShops,
  downloadTextFile,
  extendExpiryDate,
  formatInr,
  generateShopsCsv,
  getDaysRemaining,
  getShopStatus,
  loadKeyBundle,
  loadState,
  saveKeyBundle,
  saveState,
} from './store';
import {
  ALL_FEATURES,
  type AdminKeyBundle,
  type ManagedShop,
  type ShopEffectiveStatus,
  type SubscriptionPlan,
  type SuperAdminState,
} from './types';

type TabId = 'shops' | 'plans' | 'licenses' | 'backup';

const STATUS_LABEL: Record<ShopEffectiveStatus, string> = {
  active: 'Active',
  expiring_soon: 'Expiring Soon',
  grace_period: 'Grace Period',
  expired: 'Expired',
  suspended: 'Suspended',
};

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function emptyShopForm(plan: SubscriptionPlan): ManagedShop {
  return {
    id: crypto.randomUUID(),
    slug: '',
    name: '',
    ownerName: '',
    phone: '',
    email: '',
    city: '',
    planCode: plan.code,
    startedAtIso: todayIso(),
    expiresAtIso: extendExpiryDate(todayIso(), plan.durationDays),
    graceDays: plan.graceDays,
    maxCounters: plan.maxCounters,
    maxPrinters: plan.maxPrinters,
    suspended: false,
    notes: '',
  };
}

export function App() {
  const backupInputRef = useRef<HTMLInputElement | null>(null);
  const keyImportRef = useRef<HTMLInputElement | null>(null);

  const [state, setState] = useState<SuperAdminState>(() => loadState());
  const [keyBundle, setKeyBundle] = useState<AdminKeyBundle | null>(() => loadKeyBundle());
  const [unlocked, setUnlocked] = useState<boolean>(() => {
    const initial = loadState();
    return Boolean(initial.profile && !initial.profile.passcodeHashB64);
  });

  // Setup / unlock form state
  const [setupName, setSetupName] = useState('');
  const [setupEmail, setSetupEmail] = useState('');
  const [setupPasscode, setSetupPasscode] = useState('');
  const [unlockPasscode, setUnlockPasscode] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  // Dashboard navigation & filters
  const [tab, setTab] = useState<TabId>('shops');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | ShopEffectiveStatus>('all');
  const [planFilter, setPlanFilter] = useState<string>('all');
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Shop editor modal state
  const [editingShop, setEditingShop] = useState<ManagedShop | null>(null);
  const [isNewShop, setIsNewShop] = useState(false);

  // Plan editor state
  const [editingPlan, setEditingPlan] = useState<SubscriptionPlan | null>(null);
  const [isNewPlan, setIsNewPlan] = useState(false);

  // License tab state
  const [licenseShopId, setLicenseShopId] = useState<string>('');
  const [issuedToken, setIssuedToken] = useState<string>('');
  const [verifyInput, setVerifyInput] = useState<string>('');
  const [verifyResult, setVerifyResult] = useState<BrowserVerifyResult | null>(null);

  useEffect(() => {
    saveState(state);
  }, [state]);

  useEffect(() => {
    if (keyBundle) saveKeyBundle(keyBundle);
  }, [keyBundle]);

  const notify = (kind: 'ok' | 'err', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => setToast(null), 5000);
  };

  const planMap = useMemo(() => new Map(state.plans.map((p) => [p.code, p])), [state.plans]);
  const stats = useMemo(() => computeDashboardStats(state.shops, state.plans), [state.shops, state.plans]);

  const filteredShops = useMemo(() => {
    const q = search.trim().toLowerCase();
    return state.shops
      .filter((s) => {
        if (planFilter !== 'all' && s.planCode !== planFilter) return false;
        const st = getShopStatus(s);
        if (statusFilter !== 'all' && st !== statusFilter) return false;
        if (!q) return true;
        return (
          s.name.toLowerCase().includes(q) ||
          s.slug.toLowerCase().includes(q) ||
          s.ownerName.toLowerCase().includes(q) ||
          s.city.toLowerCase().includes(q) ||
          s.phone.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => getDaysRemaining(a.expiresAtIso) - getDaysRemaining(b.expiresAtIso));
  }, [state.shops, search, statusFilter, planFilter]);

  const handleCompleteSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    const name = setupName.trim();
    if (!name) {
      setAuthError('Enter your Super Admin display name.');
      return;
    }

    let passcodeFields: { passcodeSaltB64?: string; passcodeHashB64?: string } = {};
    if (setupPasscode.trim()) {
      if (setupPasscode.trim().length < 4) {
        setAuthError('Passcode must be at least 4 characters (or leave empty).');
        return;
      }
      const hashed = await hashLocalPasscode(setupPasscode.trim());
      passcodeFields = { passcodeSaltB64: hashed.saltB64, passcodeHashB64: hashed.hashB64 };
    }

    const bundle = keyBundle ?? (await generateAdminKeyBundle());
    setKeyBundle(bundle);
    setState((prev) => ({
      ...prev,
      profile: {
        name,
        email: setupEmail.trim(),
        createdAtIso: new Date().toISOString(),
        ...passcodeFields,
      },
      auditLog: appendAudit(
        prev.auditLog,
        'ADMIN_INIT',
        name,
        `Super Admin console initialized with ECDSA P-256 keyId ${bundle.keyId}.`,
      ),
    }));
    setUnlocked(true);
    setSetupPasscode('');
  };

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (!state.profile?.passcodeSaltB64 || !state.profile.passcodeHashB64) {
      setUnlocked(true);
      return;
    }
    const check = await hashLocalPasscode(unlockPasscode.trim(), state.profile.passcodeSaltB64);
    if (check.hashB64 !== state.profile.passcodeHashB64) {
      setAuthError('Incorrect local unlock passcode.');
      return;
    }
    setUnlockPasscode('');
    setUnlocked(true);
  };

  const handleSaveShop = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingShop) return;
    if (!editingShop.name.trim()) {
      notify('err', 'Shop name is required.');
      return;
    }
    const normalizedSlug =
      (editingShop.slug || editingShop.name)
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-|-$/g, '') || `shop-${Date.now()}`;

    const saved: ManagedShop = { ...editingShop, name: editingShop.name.trim(), slug: normalizedSlug };

    setState((prev) => ({
      ...prev,
      shops: isNewShop
        ? [saved, ...prev.shops]
        : prev.shops.map((s) => (s.id === saved.id ? saved : s)),
      auditLog: appendAudit(
        prev.auditLog,
        isNewShop ? 'SHOP_ADDED' : 'SHOP_UPDATED',
        saved.name,
        `Plan: ${saved.planCode}, Expiry: ${saved.expiresAtIso}, Slug: ${saved.slug}`,
      ),
    }));
    setEditingShop(null);
    notify('ok', isNewShop ? `Added "${saved.name}".` : `Updated "${saved.name}".`);
  };

  const handleExtendShop = (shop: ManagedShop, days: number) => {
    const nextExpiry = extendExpiryDate(shop.expiresAtIso, days);
    setState((prev) => ({
      ...prev,
      shops: prev.shops.map((s) =>
        s.id === shop.id ? { ...s, expiresAtIso: nextExpiry, suspended: false } : s,
      ),
      auditLog: appendAudit(
        prev.auditLog,
        'PLAN_EXTENDED',
        shop.name,
        `Extended by +${days} days (${shop.expiresAtIso} → ${nextExpiry}).`,
      ),
    }));
    notify('ok', `Extended "${shop.name}" to ${nextExpiry} (+${days}d).`);
  };

  const handleToggleSuspend = (shop: ManagedShop) => {
    const nextSuspended = !shop.suspended;
    setState((prev) => ({
      ...prev,
      shops: prev.shops.map((s) => (s.id === shop.id ? { ...s, suspended: nextSuspended } : s)),
      auditLog: appendAudit(
        prev.auditLog,
        nextSuspended ? 'SHOP_SUSPENDED' : 'SHOP_ACTIVATED',
        shop.name,
        nextSuspended ? 'Shop marked suspended.' : 'Shop reactivated.',
      ),
    }));
    notify('ok', nextSuspended ? `Suspended "${shop.name}".` : `Reactivated "${shop.name}".`);
  };

  const handleDeleteShop = (shop: ManagedShop) => {
    if (!window.confirm(`Delete "${shop.name}" from your dashboard? This cannot be undone unless you have a backup.`)) {
      return;
    }
    setState((prev) => ({
      ...prev,
      shops: prev.shops.filter((s) => s.id !== shop.id),
      auditLog: appendAudit(prev.auditLog, 'SHOP_DELETED', shop.name, `Removed shop (${shop.slug}).`),
    }));
    notify('ok', `Removed "${shop.name}".`);
  };

  const handleSavePlan = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPlan) return;
    const code = (editingPlan.code || editingPlan.name).toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
    if (!code || !editingPlan.name.trim()) {
      notify('err', 'Plan code and name are required.');
      return;
    }
    const saved: SubscriptionPlan = { ...editingPlan, code, name: editingPlan.name.trim() };
    setState((prev) => ({
      ...prev,
      plans: isNewPlan
        ? [...prev.plans, saved]
        : prev.plans.map((p) => (p.code === saved.code ? saved : p)),
      auditLog: appendAudit(
        prev.auditLog,
        isNewPlan ? 'PLAN_CREATED' : 'PLAN_UPDATED',
        saved.name,
        `${formatInr(saved.priceMonthlyInr)}/mo, ${saved.maxCounters} counters, ${saved.maxPrinters} printers`,
      ),
    }));
    setEditingPlan(null);
    notify('ok', `Saved plan "${saved.name}".`);
  };

  const handleIssueLicense = async (shop: ManagedShop) => {
    if (!keyBundle) {
      notify('err', 'No signing key available. Generate or import a key in Backup & Audit.');
      return;
    }
    const plan = planMap.get(shop.planCode) ?? DEFAULT_PLANS[0];
    const licenseId = `LIC-${Date.now().toString(36).toUpperCase()}`;
    const issuedAtMs = Date.now();
    const expiresAtMs = new Date(`${shop.expiresAtIso.slice(0, 10)}T23:59:59.999Z`).getTime();

    const { token } = await signLicenseToken(
      {
        version: 1,
        licenseId,
        shopId: shop.id,
        shopSlug: shop.slug,
        shopName: shop.name,
        planCode: plan.code,
        planName: plan.name,
        maxCounters: shop.maxCounters,
        maxPrinters: shop.maxPrinters,
        features: plan.features,
        issuedAtMs,
        expiresAtMs,
        graceDays: shop.graceDays,
      },
      keyBundle,
    );

    setLicenseShopId(shop.id);
    setIssuedToken(token);
    setVerifyInput(token);
    setVerifyResult(null);
    setTab('licenses');

    setState((prev) => ({
      ...prev,
      shops: prev.shops.map((s) =>
        s.id === shop.id
          ? {
              ...s,
              lastLicenseId: licenseId,
              lastIssuedAtIso: new Date(issuedAtMs).toISOString(),
              lastLicenseToken: token,
            }
          : s,
      ),
      auditLog: appendAudit(
        prev.auditLog,
        'LICENSE_ISSUED',
        shop.name,
        `Issued ${licenseId} (${plan.name}, expires ${shop.expiresAtIso}).`,
      ),
    }));
    notify('ok', `Signed license ${licenseId} issued for "${shop.name}".`);
  };

  const handleVerify = async () => {
    if (!keyBundle) {
      notify('err', 'No public key loaded.');
      return;
    }
    const res = await verifyLicenseToken(verifyInput, keyBundle.publicKeySpkiBase64);
    setVerifyResult(res);
  };

  const handleImportBackup = async (file: File | null) => {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as Partial<SuperAdminState>;
      if (!Array.isArray(parsed.shops) || !Array.isArray(parsed.plans)) {
        notify('err', 'Invalid backup JSON structure.');
        return;
      }
      setState((prev) => ({
        version: 1,
        profile: parsed.profile ?? prev.profile,
        plans: parsed.plans!.length > 0 ? parsed.plans! : prev.plans,
        shops: parsed.shops!,
        auditLog: appendAudit(prev.auditLog, 'BACKUP_IMPORTED', file.name, `Loaded ${parsed.shops!.length} shops.`),
      }));
      notify('ok', `Imported ${parsed.shops.length} shop(s) from backup.`);
    } catch {
      notify('err', 'Could not parse backup JSON file.');
    } finally {
      if (backupInputRef.current) backupInputRef.current.value = '';
    }
  };

  const handleImportKey = async (file: File | null) => {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as Partial<AdminKeyBundle>;
      if (!parsed.keyId || !parsed.publicKeySpkiBase64 || !parsed.privateKeyJwk) {
        notify('err', 'Invalid signing key backup file.');
        return;
      }
      setKeyBundle(parsed as AdminKeyBundle);
      setState((prev) => ({
        ...prev,
        auditLog: appendAudit(prev.auditLog, 'KEY_IMPORTED', parsed.keyId!, 'Imported ECDSA P-256 signing key.'),
      }));
      notify('ok', `Imported signing key ${parsed.keyId}.`);
    } catch {
      notify('err', 'Could not read key backup file.');
    } finally {
      if (keyImportRef.current) keyImportRef.current.value = '';
    }
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify('ok', `Copied ${label}.`);
    } catch {
      notify('err', 'Clipboard unavailable — select and copy manually.');
    }
  };

  // --- First-time Setup or Passcode Unlock ---
  if (!state.profile) {
    return (
      <main className="auth-shell">
        <form className="sheet auth-card" onSubmit={(e) => void handleCompleteSetup(e)}>
          <div className="brand-mark">
            <span className="brand-dot" aria-hidden="true" />
            <span>PrintSetu Super Admin</span>
          </div>
          <h1 style={{ margin: '6px 0 6px', fontSize: 24 }}>Initialize Super Admin Console</h1>
          <p className="muted" style={{ marginBottom: 16 }}>
            Sets up your multi-shop console and generates a private <strong>ECDSA P-256</strong> license
            signing key directly inside this browser. Zero passwords or keys are stored in the repository.
          </p>

          {authError && <div className="alert alert-err">{authError}</div>}

          <div className="field">
            <label htmlFor="admin-name">Your Name</label>
            <input
              id="admin-name"
              placeholder="e.g. Gaurav"
              value={setupName}
              onChange={(e) => setSetupName(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="admin-email">Email (optional)</label>
            <input
              id="admin-email"
              type="email"
              placeholder="you@example.com"
              value={setupEmail}
              onChange={(e) => setSetupEmail(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="admin-passcode">Local Console Lock Passcode (optional, PBKDF2-hashed)</label>
            <input
              id="admin-passcode"
              type="password"
              placeholder="Optional browser lock (min 4 chars)"
              value={setupPasscode}
              onChange={(e) => setSetupPasscode(e.target.value)}
            />
          </div>

          <button id="btn-admin-init" type="submit" className="btn btn-primary">
            Create Super Admin Console &amp; Signing Key
          </button>
        </form>
      </main>
    );
  }

  if (!unlocked) {
    return (
      <main className="auth-shell">
        <form className="sheet auth-card" onSubmit={(e) => void handleUnlock(e)}>
          <div className="brand-mark">
            <span className="brand-dot" aria-hidden="true" />
            <span>PrintSetu Super Admin</span>
          </div>
          <h1 style={{ margin: '6px 0 6px', fontSize: 22 }}>Unlock Console</h1>
          <p className="muted" style={{ marginBottom: 14 }}>
            Signed in locally as <strong>{state.profile.name}</strong>.
          </p>
          {authError && <div className="alert alert-err">{authError}</div>}
          <div className="field">
            <label htmlFor="unlock-passcode">Local Passcode</label>
            <input
              id="unlock-passcode"
              type="password"
              value={unlockPasscode}
              onChange={(e) => setUnlockPasscode(e.target.value)}
            />
          </div>
          <button id="btn-admin-unlock" type="submit" className="btn btn-primary">
            Unlock Super Admin Dashboard
          </button>
        </form>
      </main>
    );
  }

  return (
    <main className="admin-shell">
      <header className="topbar">
        <div>
          <div className="brand-mark">
            <span className="brand-dot" aria-hidden="true" />
            <span>PrintSetu Super Admin</span>
          </div>
          <h1 className="page-title">Multi-Shop &amp; Subscription Console</h1>
        </div>
        <div className="topbar-actions">
          {keyBundle && <span className="key-chip tabular">Key: {keyBundle.keyId}</span>}
          <span className="admin-chip">{state.profile.name}</span>
          <a className="btn btn-secondary" href="../site/">
            Shop Site
          </a>
          <a className="btn btn-secondary" href="../">
            Customer QR
          </a>
          {state.profile.passcodeHashB64 && (
            <button type="button" className="btn btn-secondary" onClick={() => setUnlocked(false)}>
              Lock
            </button>
          )}
        </div>
      </header>

      <div className="alert alert-warn" role="status">
        <strong>Browser Control Plane:</strong> Shop records and your private signing key stay locally in this
        browser (export a JSON backup regularly). Issued <code>PSETU1.</code> license keys are cryptographically
        signed and verifiable offline by PrintSetu Windows PCs. Connect a dedicated cloud database/API when you
        need live cross-device sync or automatic remote revocation.
      </div>

      {toast && (
        <div className={`alert ${toast.kind === 'ok' ? 'alert-ok' : 'alert-err'}`} role="status">
          {toast.text}
        </div>
      )}

      {/* KPI Summary Strip */}
      <section className="kpi-grid" aria-label="Subscription overview">
        <div className="kpi-card">
          <div className="kpi-label">Total Shops</div>
          <div className="kpi-value tabular">{stats.totalShops}</div>
        </div>
        <div className="kpi-card kpi-ok">
          <div className="kpi-label">Active</div>
          <div className="kpi-value tabular">{stats.activeCount}</div>
        </div>
        <div className="kpi-card kpi-warn">
          <div className="kpi-label">Expiring ≤ 7d</div>
          <div className="kpi-value tabular">{stats.expiringSoonCount}</div>
        </div>
        <div className="kpi-card kpi-danger">
          <div className="kpi-label">Grace / Expired / Susp.</div>
          <div className="kpi-value tabular">
            {stats.graceCount + stats.expiredCount + stats.suspendedCount}
          </div>
        </div>
        <div className="kpi-card kpi-accent">
          <div className="kpi-label">Est. Active MRR</div>
          <div className="kpi-value tabular">{formatInr(stats.estimatedMrrInr)}</div>
        </div>
      </section>

      <nav className="tab-bar" role="tablist" aria-label="Admin sections">
        {(
          [
            ['shops', `Shops (${state.shops.length})`],
            ['plans', `Subscription Plans (${state.plans.length})`],
            ['licenses', 'License Keys'],
            ['backup', `Backup & Audit (${state.auditLog.length})`],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            id={`admin-tab-${id}`}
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

      {/* --- TAB 1: SHOPS --- */}
      {tab === 'shops' && (
        <section className="sheet">
          <div className="toolbar">
            <input
              id="shop-search-input"
              className="search-input"
              placeholder="Search shop, owner, city, phone, or slug…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select
              className="select"
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | ShopEffectiveStatus)}
            >
              <option value="all">All Statuses</option>
              <option value="active">Active</option>
              <option value="expiring_soon">Expiring Soon</option>
              <option value="grace_period">Grace Period</option>
              <option value="expired">Expired</option>
              <option value="suspended">Suspended</option>
            </select>
            <select
              className="select"
              aria-label="Filter by plan"
              value={planFilter}
              onChange={(e) => setPlanFilter(e.target.value)}
            >
              <option value="all">All Plans</option>
              {state.plans.map((p) => (
                <option key={p.code} value={p.code}>
                  {p.name}
                </option>
              ))}
            </select>
            <button
              id="btn-add-shop"
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setIsNewShop(true);
                setEditingShop(emptyShopForm(state.plans[0] ?? DEFAULT_PLANS[0]));
              }}
            >
              + Add Shop
            </button>
          </div>

          {state.shops.length === 0 ? (
            <div className="empty-box">
              <p className="muted" style={{ marginBottom: 12 }}>
                No shops registered yet. Add your first shop or load sample shops to preview renewal and expiry
                tracking.
              </p>
              <button
                id="btn-load-sample-shops"
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  const samples = createSampleShops();
                  setState((prev) => ({
                    ...prev,
                    shops: samples,
                    auditLog: appendAudit(prev.auditLog, 'SAMPLES_LOADED', 'Demo', 'Loaded 3 sample shops.'),
                  }));
                  notify('ok', 'Loaded 3 sample shops.');
                }}
              >
                Load 3 Sample Shops
              </button>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Shop / Owner</th>
                    <th>Plan</th>
                    <th>Status</th>
                    <th>Plan Expiry</th>
                    <th>Limits</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredShops.map((shop) => {
                    const st = getShopStatus(shop);
                    const days = getDaysRemaining(shop.expiresAtIso);
                    const plan = planMap.get(shop.planCode);
                    return (
                      <tr key={shop.id}>
                        <td>
                          <strong>{shop.name}</strong>
                          <div className="sub">
                            {shop.ownerName || 'No owner'} • {shop.city || shop.slug}
                          </div>
                          {shop.phone && <div className="sub tabular">{shop.phone}</div>}
                        </td>
                        <td>
                          <span className="plan-pill">{plan?.name ?? shop.planCode}</span>
                          <div className="sub tabular">{formatInr(plan?.priceMonthlyInr ?? 0)}/mo</div>
                        </td>
                        <td>
                          <span className={`status-badge st-${st}`}>{STATUS_LABEL[st]}</span>
                        </td>
                        <td className="tabular">
                          <strong>{shop.expiresAtIso}</strong>
                          <div className="sub">
                            {days >= 0 ? `${days} day(s) left` : `${Math.abs(days)} day(s) ago`}
                            {shop.graceDays > 0 ? ` • ${shop.graceDays}d grace` : ''}
                          </div>
                        </td>
                        <td className="tabular sub">
                          {shop.maxCounters} counters
                          <br />
                          {shop.maxPrinters} printers
                        </td>
                        <td>
                          <div className="row-actions">
                            <button type="button" className="mini-btn" onClick={() => handleExtendShop(shop, 30)}>
                              +30d
                            </button>
                            <button type="button" className="mini-btn" onClick={() => handleExtendShop(shop, 90)}>
                              +90d
                            </button>
                            <button type="button" className="mini-btn" onClick={() => handleExtendShop(shop, 365)}>
                              +1yr
                            </button>
                            <button type="button" className="mini-btn primary" onClick={() => void handleIssueLicense(shop)}>
                              License Key
                            </button>
                            <button
                              type="button"
                              className="mini-btn"
                              onClick={() => {
                                setIsNewShop(false);
                                setEditingShop({ ...shop });
                              }}
                            >
                              Edit
                            </button>
                            <button type="button" className="mini-btn" onClick={() => handleToggleSuspend(shop)}>
                              {shop.suspended ? 'Activate' : 'Suspend'}
                            </button>
                            <button type="button" className="mini-btn danger" onClick={() => handleDeleteShop(shop)}>
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {filteredShops.length === 0 && (
                    <tr>
                      <td colSpan={6} className="muted" style={{ textAlign: 'center', padding: 24 }}>
                        No shops match your current filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* --- TAB 2: SUBSCRIPTION PLANS --- */}
      {tab === 'plans' && (
        <section className="sheet">
          <div className="section-head">
            <div>
              <h2 className="section-title">Subscription Plans</h2>
              <p className="muted">Configure pricing (INR), duration, grace period, hardware limits, and features.</p>
            </div>
            <button
              id="btn-add-plan"
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setIsNewPlan(true);
                setEditingPlan({
                  code: '',
                  name: '',
                  priceMonthlyInr: 499,
                  durationDays: 30,
                  graceDays: 5,
                  maxCounters: 2,
                  maxPrinters: 5,
                  features: ['customer_qr', 'passport_ai', 'id_card'],
                  description: '',
                });
              }}
            >
              + Create Plan
            </button>
          </div>

          <div className="plan-grid">
            {state.plans.map((plan) => (
              <div className="plan-card" key={plan.code}>
                <div className="plan-card-head">
                  <strong>{plan.name}</strong>
                  <span className="plan-price tabular">{formatInr(plan.priceMonthlyInr)}/mo</span>
                </div>
                <p className="muted">{plan.description || 'Custom subscription plan'}</p>
                <div className="plan-meta tabular">
                  {plan.durationDays}d term • {plan.graceDays}d grace • {plan.maxCounters} counters •{' '}
                  {plan.maxPrinters} printers
                </div>
                <div className="feat-list">
                  {plan.features.map((f) => (
                    <span className="feat-chip" key={f}>
                      {ALL_FEATURES.find((af) => af.code === f)?.label ?? f}
                    </span>
                  ))}
                </div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ marginTop: 'auto' }}
                  onClick={() => {
                    setIsNewPlan(false);
                    setEditingPlan({ ...plan, features: [...plan.features] });
                  }}
                >
                  Edit Plan
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* --- TAB 3: LICENSE KEYS --- */}
      {tab === 'licenses' && (
        <section className="sheet">
          <div className="two-col">
            <div className="sub-panel">
              <h2 className="section-title">Issue Signed Offline License Key</h2>
              <p className="muted">
                Generates a tamper-proof <code>PSETU1.</code> token signed with your private ECDSA P-256 key (
                <code>{keyBundle?.keyId}</code>). Paste or install it on the shop&apos;s Windows PC.
              </p>

              <div className="field">
                <label htmlFor="lic-shop-select">Select Shop</label>
                <select
                  id="lic-shop-select"
                  className="select"
                  value={licenseShopId}
                  onChange={(e) => setLicenseShopId(e.target.value)}
                >
                  <option value="">Choose a shop…</option>
                  {state.shops.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({planMap.get(s.planCode)?.name ?? s.planCode} • exp {s.expiresAtIso})
                    </option>
                  ))}
                </select>
              </div>

              <button
                id="btn-issue-license"
                type="button"
                className="btn btn-primary"
                disabled={!licenseShopId}
                onClick={() => {
                  const shop = state.shops.find((s) => s.id === licenseShopId);
                  if (shop) void handleIssueLicense(shop);
                }}
              >
                Generate Signed PSETU1 License Key
              </button>

              {issuedToken && (
                <div className="field" style={{ marginTop: 10 }}>
                  <label htmlFor="issued-token-box">Issued License Key</label>
                  <textarea id="issued-token-box" className="textarea mono" rows={4} readOnly value={issuedToken} />
                  <div className="row-actions">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => void copyText(issuedToken, 'license key')}
                    >
                      Copy Key
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        const shop = state.shops.find((s) => s.id === licenseShopId);
                        downloadTextFile(
                          JSON.stringify(
                            {
                              format: 'printsetu-license-v1',
                              shopSlug: shop?.slug ?? 'shop',
                              expiresAtIso: shop?.expiresAtIso ?? '',
                              token: issuedToken,
                            },
                            null,
                            2,
                          ),
                          `printsetu-license-${shop?.slug ?? 'shop'}.pslic.json`,
                          'application/json',
                        );
                      }}
                    >
                      Download .pslic.json
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="sub-panel">
              <h2 className="section-title">Verify License Key</h2>
              <p className="muted">
                Test any <code>PSETU1.</code> token against your trusted public key (checks signature, issuer,
                expiry, and grace period).
              </p>

              <div className="field">
                <label htmlFor="verify-token-box">Paste PSETU1 Token</label>
                <textarea
                  id="verify-token-box"
                  className="textarea mono"
                  rows={4}
                  placeholder="PSETU1.eyJ..."
                  value={verifyInput}
                  onChange={(e) => setVerifyInput(e.target.value)}
                />
              </div>

              <button id="btn-verify-license" type="button" className="btn btn-secondary" onClick={() => void handleVerify()}>
                Verify Signature &amp; Expiry
              </button>

              {verifyResult && (
                <div className={`alert ${verifyResult.valid ? 'alert-ok' : 'alert-err'}`}>
                  <strong>{verifyResult.status.toUpperCase()}:</strong> {verifyResult.message}
                  {verifyResult.payload && (
                    <div className="sub" style={{ marginTop: 6, color: 'inherit' }}>
                      Shop: <strong>{verifyResult.payload.shopName}</strong> ({verifyResult.payload.shopSlug}) • Plan:{' '}
                      <strong>{verifyResult.payload.planName}</strong> • Expires:{' '}
                      {new Date(verifyResult.payload.expiresAtMs).toISOString().slice(0, 10)} • Features:{' '}
                      {verifyResult.payload.features.join(', ')}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* --- TAB 4: BACKUP & AUDIT --- */}
      {tab === 'backup' && (
        <section className="sheet">
          <div className="two-col">
            <div className="sub-panel">
              <h2 className="section-title">Backups &amp; Exports</h2>
              <p className="muted">Regularly export your shops &amp; subscription records to keep a safe copy.</p>
              <div className="row-actions" style={{ flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    downloadTextFile(
                      JSON.stringify(state, null, 2),
                      `printsetu-super-admin-backup-${todayIso()}.json`,
                      'application/json',
                    );
                    notify('ok', 'Exported JSON backup (private signing key NOT included).');
                  }}
                >
                  Export JSON Backup
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    downloadTextFile(
                      generateShopsCsv(state.shops, state.plans),
                      `printsetu-shops-${todayIso()}.csv`,
                      'text/csv',
                    );
                    notify('ok', 'Exported CSV report.');
                  }}
                >
                  Export Shops CSV
                </button>
                <label htmlFor="import-backup-input" className="btn btn-secondary">
                  Import JSON Backup
                  <input
                    ref={backupInputRef}
                    id="import-backup-input"
                    type="file"
                    accept=".json,application/json"
                    style={{ display: 'none' }}
                    onChange={(e) => void handleImportBackup(e.target.files?.[0] ?? null)}
                  />
                </label>
              </div>
            </div>

            <div className="sub-panel">
              <h2 className="section-title">Signing Key Management (ECDSA P-256)</h2>
              <p className="muted">
                Key ID: <code>{keyBundle?.keyId}</code>. Embed only the <strong>Public Key (SPKI)</strong> in
                Windows shop builds; keep the private key backup strictly secret!
              </p>
              <div className="row-actions" style={{ flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => keyBundle && void copyText(keyBundle.publicKeySpkiBase64, 'public key SPKI')}
                >
                  Copy Public Key (SPKI)
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    if (!keyBundle) return;
                    downloadTextFile(
                      JSON.stringify(keyBundle, null, 2),
                      `printsetu-SUPER-ADMIN-PRIVATE-KEY-${keyBundle.keyId}.json`,
                      'application/json',
                    );
                    notify('ok', 'Exported sensitive private key backup — store offline safely!');
                  }}
                >
                  Export Private Key Backup
                </button>
                <label htmlFor="import-key-input" className="btn btn-secondary">
                  Import Key Backup
                  <input
                    ref={keyImportRef}
                    id="import-key-input"
                    type="file"
                    accept=".json,application/json"
                    style={{ display: 'none' }}
                    onChange={(e) => void handleImportKey(e.target.files?.[0] ?? null)}
                  />
                </label>
              </div>
            </div>
          </div>

          <h2 className="section-title" style={{ marginTop: 22 }}>
            Audit Log
          </h2>
          {state.auditLog.length === 0 ? (
            <p className="muted">No actions recorded yet.</p>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Timestamp</th>
                    <th>Action</th>
                    <th>Target</th>
                    <th>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {state.auditLog.map((entry) => (
                    <tr key={entry.id}>
                      <td className="tabular sub">{new Date(entry.timestampIso).toLocaleString()}</td>
                      <td>
                        <span className="plan-pill">{entry.action}</span>
                      </td>
                      <td>
                        <strong>{entry.target}</strong>
                      </td>
                      <td className="sub">{entry.details}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* --- Shop Edit Modal --- */}
      {editingShop && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={isNewShop ? 'Add shop' : 'Edit shop'}>
          <form className="sheet modal-card" onSubmit={handleSaveShop}>
            <h2 className="section-title">{isNewShop ? 'Add New Shop' : `Edit ${editingShop.name}`}</h2>
            <div className="editor-grid">
              <div className="field">
                <label htmlFor="sf-name">Shop Name *</label>
                <input
                  id="sf-name"
                  required
                  value={editingShop.name}
                  onChange={(e) => setEditingShop({ ...editingShop, name: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="sf-slug">Shop Slug</label>
                <input
                  id="sf-slug"
                  placeholder="auto-generated"
                  value={editingShop.slug}
                  onChange={(e) => setEditingShop({ ...editingShop, slug: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="sf-owner">Owner Name</label>
                <input
                  id="sf-owner"
                  value={editingShop.ownerName}
                  onChange={(e) => setEditingShop({ ...editingShop, ownerName: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="sf-phone">Phone / WhatsApp</label>
                <input
                  id="sf-phone"
                  value={editingShop.phone}
                  onChange={(e) => setEditingShop({ ...editingShop, phone: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="sf-email">Email</label>
                <input
                  id="sf-email"
                  type="email"
                  value={editingShop.email}
                  onChange={(e) => setEditingShop({ ...editingShop, email: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="sf-city">City / State</label>
                <input
                  id="sf-city"
                  value={editingShop.city}
                  onChange={(e) => setEditingShop({ ...editingShop, city: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="sf-plan">Subscription Plan</label>
                <select
                  id="sf-plan"
                  className="select"
                  value={editingShop.planCode}
                  onChange={(e) => {
                    const p = planMap.get(e.target.value);
                    setEditingShop({
                      ...editingShop,
                      planCode: e.target.value,
                      graceDays: p?.graceDays ?? editingShop.graceDays,
                      maxCounters: p?.maxCounters ?? editingShop.maxCounters,
                      maxPrinters: p?.maxPrinters ?? editingShop.maxPrinters,
                    });
                  }}
                >
                  {state.plans.map((p) => (
                    <option key={p.code} value={p.code}>
                      {p.name} ({formatInr(p.priceMonthlyInr)}/mo)
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="sf-expiry">Plan Expiry Date</label>
                <input
                  id="sf-expiry"
                  type="date"
                  value={editingShop.expiresAtIso}
                  onChange={(e) => setEditingShop({ ...editingShop, expiresAtIso: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="sf-grace">Offline Grace Days</label>
                <input
                  id="sf-grace"
                  type="number"
                  min={0}
                  max={30}
                  value={editingShop.graceDays}
                  onChange={(e) => setEditingShop({ ...editingShop, graceDays: Number(e.target.value) })}
                />
              </div>
              <div className="field">
                <label htmlFor="sf-counters">Max Counters / Printers</label>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <input
                    id="sf-counters"
                    type="number"
                    min={1}
                    max={100}
                    value={editingShop.maxCounters}
                    onChange={(e) => setEditingShop({ ...editingShop, maxCounters: Number(e.target.value) })}
                  />
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={editingShop.maxPrinters}
                    onChange={(e) => setEditingShop({ ...editingShop, maxPrinters: Number(e.target.value) })}
                  />
                </div>
              </div>
            </div>
            <div className="field">
              <label htmlFor="sf-notes">Internal Notes</label>
              <textarea
                id="sf-notes"
                className="textarea"
                rows={2}
                value={editingShop.notes}
                onChange={(e) => setEditingShop({ ...editingShop, notes: e.target.value })}
              />
            </div>
            <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setEditingShop(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Save Shop
              </button>
            </div>
          </form>
        </div>
      )}

      {/* --- Plan Edit Modal --- */}
      {editingPlan && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={isNewPlan ? 'Create plan' : 'Edit plan'}>
          <form className="sheet modal-card" onSubmit={handleSavePlan}>
            <h2 className="section-title">{isNewPlan ? 'Create Subscription Plan' : `Edit ${editingPlan.name}`}</h2>
            <div className="editor-grid">
              <div className="field">
                <label htmlFor="pf-name">Plan Name *</label>
                <input
                  id="pf-name"
                  required
                  value={editingPlan.name}
                  onChange={(e) => setEditingPlan({ ...editingPlan, name: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="pf-code">Code</label>
                <input
                  id="pf-code"
                  disabled={!isNewPlan}
                  value={editingPlan.code}
                  onChange={(e) => setEditingPlan({ ...editingPlan, code: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="pf-price">Monthly Price (INR)</label>
                <input
                  id="pf-price"
                  type="number"
                  min={0}
                  value={editingPlan.priceMonthlyInr}
                  onChange={(e) => setEditingPlan({ ...editingPlan, priceMonthlyInr: Number(e.target.value) })}
                />
              </div>
              <div className="field">
                <label htmlFor="pf-duration">Duration Days</label>
                <input
                  id="pf-duration"
                  type="number"
                  min={1}
                  max={3650}
                  value={editingPlan.durationDays}
                  onChange={(e) => setEditingPlan({ ...editingPlan, durationDays: Number(e.target.value) })}
                />
              </div>
              <div className="field">
                <label htmlFor="pf-grace">Grace Days</label>
                <input
                  id="pf-grace"
                  type="number"
                  min={0}
                  max={30}
                  value={editingPlan.graceDays}
                  onChange={(e) => setEditingPlan({ ...editingPlan, graceDays: Number(e.target.value) })}
                />
              </div>
              <div className="field">
                <label htmlFor="pf-limits">Max Counters / Printers</label>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <input
                    id="pf-limits"
                    type="number"
                    min={1}
                    value={editingPlan.maxCounters}
                    onChange={(e) => setEditingPlan({ ...editingPlan, maxCounters: Number(e.target.value) })}
                  />
                  <input
                    type="number"
                    min={1}
                    value={editingPlan.maxPrinters}
                    onChange={(e) => setEditingPlan({ ...editingPlan, maxPrinters: Number(e.target.value) })}
                  />
                </div>
              </div>
            </div>
            <div className="field">
              <label htmlFor="pf-desc">Description</label>
              <input
                id="pf-desc"
                value={editingPlan.description}
                onChange={(e) => setEditingPlan({ ...editingPlan, description: e.target.value })}
              />
            </div>
            <div className="field">
              <span style={{ fontSize: 12, fontWeight: 700 }}>Included Features</span>
              <div className="feat-check-grid">
                {ALL_FEATURES.map((f) => {
                  const checked = editingPlan.features.includes(f.code);
                  return (
                    <label key={f.code} className="check-row">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setEditingPlan({
                            ...editingPlan,
                            features: checked
                              ? editingPlan.features.filter((x) => x !== f.code)
                              : [...editingPlan.features, f.code],
                          })
                        }
                      />
                      <span>{f.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>
            <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-secondary" onClick={() => setEditingPlan(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Save Plan
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}
