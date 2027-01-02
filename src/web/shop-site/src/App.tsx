import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  buildCustomerQrUrl,
  buildTelHref,
  buildWhatsAppHref,
  formatMoney,
  isSafeHttpUrl,
  validateImportedConfigJson,
  verifySignedEnvelopeSignature,
} from './config';
import { DEFAULT_SHOP_CONFIG, type ShopSiteConfig, type SignedShopProfileEnvelope } from './types';
import { ShopDashboard } from './dashboard/ShopDashboard';
import { ShopLoginPage } from './dashboard/ShopLoginPage';
import {
  CLOUD_API_BASE,
  loadSavedSession,
  saveSession,
  type StaffSession,
  type StaffToolId,
} from './dashboard/types';

const VALID_TOOLS: StaffToolId[] = ['pdf', 'scan', 'enhance', 'resume', 'passport', 'idcard', 'batch', 'compress', 'signature', 'converter'];

function readInitialTool(): StaffToolId | null {
  if (typeof window === 'undefined') return null;
  const raw = new URLSearchParams(window.location.search).get('tool')?.toLowerCase() ?? '';
  return VALID_TOOLS.includes(raw as StaffToolId) ? (raw as StaffToolId) : null;
}

function readInitialPortalOpen(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return (
    params.get('view')?.toLowerCase() === 'login' ||
    params.get('login') === '1' ||
    params.get('view')?.toLowerCase() === 'dashboard' ||
    readInitialTool() !== null
  );
}

