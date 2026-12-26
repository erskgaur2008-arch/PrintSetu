import { useState } from 'react';
import { EnhanceTool } from './EnhanceTool';
import { IdCardTool } from './IdCardTool';
import { PassportPhotoTool } from './PassportPhotoTool';
import { PdfEditorTool } from './PdfEditorTool';
import { ResumeMakerTool } from './ResumeMakerTool';
import { ScanModeTool } from './ScanModeTool';
import { BUILT_IN_PHOTO_PRESETS } from './sheetLayout';

export type StaffToolId = 'pdf' | 'scan' | 'enhance' | 'resume' | 'passport' | 'idcard';

interface StaffSession {
  mode: 'live' | 'demo';
  role: string;
  deviceName: string;
  token?: string;
}

const SESSION_KEY = 'printsetu_staff_session_v1';

const TOOL_TABS: Array<{ id: StaffToolId; label: string }> = [
  { id: 'pdf', label: 'PDF Editor' },
  { id: 'scan', label: 'Scan Mode' },
  { id: 'enhance', label: 'Enhance' },
  { id: 'resume', label: 'Resume Maker' },
  { id: 'passport', label: 'Passport Photo' },
  { id: 'idcard', label: 'ID Card A4' },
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

  const handlePairSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = pairingCode.trim();
    if (!code) {
      setAuthError('Enter the 5-minute pairing code generated inside PrintSetu Desktop.');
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
        'Cannot reach PrintSetu.LocalService on this address. Use "Open Browser Demo Mode" below to run the offline tools directly.',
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
            <span className={session.mode === 'live' ? 'status-mini ok' : 'status-mini'}>
              {session.mode === 'live' ? `Paired (${session.role})` : 'Browser Demo Mode'}
            </span>
          )}
          {session && (
            <button type="button" className="btn btn-secondary" onClick={() => persistSession(null)}>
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
          <form className="control-card" onSubmit={(e) => void handlePairSignIn(e)}>
            <h3 style={{ margin: '0 0 6px', fontSize: 15 }}>Sign In to Windows Print Server</h3>
            <p className="muted" style={{ marginBottom: 10 }}>
              Generate a single-use 5-minute pairing code inside <strong>PrintSetu Desktop → Diagnostics</strong>{' '}
              and enter it here. Zero hardcoded passwords.
            </p>

            {authError && (
              <div className="alert alert-err" role="alert">
                {authError}
              </div>
            )}

            <div className="field" style={{ marginBottom: 10 }}>
              <label htmlFor="pair-code-input">One-Time Pairing Code</label>
              <input
                id="pair-code-input"
                value={pairingCode}
                placeholder="Enter 6–8 digit code"
                autoComplete="one-time-code"
                onChange={(e) => setPairingCode(e.target.value)}
              />
            </div>

            <div className="field" style={{ marginBottom: 12 }}>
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

          <div className="control-card" style={{ justifyContent: 'space-between' }}>
            <div>
              <h3 style={{ margin: '0 0 6px', fontSize: 15 }}>Offline / Preview Tools Access</h3>
              <p className="muted" style={{ marginBottom: 12 }}>
                Using GitHub Pages or testing without a connected shop PC? Open all 6 browser-side tools in{' '}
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
                availablePaperSizes={['4x6', 'A4']}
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
          </div>
        </div>
      )}
    </section>
  );
}
