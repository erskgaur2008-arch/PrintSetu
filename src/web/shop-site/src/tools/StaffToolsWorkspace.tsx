import { useEffect, useState } from 'react';
import { BatchPhotoTool } from './BatchPhotoTool';
import { EnhanceTool } from './EnhanceTool';
import { FileCompressorTool } from './FileCompressorTool';
import { IdCardTool } from './IdCardTool';
import { ImageConverterTool } from './ImageConverterTool';
import { PassportPhotoTool } from './PassportPhotoTool';
import { PdfEditorTool } from './PdfEditorTool';
import { ResumeMakerTool } from './ResumeMakerTool';
import { ScanModeTool } from './ScanModeTool';
import { SignatureTool } from './SignatureTool';
import { BUILT_IN_PHOTO_PRESETS } from './sheetLayout';

export type StaffToolId = 'pdf' | 'scan' | 'enhance' | 'resume' | 'passport' | 'idcard' | 'batch' | 'compress' | 'signature' | 'converter';

type AuthModeTab = 'cloud' | 'pair';

interface StaffSession {
  mode: 'cloud' | 'live' | 'demo';
  role: string;
  deviceName: string;
  token?: string;
  shopName?: string;
  planName?: string;
  expiresAtIso?: string;
}

const SESSION_KEY = 'printsetu_staff_session_v1';
const CLOUD_API_BASE = 'https://printsetu-admin-cloud-556215778605.asia-east1.run.app';

function defaultAuthTab(): AuthModeTab {
  if (typeof window === 'undefined') return 'cloud';
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' ? 'pair' : 'cloud';
}

const TOOL_TABS: Array<{ id: StaffToolId; label: string }> = [
  { id: 'pdf', label: 'PDF Editor' },
  { id: 'scan', label: 'Scan Mode' },
  { id: 'enhance', label: 'Enhance' },
  { id: 'resume', label: 'Resume Maker' },
  { id: 'passport', label: 'Passport Photo' },
  { id: 'idcard', label: 'ID Card A4' },
  { id: 'batch', label: 'Batch Name/Date' },
  { id: 'compress', label: 'KB Compressor' },
  { id: 'signature', label: 'Signature' },
  { id: 'converter', label: 'Image Converter' },
];

function loadSavedSession(): StaffSession | null {
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as StaffSession;
  } catch {
    return null;
  }
}

interface StaffToolsWorkspaceProps {
  initialTool?: StaffToolId;
  onClose: () => void;
}

