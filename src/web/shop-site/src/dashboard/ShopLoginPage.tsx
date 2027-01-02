import { useState } from 'react';
import { CLOUD_API_BASE, type StaffSession } from './types';

type AuthModeTab = 'cloud' | 'pair';

function defaultAuthTab(): AuthModeTab {
  if (typeof window === 'undefined') return 'cloud';
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' ? 'pair' : 'cloud';
}

interface ShopLoginPageProps {
  onSignedIn: (session: StaffSession) => void;
  onBackToShop: () => void;
}

export function ShopLoginPage({ onSignedIn, onBackToShop }: ShopLoginPageProps) {
  const [authTab, setAuthTab] = useState<AuthModeTab>(() => defaultAuthTab());
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [pairingCode, setPairingCode] = useState('');
  const [deviceName, setDeviceName] = useState('Shop Counter Browser');
  const [busy, setBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const handleCloudSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedId = loginId.trim().toLowerCase();
    if (!trimmedId || !password) {
      setAuthError('Enter your Shop Login ID and password provided by PrintMantra.');
      return;
    }

    setBusy(true);
    setAuthError(null);
    try {
      const response = await fetch(`${CLOUD_API_BASE}/api/v1/shop/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ loginId: trimmedId, password }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        token?: string;
        shop?: {
          id?: string;
          slug?: string;
          name?: string;
          planCode?: string;
          planName?: string;
          expiresAtIso?: string;
          daysRemaining?: number;
          graceDays?: number;
          maxCounters?: number;
          maxPrinters?: number;
          features?: string[];
          loginId?: string;
        };
      };

      if (!response.ok || !data.token) {
        setAuthError(data.error ?? `Sign-in failed (HTTP ${response.status}).`);
        return;
      }

      onSignedIn({
        mode: 'cloud',
        role: data.shop?.loginId ?? trimmedId,
        deviceName: data.shop?.name ?? 'Shop Account',
        token: data.token,
        shopId: data.shop?.id,
        shopSlug: data.shop?.slug,
        shopName: data.shop?.name,
        planCode: data.shop?.planCode,
        planName: data.shop?.planName,
        expiresAtIso: data.shop?.expiresAtIso,
        daysRemaining: data.shop?.daysRemaining,
        graceDays: data.shop?.graceDays,
        maxCounters: data.shop?.maxCounters,
        maxPrinters: data.shop?.maxPrinters,
        features: data.shop?.features,
        loginId: data.shop?.loginId ?? trimmedId,
      });
      setPassword('');
    } catch {
      setAuthError('Could not reach PrintMantra Login Server. Check your internet connection or use Browser Demo Mode.');
    } finally {
      setBusy(false);
    }
  };

  const handlePairSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = pairingCode.trim();
    if (!code) {
      setAuthError('Enter the 5-minute pairing code generated inside PrintMantra Desktop.');
      return;
    }

    setBusy(true);
    setAuthError(null);
    try {
      const response = await fetch('/api/v1/auth/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          pairingCode: code,
          deviceName: deviceName.trim() || 'Shop Counter Browser',
          platform: 'web',
        }),
      });

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        setAuthError(
          body?.message ??
            `Pairing failed (HTTP ${response.status}). Make sure PrintSetu.LocalService is running.`,
        );
        return;
      }

      const data = (await response.json()) as {
        accessToken?: string;
        token?: string;
        roleCode?: string;
        role?: string;
      };
      const token = data.accessToken ?? data.token;
      if (!token) {
        setAuthError('Local service responded without a session token.');
        return;
      }

      onSignedIn({
        mode: 'live',
        role: data.roleCode ?? data.role ?? 'counter',
        deviceName: deviceName.trim() || 'Shop Counter Browser',
        token,
      });
      setPairingCode('');
    } catch {
      setAuthError('Cannot reach PrintSetu.LocalService on this address. Use Shop ID & Password or Browser Demo Mode.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page-shell">
      <div className="login-page-topbar">
        <div className="brand-mark">
          <img src="./favicon.svg" alt="" width={28} height={28} style={{ borderRadius: 7, flexShrink: 0 }} />
          <span>PrintMantra Shop Portal</span>
        </div>
        <button type="button" className="btn btn-secondary" onClick={onBackToShop}>
          ← Back to Shop Page
        </button>
      </div>

      <div className="login-page-grid">
        <section className="sheet login-card" aria-label="Shop sign in">
          <div>
            <h1 className="login-title">Sign in to your Shop Dashboard</h1>
            <p className="muted">
              Monitor your Windows print server, live queue, printers, daily ₹ revenue, and all 6 studio tools in one place.
            </p>
          </div>

          <div className="segmented" role="tablist" aria-label="Sign-in method">
            <button
              id="auth-tab-cloud"
              type="button"
              role="tab"
              aria-selected={authTab === 'cloud'}
              className={`seg-btn ${authTab === 'cloud' ? 'selected' : ''}`}
              onClick={() => {
                setAuthTab('cloud');
                setAuthError(null);
              }}
            >
              Shop ID &amp; Password
            </button>
            <button
              id="auth-tab-pair"
              type="button"
              role="tab"
              aria-selected={authTab === 'pair'}
              className={`seg-btn ${authTab === 'pair' ? 'selected' : ''}`}
              onClick={() => {
                setAuthTab('pair');
                setAuthError(null);
              }}
            >
              Local PC Pairing
            </button>
          </div>

          {authError && (
            <div className="alert alert-err" role="alert" style={{ marginBottom: 0 }}>
              {authError}
            </div>
          )}

          {authTab === 'cloud' ? (
            <form onSubmit={(e) => void handleCloudSignIn(e)} className="login-form">
              <div className="field">
                <label htmlFor="shop-login-id">Shop Login ID / Email</label>
                <input
                  id="shop-login-id"
                  value={loginId}
                  placeholder="e.g. sharma-prints"
                  autoComplete="username"
                  autoFocus
                  onChange={(e) => setLoginId(e.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="shop-login-password">Password</label>
                <div className="password-wrap">
                  <input
                    id="shop-login-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    placeholder="Enter shop password"
                    autoComplete="current-password"
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn-link password-toggle"
                    onClick={() => setShowPassword((prev) => !prev)}
                  >
                    {showPassword ? 'Hide' : 'Show'}
                  </button>
                </div>
              </div>

              <button id="btn-shop-cloud-signin" type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? 'Signing in…' : 'Sign In to Dashboard'}
              </button>
            </form>
          ) : (
            <form onSubmit={(e) => void handlePairSignIn(e)} className="login-form">
              <p className="muted">
                Generate a single-use 5-minute pairing code inside <strong>PrintMantra Desktop → Service &amp; Pairing</strong> to control your local PC directly on Wi-Fi.
              </p>

              <div className="field">
                <label htmlFor="pair-code-input">One-Time Pairing Code</label>
                <input
                  id="pair-code-input"
                  value={pairingCode}
                  placeholder="Enter 6–8 digit code"
                  autoComplete="one-time-code"
                  onChange={(e) => setPairingCode(e.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="pair-device-name">Device Label</label>
                <input
                  id="pair-device-name"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                />
              </div>

              <button id="btn-shop-pair-signin" type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? 'Verifying…' : 'Connect to Local PC'}
              </button>
            </form>
          )}
        </section>

        <aside className="sheet login-aside">
          <div>
            <span className="dash-kicker">Synced With Windows PC Software</span>
            <h2 className="section-title" style={{ marginTop: 6 }}>
              Your print counter at a glance — anywhere
            </h2>
            <p className="muted">
              Once your Windows PC is connected from <strong>PrintMantra Desktop → Dashboard Sync</strong>, your dashboard updates automatically every 30 seconds.
            </p>
          </div>

          <ul className="login-highlights">
            <li>
              <strong>Live PC &amp; Printer Status</strong>
              <span>See online status, SQLite &amp; vault health, and connected printers.</span>
            </li>
            <li>
              <strong>Queue &amp; Daily Revenue</strong>
              <span>Track pending, printing, completed jobs, and today’s earnings in ₹.</span>
            </li>
            <li>
              <strong>Subscription &amp; Limits</strong>
              <span>View active plan, expiry countdown, counter and printer allowances.</span>
            </li>
            <li>
              <strong>All 6 Built-In Tools</strong>
              <span>PDF Editor, Scan Mode, Enhance, Resume Maker, Passport AI &amp; ID Card A4.</span>
            </li>
          </ul>

          <div className="login-demo-box">
            <span className="muted">Want to try the tools without signing in?</span>
            <button
              id="btn-shop-demo-mode"
              type="button"
              className="btn btn-secondary"
              onClick={() =>
                onSignedIn({
                  mode: 'demo',
                  role: 'local-browser',
                  deviceName: 'Browser Preview',
                })
              }
            >
              Open Browser Demo Mode →
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
}
