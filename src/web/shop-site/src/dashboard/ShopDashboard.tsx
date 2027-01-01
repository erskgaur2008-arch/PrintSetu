import { useCallback, useEffect, useState } from 'react';
import { formatMoney } from '../config';
import { BatchPhotoTool } from '../tools/BatchPhotoTool';
import { EnhanceTool } from '../tools/EnhanceTool';
import { FileCompressorTool } from '../tools/FileCompressorTool';
import { IdCardTool } from '../tools/IdCardTool';
import { PassportPhotoTool } from '../tools/PassportPhotoTool';
import { PdfEditorTool } from '../tools/PdfEditorTool';
import { ResumeMakerTool } from '../tools/ResumeMakerTool';
import { ScanModeTool } from '../tools/ScanModeTool';
import { SignatureTool } from '../tools/SignatureTool';
import { BUILT_IN_PHOTO_PRESETS } from '../tools/sheetLayout';
import type { ShopSiteConfig } from '../types';
import { filterPhysicalPrinters } from './printerFilter';
import {
  CLOUD_API_BASE,
  formatInrFromPaise,
  formatJobStatus,
  formatRelativeSeconds,
  jobStatusTone,
  WINDOWS_MSI_DOWNLOAD_URL,
  type CloudDashboardResponse,
  type PcSyncSnapshot,
  type StaffSession,
  type StaffToolId,
  type SyncedJob,
  type SyncedPrinter,
} from './types';

type DashboardTab = 'overview' | 'queue' | 'tools' | 'profile' | 'sync';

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
];

interface ShopDashboardProps {
  session: StaffSession;
  config: ShopSiteConfig;
  qrDataUrl: string;
  qrUrl: string;
  initialTab?: DashboardTab;
  initialTool?: StaffToolId;
  onUpdateSession: (next: StaffSession) => void;
  onSessionExpired: (message: string) => void;
  onSignOut: () => void;
  onOpenPublicSite: () => void;
}