export function StaffToolsWorkspace({ initialTool = 'pdf', onClose }: StaffToolsWorkspaceProps) {
  const [session, setSession] = useState<StaffSession | null>(() => loadSavedSession());
  const [activeTool, setActiveTool] = useState<StaffToolId>(initialTool);
  const [authTab, setAuthTab] = useState<AuthModeTab>(() => defaultAuthTab());
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [pairingCode, setPairingCode] = useState('');
  const [deviceName, setDeviceName] = useState('Shop Counter Browser');
  const [busy, setBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const persistSession = (next: StaffSession | null) => {
    setSession(next);
    try {
      if (!next) {
        window.sessionStorage.removeItem(SESSION_KEY);
      } else {
        window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(next));
      }
    } catch {
      // Ignore storage unavailability.
    }
  };

  useEffect(() => {
    if (!session || session.mode !== 'cloud' || !session.token) return;
    let active = true;
    fetch(`${CLOUD_API_BASE}/api/v1/shop/me`, {
      headers: { Authorization: `Bearer ${session.token}` },
    })
      .then(async (res) => {
        if (!active) return;
        if (res.status === 401 || res.status === 403) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          persistSession(null);
          setAuthError(body?.error ?? 'Your shop session expired or was revoked. Please sign in again.');
          return;
        }
        if (res.ok) {
          const data = (await res.json()) as {
            shop?: { name?: string; planName?: string; expiresAtIso?: string; loginId?: string };
          };
          if (data.shop) {
            persistSession({
              ...session,
              role: data.shop.loginId ?? session.role,
              shopName: data.shop.name ?? session.shopName,
              planName: data.shop.planName ?? session.planName,
              expiresAtIso: data.shop.expiresAtIso ?? session.expiresAtIso,
            });
          }
        }
      })
      .catch(() => {
        // Keep session intact on transient network failure.
      });
    return () => {
      active = false;
    };
    // Verify once on initial mount for restored cloud session tokens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
        shop?: { name?: string; planName?: string; expiresAtIso?: string; loginId?: string };
      };
      if (!response.ok || !data.token) {
        setAuthError(data.error ?? `Sign-in failed (HTTP ${response.status}).`);
        return;
      }

      persistSession({
        mode: 'cloud',
        role: data.shop?.loginId ?? trimmedId,
        deviceName: data.shop?.name ?? 'Cloud Shop Account',
        token: data.token,
        shopName: data.shop?.name,
        planName: data.shop?.planName,
        expiresAtIso: data.shop?.expiresAtIso,
      });
      setPassword('');
    } catch {
      setAuthError('Could not reach PrintMantra Cloud Login. Check your internet connection or use Browser Demo Mode.');
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = () => {
    if (session?.mode === 'cloud' && session.token) {
      void fetch(`${CLOUD_API_BASE}/api/v1/shop/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.token}` },
      }).catch(() => {});
    }
    persistSession(null);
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
            `Pairing failed (HTTP ${response.status}). Make sure PrintSetu.LocalService is running or use Browser Demo Mode.`,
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

      persistSession({
        mode: 'live',
        role: data.roleCode ?? data.role ?? 'counter',
        deviceName: deviceName.trim() || 'Shop Counter Browser',
        token,
      });
      setPairingCode('');
    } catch {
      setAuthError(
        'Cannot reach PrintSetu.LocalService on this address. Use Cloud Shop Login or "Open Browser Demo Mode".',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadGeneratedSheet = async (file: File) => {
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    a.click();
    URL.revokeObjectURL(url);
    setToast(`Saved print-ready 300-DPI sheet "${file.name}".`);
    window.setTimeout(() => setToast(null), 5000);
  };

  const sessionLabel =
    session?.mode === 'cloud'
      ? `${session.shopName ?? session.role}${session.planName ? ` • ${session.planName}` : ''}`
      : session?.mode === 'live'
        ? `Paired (${session.role})`
        : 'Browser Demo Mode';

  return (
    <section className="sheet no-print" aria-label="Shop login and staff tools workspace">
      <div className="control-card-head" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 10 }}>
        <div>
          <div className="brand-mark">
            <span className="brand-dot" aria-hidden="true" />
            <span>Shop Login &amp; Tools Studio</span>
          </div>
          <h2 className="section-title" style={{ marginTop: 4, marginBottom: 0 }}>
            {session ? 'Counter & Admin Toolkit' : 'Shop Staff Sign In'}
          </h2>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {session && (
            <span className={session.mode === 'demo' ? 'status-mini' : 'status-mini ok'}>
              {sessionLabel}
            </span>
          )}
          {session && (
            <button type="button" className="btn btn-secondary" onClick={handleSignOut}>
              Sign Out
            </button>
          )}
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Back to Shop Page
          </button>
        </div>
      </div>

      {!session ? (
        <div className="login-grid">
          <div className="control-card">
            <div className="segmented" role="tablist" aria-label="Shop sign-in method">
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
                Local Pairing Code
              </button>
            </div>

            {authError && (
              <div className="alert alert-err" role="alert">
                {authError}
              </div>
            )}

            {authTab === 'cloud' ? (
              <form onSubmit={(e) => void handleCloudSignIn(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div>
                  <h3 style={{ margin: '0 0 4px', fontSize: 15 }}>Sign In with Shop Account</h3>
                  <p className="muted">
                    Use the Login ID and password created for your shop by PrintMantra.
                  </p>
                </div>

                <div className="field">
                  <label htmlFor="shop-login-id">Login ID / Email</label>
                  <input
                    id="shop-login-id"
                    value={loginId}
                    placeholder="e.g. sharma-prints"
                    autoComplete="username"
                    onChange={(e) => setLoginId(e.target.value)}
                  />
                </div>

                <div className="field">
                  <label htmlFor="shop-login-password">Password</label>
                  <input
                    id="shop-login-password"
                    type="password"
                    value={password}
                    placeholder="Enter shop password"
                    autoComplete="current-password"
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </div>

                <button id="btn-shop-cloud-signin" type="submit" className="btn btn-primary" disabled={busy}>
                  {busy ? 'Signing in…' : 'Sign In to Shop Portal'}
                </button>
              </form>
            ) : (
              <form onSubmit={(e) => void handlePairSignIn(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div>
                  <h3 style={{ margin: '0 0 4px', fontSize: 15 }}>Sign In to Windows Print Server</h3>
                  <p className="muted">
                    Generate a single-use 5-minute pairing code inside <strong>PrintMantra Desktop → Diagnostics</strong>{' '}
                    and enter it here.
                  </p>
                </div>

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
                  {busy ? 'Verifying…' : 'Sign In with Pairing Code'}
                </button>
              </form>
            )}
          </div>

          <div className="control-card" style={{ justifyContent: 'space-between' }}>
            <div>
              <h3 style={{ margin: '0 0 6px', fontSize: 15 }}>Offline / Preview Tools Access</h3>
              <p className="muted" style={{ marginBottom: 12 }}>
                Testing without a shop login or connected shop PC? Open all 6 browser-side tools in{' '}
                <strong>Browser Demo Mode</strong>. All PDFs, scans, photos, and resumes stay strictly on this
                device and never bypass server authentication.
              </p>
              <ul className="muted" style={{ margin: '0 0 14px', paddingLeft: 18 }}>
                <li>PDF Editor (reorder, rotate, merge, split, watermark)</li>
                <li>Scan Mode (camera/photos → auto-crop → multi-page PDF)</li>
                <li>Enhance (Auto-Level, Clean Scan B&amp;W, Magic Colour)</li>
                <li>Resume Maker (live A4 preview → vector PDF)</li>
                <li>Passport Size Photo (AI background remover)</li>
                <li>ID Card Front + Back on A4 (Top Centre default)</li>
              </ul>
            </div>
            <button
              id="btn-shop-demo-mode"
              type="button"
              className="btn btn-secondary"
              onClick={() =>
                persistSession({
                  mode: 'demo',
                  role: 'local-browser',
                  deviceName: 'Browser Preview',
                })
              }
            >
              Open Browser Demo Mode →
            </button>
          </div>
        </div>
      ) : (
        <div className="tool-panel">
          {toast && (
            <div className="alert alert-ok" role="status">
              {toast}
            </div>
          )}

          <div className="staff-tabs" role="tablist" aria-label="Staff tools">
            {TOOL_TABS.map((t) => (
              <button
                key={t.id}
                id={`staff-tab-${t.id}`}
                type="button"
                role="tab"
                aria-selected={activeTool === t.id}
                className={`mode-tab ${activeTool === t.id ? 'active' : ''}`}
                onClick={() => setActiveTool(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div style={{ marginTop: 6 }}>
            {activeTool === 'pdf' && <PdfEditorTool />}
            {activeTool === 'scan' && <ScanModeTool />}
            {activeTool === 'enhance' && <EnhanceTool />}
            {activeTool === 'resume' && <ResumeMakerTool />}
            {activeTool === 'passport' && (
              <PassportPhotoTool
                presets={BUILT_IN_PHOTO_PRESETS}
                availablePaperSizes={['4x6', '5x7', '6x8', '8x10', 'A4', 'A3']}
                busy={false}
                onSheetReady={handleDownloadGeneratedSheet}
              />
            )}
            {activeTool === 'idcard' && (
              <IdCardTool
                availablePaperSizes={['A4']}
                busy={false}
                onSheetReady={handleDownloadGeneratedSheet}
              />
            )}
            {activeTool === 'batch' && <BatchPhotoTool />}
            {activeTool === 'compress' && <FileCompressorTool />}
            {activeTool === 'signature' && <SignatureTool />}
            {activeTool === 'converter' && <ImageConverterTool />}
          </div>
        </div>
      )}
    </section>
  );
}