export function App() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const initialTool = useMemo(() => readInitialTool(), []);
  const [config, setConfig] = useState<ShopSiteConfig>(DEFAULT_SHOP_CONFIG);
  const [selectedCounterCode, setSelectedCounterCode] = useState<string>('');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [editMode, setEditMode] = useState(false);
  const [portalOpen, setPortalOpen] = useState<boolean>(() => readInitialPortalOpen());
  const [session, setSession] = useState<StaffSession | null>(() => loadSavedSession());
  const [statusMessage, setStatusMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Attempt optional live read from same-origin public shop endpoint if hosted on PrintSetu.LocalService.
  useEffect(() => {
    const slug = new URLSearchParams(window.location.search).get('shop');
    if (!slug) return;

    fetch(`/api/v1/public/shops/${encodeURIComponent(slug)}`, { headers: { Accept: 'application/json' } })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data) return;
        let openingHours = DEFAULT_SHOP_CONFIG.openingHours;
        try {
          const parsed = JSON.parse(data.openingHoursJson || '{}');
          if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) {
            openingHours = parsed;
          }
        } catch {
          // Keep defaults if hours JSON is empty/malformed.
        }
        setConfig((prev) => ({
          ...prev,
          slug: data.slug,
          name: data.name,
          address: data.address || prev.address,
          phone: data.phone || '',
          whatsApp: data.whatsApp || '',
          supportInfo: data.supportInfo || prev.supportInfo,
          currencyCode: data.currencyCode || 'INR',
          openingHours,
          counters: Array.isArray(data.counters) && data.counters.length > 0 ? data.counters : prev.counters,
          services: Array.isArray(data.services) && data.services.length > 0 ? data.services : prev.services,
          priceRules: Array.isArray(data.priceRules) ? data.priceRules : prev.priceRules,
        }));
      })
      .catch(() => {
        // Standalone static mode continues cleanly without local server access.
      });
  }, []);

  const activeSlug = session?.shopSlug?.trim() || config.slug;
  const qrUrl = useMemo(
    () => buildCustomerQrUrl(config.customerPageBaseUrl, activeSlug, selectedCounterCode || null),
    [config.customerPageBaseUrl, activeSlug, selectedCounterCode],
  );

  // Generate QR locally with zero external QR API requests.
  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(qrUrl, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 320,
      color: { dark: '#17191D', light: '#FFFFFF' },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });

    return () => {
      cancelled = true;
    };
  }, [qrUrl]);

  const telHref = buildTelHref(config.phone);
  const waHref = buildWhatsAppHref(config.whatsApp);
  const safeMapHref = isSafeHttpUrl(config.mapUrl) ? config.mapUrl.trim() : null;

  const handleExportJson = () => {
    const json = JSON.stringify(config, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `printsetu-shop-${config.slug || 'profile'}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusMessage({ kind: 'ok', text: 'Exported public shop configuration JSON (zero secrets included).' });
  };

  const handleImportJson = async (file: File | null) => {
    if (!file) return;
    setStatusMessage(null);

    try {
      const text = await file.text();
      const validated = validateImportedConfigJson(text);
      if (!validated.ok) {
        setStatusMessage({ kind: 'err', text: validated.error });
        return;
      }

      if (validated.signedKeyId) {
        const envelope = JSON.parse(text) as SignedShopProfileEnvelope;
        const sigOk = await verifySignedEnvelopeSignature(envelope);
        if (!sigOk) {
          setStatusMessage({ kind: 'err', text: 'Signed shop profile signature verification FAILED. Import rejected.' });
          return;
        }
      }

      setConfig((prev) => ({
        ...prev,
        ...validated.config,
      }));

      setStatusMessage({
        kind: 'ok',
        text: validated.signedKeyId
          ? `Imported & cryptographically verified signed profile (keyId: ${validated.signedKeyId}).`
          : 'Imported public shop profile for local preview.',
      });
    } catch {
      setStatusMessage({ kind: 'err', text: 'Could not read configuration file.' });
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSignedIn = (next: StaffSession) => {
    saveSession(next);
    setSession(next);
    setPortalOpen(true);
    setEditMode(false);
    setStatusMessage(null);
  };

  const handleUpdateSession = (next: StaffSession) => {
    saveSession(next);
    setSession(next);
  };

  const handleSignOut = () => {
    if (session?.mode === 'cloud' && session.token) {
      void fetch(`${CLOUD_API_BASE}/api/v1/shop/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.token}` },
      }).catch(() => {});
    }
    saveSession(null);
    setSession(null);
  };

  const handleSessionExpired = (message: string) => {
    saveSession(null);
    setSession(null);
    setStatusMessage({ kind: 'err', text: message });
  };

  if (portalOpen) {
    if (!session) {
      return (
        <ShopLoginPage
          onSignedIn={handleSignedIn}
          onBackToShop={() => setPortalOpen(false)}
        />
      );
    }

    return (
      <ShopDashboard
        session={session}
        config={config}
        qrDataUrl={qrDataUrl}
        qrUrl={qrUrl}
        initialTab={initialTool ? 'tools' : 'overview'}
        initialTool={initialTool ?? 'pdf'}
        onUpdateSession={handleUpdateSession}
        onSessionExpired={handleSessionExpired}
        onSignOut={handleSignOut}
        onOpenPublicSite={() => setPortalOpen(false)}
      />
    );
  }

  return (
    <main className="site-shell">
      <div className="topbar no-print">
        <div className="brand-mark">
          <img src="./favicon.svg" alt="" width={24} height={24} style={{ borderRadius: 6, flexShrink: 0 }} />
          <span>PrintMantra Shop Profile</span>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            id="btn-shop-login"
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setPortalOpen(true);
              setEditMode(false);
            }}
          >
            {session ? 'Open Shop Dashboard' : 'Shop Login'}
          </button>
          <button
            id="btn-toggle-editor"
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setEditMode((v) => !v);
            }}
          >
            {editMode ? 'Close Editor' : 'Edit & Preview'}
          </button>
          <button id="btn-print-qr" type="button" className="btn btn-secondary" onClick={() => window.print()}>
            Print QR Standee
          </button>
        </div>
      </div>

      {editMode && (
        <section className="sheet no-print" aria-label="Shop profile editor">
          <h2 className="section-title">Admin Edit &amp; Offline Config Export/Import</h2>
          <p className="muted" style={{ marginBottom: 14 }}>
            Edits preview immediately here. Cloud-disabled shops exchange signed JSON envelopes via the Windows
            PrintMantra Admin API (this static page never bypasses authentication to write shop data).
          </p>

          {statusMessage && (
            <div className={`alert ${statusMessage.kind === 'ok' ? 'alert-ok' : 'alert-err'}`} role="status">
              {statusMessage.text}
            </div>
          )}

          <div className="editor-grid">
            <div className="field">
              <label htmlFor="edit-name">Shop Name</label>
              <input
                id="edit-name"
                value={config.name}
                onChange={(e) => setConfig((p) => ({ ...p, name: e.target.value }))}
              />
            </div>
            <div className="field">
              <label htmlFor="edit-slug">Public Slug</label>
              <input
                id="edit-slug"
                value={config.slug}
                onChange={(e) => setConfig((p) => ({ ...p, slug: e.target.value.trim() }))}
              />
            </div>
            <div className="field">
              <label htmlFor="edit-address">Address</label>
              <input
                id="edit-address"
                value={config.address}
                onChange={(e) => setConfig((p) => ({ ...p, address: e.target.value }))}
              />
            </div>
            <div className="field">
              <label htmlFor="edit-qr-base">QR Customer Page Base URL</label>
              <input
                id="edit-qr-base"
                value={config.customerPageBaseUrl}
                onChange={(e) => setConfig((p) => ({ ...p, customerPageBaseUrl: e.target.value }))}
              />
            </div>
            <div className="field">
              <label htmlFor="edit-phone">Phone</label>
              <input
                id="edit-phone"
                value={config.phone}
                onChange={(e) => setConfig((p) => ({ ...p, phone: e.target.value }))}
              />
            </div>
            <div className="field">
              <label htmlFor="edit-wa">WhatsApp (digits w/ country code)</label>
              <input
                id="edit-wa"
                value={config.whatsApp}
                onChange={(e) => setConfig((p) => ({ ...p, whatsApp: e.target.value }))}
              />
            </div>
          </div>

          <div className="field" style={{ marginBottom: 14 }}>
            <label htmlFor="edit-map">Map / Location URL (https://)</label>
            <input
              id="edit-map"
              value={config.mapUrl}
              onChange={(e) => setConfig((p) => ({ ...p, mapUrl: e.target.value }))}
            />
          </div>

          <div className="action-row" style={{ marginTop: 0 }}>
            <button id="btn-export-json" type="button" className="btn btn-primary" onClick={handleExportJson}>
              Export Public JSON
            </button>
            <label htmlFor="import-config-file" className="btn btn-secondary">
              Import Signed / JSON Config
              <input
                ref={fileInputRef}
                id="import-config-file"
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={(e) => void handleImportJson(e.target.files?.[0] ?? null)}
              />
            </label>
          </div>
        </section>
      )}

      {/* Hero + Scannable QR */}
      <section className="sheet hero">
        <div className="no-print">
          <span className={`availability ${config.isOpenNow ? 'open' : 'closed'}`}>
            {config.isOpenNow ? 'Open for Printing' : 'Currently Closed'}
          </span>
          <h1 className="hero-title">{config.name}</h1>
          <p className="hero-address">{config.address}</p>

          <div className="action-row">
            <a id="cta-start-printing" className="btn btn-primary" href={qrUrl}>
              Start Printing Now
            </a>
            {telHref && (
              <a className="btn btn-secondary" href={telHref}>
                Call Shop
              </a>
            )}
            {waHref && (
              <a className="btn btn-secondary" href={waHref} target="_blank" rel="noopener noreferrer">
                WhatsApp
              </a>
            )}
            {safeMapHref && (
              <a className="btn btn-secondary" href={safeMapHref} target="_blank" rel="noopener noreferrer">
                Directions
              </a>
            )}
          </div>
        </div>

        <div className="qr-card" aria-label="Scan to print QR code">
          <div style={{ fontWeight: 700, fontSize: 15 }}>
            {selectedCounterCode ? `Scan for Counter ${selectedCounterCode}` : 'Scan to Print'}
          </div>
          {config.counters.length > 0 && (
            <div className="counter-tabs no-print">
              <button
                type="button"
                className={`tab-btn ${selectedCounterCode === '' ? 'active' : ''}`}
                onClick={() => setSelectedCounterCode('')}
              >
                Shop QR
              </button>
              {config.counters.map((c) => (
                <button
                  type="button"
                  key={c.id}
                  className={`tab-btn ${selectedCounterCode === c.code ? 'active' : ''}`}
                  onClick={() => setSelectedCounterCode(c.code)}
                >
                  {c.name}
                </button>
              ))}
            </div>
          )}
          {qrDataUrl ? (
            <img src={qrDataUrl} alt={`QR code for ${config.name}`} className="qr-img" />
          ) : (
            <div className="qr-img" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              Generating…
            </div>
          )}
          <div className="qr-url">{qrUrl}</div>
          <div className="muted" style={{ fontSize: 11 }}>
            Contains public shop/counter link only — zero credentials or secrets.
          </div>
        </div>
      </section>

      <div className="grid-2 no-print">
        <section className="sheet">
          <h2 className="section-title">Services</h2>
          <ul className="service-list">
            {config.services.map((svc) => (
              <li className="service-item" key={svc.id}>
                <strong>{svc.name}</strong>
                <span>{svc.description}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="sheet">
          <h2 className="section-title">Standard Pricing</h2>
          <ul className="rate-list">
            {config.priceRules.length === 0 && <li className="muted">Rates available at counter.</li>}
            {config.priceRules.map((rule) => (
              <li className="row-item" key={rule.id}>
                <span>
                  {rule.paperSize} • {rule.isColour ? 'Colour' : 'B&W'} • {rule.isDuplex ? 'Duplex' : 'Single-sided'}
                </span>
                <strong className="tabular">{formatMoney(rule.unitPricePaise, rule.currencyCode)} / pg</strong>
              </li>
            ))}
          </ul>
          <p className="muted" style={{ marginTop: 12 }}>
            Final authoritative quote is always calculated by the shop print server before confirmation.
          </p>
        </section>
      </div>

      <div className="grid-2 no-print">
        <section className="sheet">
          <h2 className="section-title">How It Works</h2>
          <ol className="steps-list">
            {config.instructions.map((text, idx) => (
              <li className="step-row" key={idx}>
                <span className="step-num">{idx + 1}</span>
                <span>{text}</span>
              </li>
            ))}
          </ol>
        </section>

        <section className="sheet">
          <h2 className="section-title">Opening Hours &amp; Help</h2>
          <ul className="hours-list">
            {Object.entries(config.openingHours).map(([day, hours]) => (
              <li className="row-item" key={day}>
                <span>{day}</span>
                <strong className="tabular">{hours}</strong>
              </li>
            ))}
          </ul>
          <p className="muted" style={{ marginTop: 12 }}>
            {config.supportInfo}
          </p>
        </section>
      </div>

      <section className="sheet no-print">
        <h2 className="section-title">Shop Gallery</h2>
        {config.gallery.length === 0 ? (
          <p className="muted">No gallery photos added yet.</p>
        ) : (
          <div className="gallery-grid">
            {config.gallery.map((item, idx) => (
              <figure className="gallery-card" key={`${item.url}-${idx}`}>
                <img src={item.url} alt={item.caption} loading="lazy" />
                <figcaption>{item.caption}</figcaption>
              </figure>
            ))}
          </div>
        )}
      </section>

      <footer className="footer no-print">
        Powered by PrintMantra • Local-first printing with zero mandatory customer registration
      </footer>
    </main>
  );
}