export function ShopDashboard({
  session,
  config,
  qrDataUrl,
  qrUrl,
  initialTab = 'overview',
  initialTool = 'pdf',
  onUpdateSession,
  onSessionExpired,
  onSignOut,
  onOpenPublicSite,
}: ShopDashboardProps) {
  const [tab, setTab] = useState<DashboardTab>(initialTab);
  const [activeTool, setActiveTool] = useState<StaffToolId>(initialTool);
  const [cloudData, setCloudData] = useState<CloudDashboardResponse | null>(null);
  const [localSync, setLocalSync] = useState<PcSyncSnapshot | null>(null);
  const [loading, setLoading] = useState(session.mode !== 'demo');
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 4500);
  };

  const fetchCloudDashboard = useCallback(async () => {
    if (session.mode !== 'cloud' || !session.token) return;
    try {
      const res = await fetch(`${CLOUD_API_BASE}/api/v1/shop/dashboard`, {
        headers: { Authorization: `Bearer ${session.token}` },
      });
      if (res.status === 401 || res.status === 403) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        onSessionExpired(body?.error ?? 'Your shop session expired or was revoked. Please sign in again.');
        return;
      }
      if (!res.ok) {
        setRefreshError(`Could not refresh dashboard (HTTP ${res.status}).`);
        return;
      }
      const data = (await res.json()) as CloudDashboardResponse;
      setCloudData(data);
      setRefreshError(null);
      onUpdateSession({
        ...session,
        shopId: data.shop.id,
        shopSlug: data.shop.slug,
        shopName: data.shop.name,
        planCode: data.shop.planCode,
        planName: data.shop.planName,
        expiresAtIso: data.shop.expiresAtIso,
        daysRemaining: data.shop.daysRemaining,
        graceDays: data.shop.graceDays,
        maxCounters: data.shop.maxCounters,
        maxPrinters: data.shop.maxPrinters,
        features: data.shop.features,
        loginId: data.shop.loginId,
      });
    } catch {
      setRefreshError('Temporary network error while syncing dashboard.');
    } finally {
      setLoading(false);
    }
    // Intentionally omit session object identity to avoid refetch loops.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.mode, session.token]);

  const fetchLocalDashboard = useCallback(async () => {
    if (session.mode !== 'live' || !session.token) return;
    const headers = { Authorization: `Bearer ${session.token}`, Accept: 'application/json' };
    try {
      const [healthRes, jobsRes, printersRes, reportRes] = await Promise.all([
        fetch('/health', { headers: { Accept: 'application/json' } }),
        fetch('/api/v1/staff/jobs?limit=20', { headers }),
        fetch('/api/v1/staff/printers', { headers }),
        fetch('/api/v1/staff/reports/daily', { headers }),
      ]);

      if (jobsRes.status === 401 || printersRes.status === 401) {
        onSessionExpired('Local PC pairing session expired or was revoked. Please pair again.');
        return;
      }

      const health = healthRes.ok
        ? ((await healthRes.json()) as { databaseStatus?: string; vaultStatus?: string; version?: string })
        : {};
      const jobsRaw = jobsRes.ok ? ((await jobsRes.json()) as Array<Record<string, unknown>>) : [];
      const printersRaw = printersRes.ok ? ((await printersRes.json()) as Array<Record<string, unknown>>) : [];
      const report = reportRes.ok
        ? ((await reportRes.json()) as { completedJobs?: number; totalRevenuePaise?: number; grossPaymentsPaise?: number })
        : {};

      const mappedJobs: SyncedJob[] = jobsRaw.map((j) => ({
        jobId: String(j.id ?? j.jobId ?? ''),
        jobNumber: String(j.jobNumber ?? j.id ?? ''),
        status: String(j.status ?? 'received'),
        sourceChannel: String(j.sourceChannel ?? 'qr_lan'),
        quotedAmountPaise: Number(j.quotedAmountPaise ?? 0),
        paymentStatus: String(j.paymentStatus ?? 'unpaid'),
        createdAtIso:
          typeof j.createdAtMs === 'number'
            ? new Date(j.createdAtMs).toISOString()
            : String(j.createdAtIso ?? ''),
      }));

      const mappedPrinters: SyncedPrinter[] = printersRaw.map((p) => ({
        name: String(p.displayName ?? p.systemName ?? p.name ?? ''),
        status: String(p.availability ?? p.status ?? 'unknown').toLowerCase(),
        isDefault: Boolean(p.isDefault),
        isColourCapable: Boolean(p.isColourCapable),
        supportsDuplex: Boolean(p.supportsDuplex),
        queueLength: Number(p.queueLength ?? 0),
      }));

      const pendingStates = new Set([
        'received',
        'validating',
        'quoted',
        'awaiting_confirmation',
        'accepted',
        'queued',
        'awaiting_operator_confirmation',
      ]);
      const printingStates = new Set(['processing', 'spooler_submitted']);
      const failedStates = new Set(['failed', 'spooler_uncertain']);

      setLocalSync({
        shopId: session.shopId ?? config.slug,
        machineName: 'Local Windows Print Server',
        serviceVersion: health.version ?? '0.1.0',
        databaseStatus: health.databaseStatus ?? 'ok',
        vaultStatus: health.vaultStatus ?? 'ok',
        pendingJobsCount: mappedJobs.filter((j) => pendingStates.has(j.status)).length,
        printingJobsCount: mappedJobs.filter((j) => printingStates.has(j.status)).length,
        completedTodayCount: Number(report.completedJobs ?? mappedJobs.filter((j) => j.status === 'completed').length),
        failedJobsCount: mappedJobs.filter((j) => failedStates.has(j.status)).length,
        revenueTodayPaise: Number(report.totalRevenuePaise ?? report.grossPaymentsPaise ?? 0),
        printers: mappedPrinters,
        recentJobs: mappedJobs,
        syncedAtIso: new Date().toISOString(),
        syncedAtMs: Date.now(),
      });
      setRefreshError(null);
    } catch {
      setRefreshError('Could not reach PrintSetu.LocalService on this address.');
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.mode, session.token]);

  const handleRefresh = useCallback(() => {
    if (session.mode === 'cloud') {
      void fetchCloudDashboard();
    } else if (session.mode === 'live') {
      void fetchLocalDashboard();
    }
  }, [session.mode, fetchCloudDashboard, fetchLocalDashboard]);

  useEffect(() => {
    handleRefresh();
    if (session.mode === 'demo') {
      setLoading(false);
      return;
    }
    const timer = window.setInterval(handleRefresh, 15_000);
    return () => window.clearInterval(timer);
  }, [handleRefresh, session.mode]);

  const handleUnlinkPc = async () => {
    if (session.mode !== 'cloud' || !session.token) return;
    if (!window.confirm('Disconnect the linked Windows PC from this dashboard? Local printing will keep working.')) return;
    setBusyAction(true);
    try {
      const res = await fetch(`${CLOUD_API_BASE}/api/v1/shop/sync/unlink`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.token}` },
      });
      if (!res.ok) {
        setRefreshError(`Could not disconnect PC (HTTP ${res.status}).`);
        return;
      }
      showToast('Disconnected Windows PC sync link.');
      await fetchCloudDashboard();
    } finally {
      setBusyAction(false);
    }
  };

  const handleLocalJobAction = async (jobId: string, action: 'complete' | 'cancel') => {
    if (session.mode !== 'live' || !session.token || !jobId) return;
    setBusyAction(true);
    try {
      const res = await fetch(`/api/v1/staff/jobs/${encodeURIComponent(jobId)}/${action}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.token}` },
      });
      if (!res.ok) {
        showToast(`Job ${action} failed (HTTP ${res.status}).`);
      } else {
        showToast(action === 'complete' ? 'Marked job as completed.' : 'Cancelled job.');
        await fetchLocalDashboard();
      }
    } finally {
      setBusyAction(false);
    }
  };

  const handleLocalTestPage = async (printerName: string) => {
    if (session.mode !== 'live' || !session.token) return;
    setBusyAction(true);
    try {
      const res = await fetch(`/api/v1/staff/printers/${encodeURIComponent(printerName)}/test-page`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.token}` },
      });
      showToast(res.ok ? `Sent test page to ${printerName}.` : `Test page failed (HTTP ${res.status}).`);
    } finally {
      setBusyAction(false);
    }
  };

  const handleDownloadGeneratedSheet = async (file: File) => {
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Saved print-ready 300-DPI sheet "${file.name}".`);
  };

  const sync = session.mode === 'cloud' ? cloudData?.sync ?? null : localSync;
  const visiblePrinters = filterPhysicalPrinters(sync?.printers ?? []);
  const pcLinked = session.mode === 'live' ? true : Boolean(cloudData?.pcLinked);
  const pcOnline = session.mode === 'live' ? !refreshError && Boolean(localSync) : Boolean(cloudData?.pcOnline);
  const lastSeenText =
    session.mode === 'live'
      ? localSync ? 'Live (LAN)' : 'Connecting…'
      : cloudData?.lastSeenSecondsAgo !== undefined
        ? formatRelativeSeconds(cloudData.lastSeenSecondsAgo)
        : 'Never';

  const shopDisplayName = cloudData?.shop.name ?? session.shopName ?? config.name;
  const planName = cloudData?.shop.planName ?? session.planName ?? (session.mode === 'demo' ? 'Demo Preview' : 'Local Mode');
  const daysRemaining = cloudData?.shop.daysRemaining ?? session.daysRemaining ?? null;
  const expiresAtIso = cloudData?.shop.expiresAtIso ?? session.expiresAtIso ?? null;

  const pcStatusBadge =
    session.mode === 'demo'
      ? { cls: 'dash-pill muted', label: 'Demo Mode' }
      : pcOnline
        ? { cls: 'dash-pill ok', label: 'PC Online' }
        : pcLinked
          ? { cls: 'dash-pill warn', label: `PC Offline (${lastSeenText})` }
          : { cls: 'dash-pill muted', label: 'PC Not Linked' };

  return (
    <div className="dash-shell no-print">
      <header className="dash-header">
        <div className="dash-brand">
          <img src="./favicon.svg" alt="" width={30} height={30} style={{ borderRadius: 8, flexShrink: 0 }} />
          <div>
            <div className="dash-title-row">
              <strong className="dash-shop-name">{shopDisplayName}</strong>
              <span className="dash-plan-chip">{planName}</span>
              <span className={pcStatusBadge.cls}>
                <span className="dash-dot" aria-hidden="true" />
                {pcStatusBadge.label}
              </span>
            </div>
            <div className="dash-sub">
              {session.mode === 'cloud'
                ? `Signed in as ${session.loginId ?? session.role}`
                : session.mode === 'live'
                  ? `Paired directly with local PC (${session.role})`
                  : 'Browser-only preview (no server data connected)'}
            </div>
          </div>
        </div>

        <div className="dash-header-actions">
          {session.mode !== 'demo' && (
            <button type="button" className="btn btn-secondary" onClick={handleRefresh}>
              Refresh
            </button>
          )}
          <button type="button" className="btn btn-secondary" onClick={onOpenPublicSite}>
            Shop Page
          </button>
          <button type="button" className="btn btn-secondary" onClick={onSignOut}>
            Sign Out
          </button>
        </div>
      </header>

      <nav className="dash-tabs" role="tablist" aria-label="Dashboard sections">
        {(
          [
            ['overview', 'Overview'],
            ['queue', 'Queue & Printers'],
            ['tools', 'Tools Studio'],
            ['profile', 'Profile & QR'],
            ['sync', 'PC Sync Setup'],
          ] as Array<[DashboardTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            id={`dash-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`dash-tab-btn ${tab === id ? 'active' : ''}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </nav>

      {refreshError && (
        <div className="alert alert-err" role="alert">
          {refreshError}
        </div>
      )}
      {toast && (
        <div className="alert alert-ok" role="status">
          {toast}
        </div>
      )}

      {tab === 'overview' && (
        <div className="dash-stack">
          <section className="dash-kpi-grid" aria-label="Live shop metrics">
            <div className="dash-kpi">
              <span className="dash-kpi-label">Pending Jobs</span>
              <strong className="dash-kpi-val tabular">{sync ? sync.pendingJobsCount : '—'}</strong>
            </div>
            <div className="dash-kpi">
              <span className="dash-kpi-label">Printing Now</span>
              <strong className="dash-kpi-val tabular">{sync ? sync.printingJobsCount : '—'}</strong>
            </div>
            <div className="dash-kpi accent">
              <span className="dash-kpi-label">Completed Today</span>
              <strong className="dash-kpi-val tabular">{sync ? sync.completedTodayCount : '—'}</strong>
            </div>
            <div className="dash-kpi accent">
              <span className="dash-kpi-label">Today’s Revenue</span>
              <strong className="dash-kpi-val tabular">
                {sync ? formatInrFromPaise(sync.revenueTodayPaise) : '—'}
              </strong>
            </div>
            <div className="dash-kpi">
              <span className="dash-kpi-label">Plan Validity</span>
              <strong className="dash-kpi-val tabular">
                {daysRemaining !== null ? `${Math.max(0, daysRemaining)}d` : '—'}
              </strong>
            </div>
          </section>

          {!sync && !loading && (
            <section className="sheet dash-onboard">
              <div>
                <span className="dash-kicker">Action Needed</span>
                <h2 className="section-title" style={{ marginTop: 4 }}>
                  {session.mode === 'demo'
                    ? 'Sign in with your Shop account to view live PC data'
                    : 'Connect your Windows PC software to sync this dashboard'}
                </h2>
                <p className="muted">
                  {session.mode === 'demo'
                    ? 'You are in Browser Demo Mode. Use Tools Studio right away, or sign in with your Shop Login ID & password to connect to your Windows PrintSetu server.'
                    : 'Once linked, your dashboard automatically displays live queue counts, printer status, today’s revenue, and service health every 30 seconds — zero customer files leave your PC.'}
                </p>
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-primary" onClick={() => setTab('sync')}>
                  Open PC Sync Setup →
                </button>
                <a
                  href={WINDOWS_MSI_DOWNLOAD_URL}
                  className="btn btn-secondary"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Download Windows Installer
                </a>
              </div>
            </section>
          )}

          <div className="dash-two-col">
            <section className="sheet">
              <div className="dash-card-head">
                <h2 className="section-title" style={{ margin: 0 }}>PC &amp; Service Health</h2>
                <span className="muted">{lastSeenText}</span>
              </div>
              {sync ? (
                <dl className="dash-meta-list">
                  <div>
                    <dt>Computer</dt>
                    <dd>{sync.machineName}</dd>
                  </div>
                  <div>
                    <dt>Service Version</dt>
                    <dd className="tabular">{sync.serviceVersion}</dd>
                  </div>
                  <div>
                    <dt>SQLite Database</dt>
                    <dd className={sync.databaseStatus === 'ok' ? 'dash-ok-text' : 'dash-err-text'}>
                      {sync.databaseStatus}
                    </dd>
                  </div>
                  <div>
                    <dt>Document Vault</dt>
                    <dd className={sync.vaultStatus === 'ok' ? 'dash-ok-text' : 'dash-err-text'}>
                      {sync.vaultStatus}
                    </dd>
                  </div>
                  <div>
                    <dt>Failed / Uncertain Jobs</dt>
                    <dd className="tabular">{sync.failedJobsCount}</dd>
                  </div>
                </dl>
              ) : (
                <p className="muted">Waiting for first sync snapshot from PrintSetu Desktop.</p>
              )}
            </section>

            <section className="sheet">
              <div className="dash-card-head">
                <h2 className="section-title" style={{ margin: 0 }}>Subscription Plan</h2>
                <span className="dash-plan-chip">{planName}</span>
              </div>
              <dl className="dash-meta-list">
                <div>
                  <dt>Shop ID</dt>
                  <dd className="mono">{cloudData?.shop.id ?? session.shopId ?? config.slug}</dd>
                </div>
                <div>
                  <dt>Expires On</dt>
                  <dd className="tabular">{expiresAtIso ?? 'Local / Offline'}</dd>
                </div>
                <div>
                  <dt>Limits</dt>
                  <dd className="tabular">
                    {cloudData?.shop.maxCounters ?? session.maxCounters ?? '—'} counters •{' '}
                    {cloudData?.shop.maxPrinters ?? session.maxPrinters ?? '—'} printers
                  </dd>
                </div>
                <div>
                  <dt>Features</dt>
                  <dd>{(cloudData?.shop.features ?? session.features ?? ['all_local_tools']).join(', ')}</dd>
                </div>
              </dl>
            </section>
          </div>

          <section className="sheet">
            <div className="dash-card-head">
              <h2 className="section-title" style={{ margin: 0 }}>Recent Print Queue</h2>
              <button type="button" className="btn-link" onClick={() => setTab('queue')}>
                View all →
              </button>
            </div>
            {sync && sync.recentJobs.length > 0 ? (
              <div className="dash-table-wrap">
                <table className="dash-table">
                  <thead>
                    <tr>
                      <th>Job</th>
                      <th>Channel</th>
                      <th>Status</th>
                      <th>Amount</th>
                      <th>Payment</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sync.recentJobs.slice(0, 6).map((job) => (
                      <tr key={job.jobNumber}>
                        <td className="mono"><strong>{job.jobNumber}</strong></td>
                        <td>{job.sourceChannel}</td>
                        <td>
                          <span className={`dash-pill ${jobStatusTone(job.status)}`}>
                            {formatJobStatus(job.status)}
                          </span>
                        </td>
                        <td className="tabular">{formatInrFromPaise(job.quotedAmountPaise)}</td>
                        <td>{formatJobStatus(job.paymentStatus)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="muted">
                {sync ? 'No print jobs recorded yet today.' : 'Link your Windows PC software to see live print orders here.'}
              </p>
            )}
          </section>
        </div>
      )}

      {tab === 'queue' && (
        <div className="dash-stack">
          <section className="sheet">
            <div className="dash-card-head">
              <h2 className="section-title" style={{ margin: 0 }}>Connected Printers</h2>
              <span className="muted">{visiblePrinters.length} detected</span>
            </div>
            {visiblePrinters.length > 0 ? (
              <div className="dash-table-wrap">
                <table className="dash-table">
                  <thead>
                    <tr>
                      <th>Printer Name</th>
                      <th>Status</th>
                      <th>Default</th>
                      {session.mode === 'live' && <th>Action</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {visiblePrinters.map((p) => (
                      <tr key={p.name}>
                        <td><strong>{p.name}</strong></td>
                        <td>
                          <span className={`dash-pill ${p.status === 'online' ? 'ok' : p.status === 'offline' || p.status === 'error' ? 'err' : 'muted'}`}>
                            {formatJobStatus(p.status)}
                          </span>
                        </td>
                        <td>{p.isDefault ? 'Yes' : '—'}</td>
                        {session.mode === 'live' && (
                          <td>
                            <button
                              type="button"
                              className="btn-link"
                              disabled={busyAction}
                              onClick={() => void handleLocalTestPage(p.name)}
                            >
                              Test Page
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="muted">No physical printers synced yet. Real printers connected to your Windows PC appear here automatically.</p>
            )}
          </section>

          <section className="sheet">
            <div className="dash-card-head">
              <h2 className="section-title" style={{ margin: 0 }}>Print Jobs</h2>
              <span className="muted">
                {session.mode === 'live' ? 'Live counter controls enabled' : 'Synced read-only view (anonymized)'}
              </span>
            </div>
            {sync && sync.recentJobs.length > 0 ? (
              <div className="dash-table-wrap">
                <table className="dash-table">
                  <thead>
                    <tr>
                      <th>Job</th>
                      <th>Channel</th>
                      <th>Status</th>
                      <th>Quote</th>
                      <th>Payment</th>
                      {session.mode === 'live' && <th>Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {sync.recentJobs.map((job) => (
                      <tr key={job.jobId ?? job.jobNumber}>
                        <td className="mono"><strong>{job.jobNumber}</strong></td>
                        <td>{job.sourceChannel}</td>
                        <td>
                          <span className={`dash-pill ${jobStatusTone(job.status)}`}>
                            {formatJobStatus(job.status)}
                          </span>
                        </td>
                        <td className="tabular">{formatInrFromPaise(job.quotedAmountPaise)}</td>
                        <td>{formatJobStatus(job.paymentStatus)}</td>
                        {session.mode === 'live' && (
                          <td style={{ display: 'flex', gap: 10 }}>
                            {job.status !== 'completed' && job.status !== 'cancelled' && job.jobId && (
                              <>
                                <button
                                  type="button"
                                  className="btn-link"
                                  disabled={busyAction}
                                  onClick={() => void handleLocalJobAction(job.jobId!, 'complete')}
                                >
                                  Complete
                                </button>
                                <button
                                  type="button"
                                  className="btn-link"
                                  style={{ color: 'var(--danger)' }}
                                  disabled={busyAction}
                                  onClick={() => void handleLocalJobAction(job.jobId!, 'cancel')}
                                >
                                  Cancel
                                </button>
                              </>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="muted">No print jobs available yet.</p>
            )}
          </section>
        </div>
      )}

      {tab === 'tools' && (
        <section className="sheet">
          <div className="tool-panel">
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
            </div>
          </div>
        </section>
      )}

      {tab === 'profile' && (
        <div className="dash-two-col">
          <section className="sheet" style={{ textAlign: 'center' }}>
            <h2 className="section-title">Counter QR Standee</h2>
            <p className="muted">Customers scan this code to print directly without any app or signup.</p>
            {qrDataUrl && <img className="qr-img" src={qrDataUrl} alt={`QR code for ${shopDisplayName}`} />}
            <div className="qr-url">{qrUrl}</div>
            <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  onOpenPublicSite();
                  window.setTimeout(() => window.print(), 250);
                }}
              >
                Print QR Standee
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  void navigator.clipboard?.writeText(qrUrl);
                  showToast('Copied Customer QR URL.');
                }}
              >
                Copy Link
              </button>
            </div>
          </section>

          <section className="sheet">
            <h2 className="section-title">Shop Rate Card</h2>
            <ul className="rate-list">
              {config.priceRules.map((rule) => (
                <li className="row-item" key={rule.id}>
                  <span>
                    {rule.paperSize} • {rule.isColour ? 'Colour' : 'B&W'} •{' '}
                    {rule.isDuplex ? 'Double-sided' : 'Single-sided'}
                  </span>
                  <strong className="tabular">{formatMoney(rule.unitPricePaise, rule.currencyCode)}/page</strong>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}

      {tab === 'sync' && (
        <div className="dash-two-col">
          <section className="sheet">
            <h2 className="section-title">Windows PC Sync Status</h2>
            <dl className="dash-meta-list">
              <div>
                <dt>Connection State</dt>
                <dd>
                  <span className={pcStatusBadge.cls}>
                    <span className="dash-dot" aria-hidden="true" />
                    {pcStatusBadge.label}
                  </span>
                </dd>
              </div>
              <div>
                <dt>Shop ID</dt>
                <dd className="mono">{cloudData?.shop.id ?? session.shopId ?? '—'}</dd>
              </div>
              <div>
                <dt>Login ID</dt>
                <dd className="mono">{cloudData?.shop.loginId ?? session.loginId ?? '—'}</dd>
              </div>
              <div>
                <dt>Linked PC</dt>
                <dd>{sync?.machineName ?? (pcLinked ? 'Waiting for heartbeat…' : 'Not linked')}</dd>
              </div>
              <div>
                <dt>Last Synced</dt>
                <dd>{lastSeenText}</dd>
              </div>
            </dl>

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 16 }}>
              <a
                href={WINDOWS_MSI_DOWNLOAD_URL}
                className="btn btn-primary"
                target="_blank"
                rel="noopener noreferrer"
              >
                Download PC Software (.msi)
              </a>
              {session.mode === 'cloud' && pcLinked && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busyAction}
                  onClick={() => void handleUnlinkPc()}
                >
                  Disconnect PC
                </button>
              )}
            </div>
          </section>

          <section className="sheet">
            <h2 className="section-title">How to link PrintSetu Desktop</h2>
            <ol className="steps-list" style={{ marginTop: 10 }}>
              <li className="step-row">
                <span className="step-num">1</span>
                <span>Install and open <strong>PrintSetu Desktop</strong> on your shop’s Windows 10/11 PC.</span>
              </li>
              <li className="step-row">
                <span className="step-num">2</span>
                <span>Click the <strong>Dashboard Sync</strong> tab in PrintSetu Desktop.</span>
              </li>
              <li className="step-row">
                <span className="step-num">3</span>
                <span>
                  Enter your Login ID (<strong>{session.loginId ?? 'your shop ID'}</strong>) and password, then click{' '}
                  <strong>Connect PC to Shop Dashboard</strong>.
                </span>
              </li>
            </ol>
            <p className="muted" style={{ marginTop: 14 }}>
              Your password is exchanged once over HTTPS for a scoped sync token and is never saved on the PC. Only queue counts, printer statuses, and today’s revenue sync here — customer files never leave your shop PC.
            </p>
          </section>
        </div>
      )}
    </div>
  );
}
