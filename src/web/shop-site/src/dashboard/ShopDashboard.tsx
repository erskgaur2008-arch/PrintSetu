import { useCallback, useEffect, useRef, useState } from 'react';
import { formatMoney } from '../config';
import { BatchPhotoTool } from '../tools/BatchPhotoTool';
import { EnhanceTool } from '../tools/EnhanceTool';
import { FileCompressorTool } from '../tools/FileCompressorTool';
import { IdCardTool } from '../tools/IdCardTool';
import { ImageConverterTool } from '../tools/ImageConverterTool';
import { PassportPhotoTool } from '../tools/PassportPhotoTool';
import { PdfEditorTool } from '../tools/PdfEditorTool';
import { ResumeMakerTool } from '../tools/ResumeMakerTool';
import { ScanModeTool } from '../tools/ScanModeTool';
import { SignatureTool } from '../tools/SignatureTool';
import { BUILT_IN_PHOTO_PRESETS } from '../tools/sheetLayout';
import type { ShopSiteConfig } from '../types';
import {
  IconActivity,
  IconArrowRight,
  IconCheckCircle,
  IconClock,
  IconCopy,
  IconCreditCard,
  IconDownload,
  IconInbox,
  IconLogOut,
  IconOverview,
  IconPrinter,
  IconQr,
  IconRefresh,
  IconRupee,
  IconServer,
  IconShield,
  IconStore,
  IconSync,
  IconTools,
  PrintSetuLogo,
} from './DashboardIcons';
import { filterPhysicalPrinters } from './printerFilter';
import {
  areCustomerServicesEqual,
  CLOUD_API_BASE,
  countEnabledCustomerServices,
  CUSTOMER_SERVICE_ITEMS,
  DEFAULT_CUSTOMER_SERVICES,
  formatInrFromPaise,
  formatJobStatus,
  formatRelativeSeconds,
  jobStatusTone,
  loadLocalCustomerServices,
  normalizeCustomerServices,
  saveLocalCustomerServices,
  WINDOWS_MSI_DOWNLOAD_URL,
  type CloudDashboardResponse,
  type CustomerServiceKey,
  type CustomerServicesMap,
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
  { id: 'batch', label: 'Name & Date' },
  { id: 'compress', label: 'KB Compressor' },
  { id: 'signature', label: 'Signature' },
  { id: 'converter', label: 'Image Converter' },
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
  const serviceSlug = session.shopSlug ?? config.slug;
  const [savedServices, setSavedServices] = useState<CustomerServicesMap>(() =>
    normalizeCustomerServices(session.customerServices ?? loadLocalCustomerServices(serviceSlug) ?? DEFAULT_CUSTOMER_SERVICES),
  );
  const [draftServices, setDraftServices] = useState<CustomerServicesMap>(() =>
    normalizeCustomerServices(session.customerServices ?? loadLocalCustomerServices(serviceSlug) ?? DEFAULT_CUSTOMER_SERVICES),
  );
  const [savingServices, setSavingServices] = useState(false);
  const [serviceError, setServiceError] = useState<string | null>(null);
  const savedServicesRef = useRef<CustomerServicesMap>(savedServices);
  savedServicesRef.current = savedServices;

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
      const remoteServices = normalizeCustomerServices(data.shop.customerServices);
      const prevSaved = savedServicesRef.current;
      setCloudData(data);
      setSavedServices(remoteServices);
      setDraftServices((prevDraft) => (areCustomerServicesEqual(prevDraft, prevSaved) ? remoteServices : prevDraft));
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
        customerServices: remoteServices,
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

  const handleToggleCustomerService = (key: CustomerServiceKey) => {
    setServiceError(null);
    setDraftServices((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      if (countEnabledCustomerServices(next) < 1) {
        setServiceError('Keep at least one service enabled for customers.');
        return prev;
      }
      return next;
    });
  };

  const handleEnableAllServices = () => {
    setServiceError(null);
    setDraftServices({ ...DEFAULT_CUSTOMER_SERVICES });
  };

  const handleSaveCustomerServices = async () => {
    if (countEnabledCustomerServices(draftServices) < 1) {
      setServiceError('Keep at least one service enabled for customers.');
      return;
    }
    setSavingServices(true);
    setServiceError(null);
    try {
      const normalized = normalizeCustomerServices(draftServices);
      const activeSlug = cloudData?.shop.slug ?? session.shopSlug ?? config.slug;
      if (session.mode === 'cloud' && session.token) {
        const res = await fetch(`${CLOUD_API_BASE}/api/v1/shop/customer-services`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.token}`,
          },
          body: JSON.stringify({ customerServices: normalized }),
        });
        if (res.status === 401 || res.status === 403) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          onSessionExpired(body?.error ?? 'Your shop session expired. Please sign in again.');
          return;
        }
        const payload = (await res.json().catch(() => ({}))) as {
          error?: string;
          customerServices?: CustomerServicesMap;
        };
        if (!res.ok) {
          setServiceError(
            res.status === 404
              ? 'Cloud server needs an update to enable Customer Services sync (HTTP 404).'
              : payload.error ?? `Could not save customer services (HTTP ${res.status}).`,
          );
          return;
        }
        const saved = normalizeCustomerServices(payload.customerServices ?? normalized);
        setSavedServices(saved);
        setDraftServices(saved);
        saveLocalCustomerServices(activeSlug, saved);
        onUpdateSession({ ...session, customerServices: saved });
        showToast('Customer services saved. Changes apply on your QR page immediately.');
      } else {
        saveLocalCustomerServices(activeSlug, normalized);
        setSavedServices(normalized);
        setDraftServices(normalized);
        onUpdateSession({ ...session, customerServices: normalized });
        showToast('Saved locally for preview. Sign in with Shop Login ID to sync across all customer phones.');
      }
    } catch {
      setServiceError('Network error while saving customer services. Please try again.');
    } finally {
      setSavingServices(false);
    }
  };

  const enabledSavedCount = countEnabledCustomerServices(savedServices);
  const enabledDraftCount = countEnabledCustomerServices(draftServices);
  const servicesDirty = !areCustomerServicesEqual(draftServices, savedServices);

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

  const planPct = daysRemaining !== null ? Math.max(0, Math.min(100, Math.round((daysRemaining / 365) * 100))) : null;
  const planTone = daysRemaining === null ? '' : daysRemaining <= 3 ? 'err' : daysRemaining <= 14 ? 'warn' : '';

  const navItems: Array<{ id: DashboardTab; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: 'Overview', icon: <IconOverview size={16} /> },
    { id: 'queue', label: 'Queue & Printers', icon: <IconPrinter size={16} /> },
    { id: 'tools', label: 'Tools Studio', icon: <IconTools size={16} /> },
    { id: 'profile', label: 'Services & QR', icon: <IconQr size={16} /> },
    { id: 'sync', label: 'PC Sync', icon: <IconSync size={16} /> },
  ];

  const renderJobList = (jobs: SyncedJob[], allowActions: boolean) => (
    <>
      <div className="dash-table-wrap dash-jobs-desktop">
        <table className="dash-table">
          <thead>
            <tr>
              <th>Order</th>
              <th>Channel</th>
              <th>Status</th>
              <th className="align-right">Amount</th>
              <th>Payment</th>
              {allowActions && <th className="align-right">Actions</th>}
            </tr>
          </thead>
          <tbody>
            {jobs.map((job) => (
              <tr key={job.jobId ?? job.jobNumber}>
                <td className="mono"><strong>{job.jobNumber}</strong></td>
                <td><span className="dash-tag">{formatJobStatus(job.sourceChannel)}</span></td>
                <td>
                  <span className={`dash-pill ${jobStatusTone(job.status)}`}>
                    <span className="dash-dot" aria-hidden="true" />
                    {formatJobStatus(job.status)}
                  </span>
                </td>
                <td className="tabular align-right"><strong>{formatInrFromPaise(job.quotedAmountPaise)}</strong></td>
                <td>{formatJobStatus(job.paymentStatus)}</td>
                {allowActions && (
                  <td className="align-right">
                    {job.status !== 'completed' && job.status !== 'cancelled' && job.jobId && (
                      <div style={{ display: 'inline-flex', gap: 10 }}>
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
                      </div>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="dash-jobs-mobile">
        {jobs.map((job) => (
          <div className="dash-job-card" key={`m-${job.jobId ?? job.jobNumber}`}>
            <div className="dash-job-card-row">
              <strong className="mono">{job.jobNumber}</strong>
              <span className={`dash-pill ${jobStatusTone(job.status)}`}>
                <span className="dash-dot" aria-hidden="true" />
                {formatJobStatus(job.status)}
              </span>
            </div>
            <div className="dash-job-card-row">
              <div className="dash-job-meta">
                <span className="dash-tag">{formatJobStatus(job.sourceChannel)}</span>
                <span>{formatJobStatus(job.paymentStatus)}</span>
              </div>
              <strong className="tabular">{formatInrFromPaise(job.quotedAmountPaise)}</strong>
            </div>
            {allowActions && job.status !== 'completed' && job.status !== 'cancelled' && job.jobId && (
              <div className="dash-job-actions">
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
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  );

  return (
    <div className="dash-shell no-print">
      <div className="dash-topbar-card">
        <header className="dash-header">
          <div className="dash-brand">
            <div className="dash-logo-badge">
              <PrintSetuLogo size={38} />
            </div>
            <div className="dash-identity">
              <div className="dash-title-row">
                <h1 className="dash-shop-name">{shopDisplayName}</h1>
                {session.mode !== 'demo' && <span className="dash-plan-chip">{planName}</span>}
              </div>
              <div className="dash-sub-row">
                <span className={pcStatusBadge.cls}>
                  <span className="dash-dot" aria-hidden="true" />
                  {pcStatusBadge.label}
                </span>
                {session.mode !== 'demo' && (
                  <span className="dash-sub">
                    {session.mode === 'cloud'
                      ? session.loginId ?? session.role
                      : `Local PC (${session.role})`}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="dash-header-actions">
            {session.mode !== 'demo' && (
              <button
                type="button"
                className="dash-icon-btn"
                onClick={handleRefresh}
                aria-label="Refresh dashboard"
                title="Refresh"
              >
                <IconRefresh size={15} />
                <span>Refresh</span>
              </button>
            )}
            <button
              type="button"
              className="dash-icon-btn"
              onClick={onOpenPublicSite}
              aria-label="Open shop page"
              title="Shop Page"
            >
              <IconStore size={15} />
              <span>Shop Page</span>
            </button>
            <button
              type="button"
              className="dash-icon-btn danger"
              onClick={onSignOut}
              aria-label="Sign out"
              title="Sign Out"
            >
              <IconLogOut size={15} />
              <span>Sign Out</span>
            </button>
          </div>
        </header>

        <nav className="dash-tabs" role="tablist" aria-label="Dashboard sections">
          {navItems.map((item) => (
            <button
              key={item.id}
              id={`dash-tab-${item.id}`}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={`dash-tab-btn ${tab === item.id ? 'active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
      </div>

      {refreshError && (
        <div className="alert alert-err" role="alert" style={{ marginBottom: 0 }}>
          {refreshError}
        </div>
      )}
      {toast && (
        <div className="alert alert-ok" role="status" style={{ marginBottom: 0 }}>
          {toast}
        </div>
      )}

      {tab === 'overview' && (
        <div className="dash-stack">
          <section className="dash-kpi-grid" aria-label="Live shop metrics">
            <div className="dash-kpi featured">
              <div className="dash-kpi-top">
                <span className="dash-kpi-label">Today’s Revenue</span>
                <span className="dash-kpi-icon"><IconRupee size={16} /></span>
              </div>
              <strong className="dash-kpi-val tabular">
                {sync ? formatInrFromPaise(sync.revenueTodayPaise) : '—'}
              </strong>
              <span className="dash-kpi-sub">
                {sync ? `${sync.completedTodayCount} completed` : 'Waiting for PC sync'}
              </span>
            </div>

            <div className="dash-kpi">
              <div className="dash-kpi-top">
                <span className="dash-kpi-label">Pending Jobs</span>
                <span className="dash-kpi-icon"><IconClock size={16} /></span>
              </div>
              <strong className="dash-kpi-val tabular">{sync ? sync.pendingJobsCount : '—'}</strong>
              <span className="dash-kpi-sub">In counter queue</span>
            </div>

            <div className="dash-kpi">
              <div className="dash-kpi-top">
                <span className="dash-kpi-label">Printing Now</span>
                <span className="dash-kpi-icon"><IconActivity size={16} /></span>
              </div>
              <strong className="dash-kpi-val tabular">{sync ? sync.printingJobsCount : '—'}</strong>
              <span className="dash-kpi-sub">
                {visiblePrinters.length} {visiblePrinters.length === 1 ? 'printer' : 'printers'} ready
              </span>
            </div>

            <div className="dash-kpi">
              <div className="dash-kpi-top">
                <span className="dash-kpi-label">Completed</span>
                <span className="dash-kpi-icon"><IconCheckCircle size={16} /></span>
              </div>
              <strong className="dash-kpi-val tabular">{sync ? sync.completedTodayCount : '—'}</strong>
              <span className="dash-kpi-sub">
                {sync && sync.failedJobsCount > 0 ? `${sync.failedJobsCount} need review` : 'Zero failures'}
              </span>
            </div>
          </section>

          {!sync && !loading && (
            <section className="dash-onboard">
              <div className="dash-onboard-copy">
                <span className="dash-kicker">Setup Required</span>
                <h2>
                  {session.mode === 'demo'
                    ? 'Sign in to view live PC data'
                    : 'Connect your Windows PC to start syncing'}
                </h2>
                <p className="muted">
                  {session.mode === 'demo'
                    ? 'Use Tools Studio right away, or sign in with your Shop Login ID to connect your Windows server.'
                    : 'Links live queue counts, real printer status, and daily revenue every 30 seconds.'}
                </p>
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-primary" onClick={() => setTab('sync')}>
                  Open PC Sync Setup <IconArrowRight size={15} />
                </button>
                <a
                  href={WINDOWS_MSI_DOWNLOAD_URL}
                  className="btn btn-secondary"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <IconDownload size={15} />
                  Windows Installer
                </a>
              </div>
            </section>
          )}

          <div className="svc-summary-banner">
            <div>
              <strong>Customer QR Services</strong>
              <p className="muted" style={{ margin: '2px 0 0', fontSize: 13 }}>
                {enabledSavedCount} of {CUSTOMER_SERVICE_ITEMS.length} services enabled for customers scanning your QR code.
              </p>
            </div>
            <button
              id="btn-manage-customer-services"
              type="button"
              className="btn btn-secondary"
              onClick={() => setTab('profile')}
            >
              Manage Services <IconArrowRight size={14} />
            </button>
          </div>

          <div className="dash-two-col">
            <section className="dash-panel">
              <div className="dash-card-head">
                <div className="dash-card-title-group">
                  <span className="dash-card-icon"><IconServer size={17} /></span>
                  <h2 className="dash-card-title">PC &amp; Service Health</h2>
                </div>
                <span className="dash-count-badge">{lastSeenText}</span>
              </div>
              {sync ? (
                <dl className="dash-meta-list">
                  <div>
                    <dt>Computer</dt>
                    <dd>{sync.machineName}</dd>
                  </div>
                  <div>
                    <dt>Version</dt>
                    <dd className="tabular">{sync.serviceVersion}</dd>
                  </div>
                  <div>
                    <dt>Database</dt>
                    <dd className={sync.databaseStatus === 'ok' ? 'dash-ok-text' : 'dash-err-text'}>
                      {sync.databaseStatus}
                    </dd>
                  </div>
                  <div>
                    <dt>Vault</dt>
                    <dd className={sync.vaultStatus === 'ok' ? 'dash-ok-text' : 'dash-err-text'}>
                      {sync.vaultStatus}
                    </dd>
                  </div>
                  <div>
                    <dt>Failed Jobs</dt>
                    <dd className="tabular">{sync.failedJobsCount}</dd>
                  </div>
                </dl>
              ) : (
                <div className="dash-empty">
                  <span className="dash-empty-icon"><IconServer size={20} /></span>
                  <strong>Waiting for first sync</strong>
                  <p>Open PrintMantra Desktop on your PC to connect.</p>
                </div>
              )}
            </section>

            <section className="dash-panel">
              <div className="dash-card-head">
                <div className="dash-card-title-group">
                  <span className="dash-card-icon"><IconCreditCard size={17} /></span>
                  <h2 className="dash-card-title">Subscription</h2>
                </div>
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
              </dl>
              {daysRemaining !== null && planPct !== null && (
                <div className="dash-plan-progress">
                  <div className="dash-plan-progress-head">
                    <span>Validity remaining</span>
                    <span className="tabular">{Math.max(0, daysRemaining)} days</span>
                  </div>
                  <div className="dash-progress-track">
                    <div
                      className={`dash-progress-fill ${planTone}`}
                      style={{ width: `${Math.max(4, planPct)}%` }}
                    />
                  </div>
                </div>
              )}
            </section>
          </div>

          <section className="dash-panel">
            <div className="dash-card-head">
              <div className="dash-card-title-group">
                <span className="dash-card-icon"><IconShield size={17} /></span>
                <h2 className="dash-card-title">Recent Print Queue</h2>
              </div>
              <button type="button" className="btn-link" onClick={() => setTab('queue')}>
                View all →
              </button>
            </div>
            {sync && sync.recentJobs.length > 0 ? (
              renderJobList(sync.recentJobs.slice(0, 6), false)
            ) : (
              <div className="dash-empty">
                <span className="dash-empty-icon"><IconInbox size={20} /></span>
                <strong>No print jobs yet</strong>
                <p>
                  {sync ? 'Incoming customer orders will appear here.' : 'Link your Windows PC to see live orders.'}
                </p>
              </div>
            )}
          </section>
        </div>
      )}

      {tab === 'queue' && (
        <div className="dash-stack">
          <section className="dash-panel">
            <div className="dash-card-head">
              <div className="dash-card-title-group">
                <span className="dash-card-icon"><IconPrinter size={17} /></span>
                <h2 className="dash-card-title">Connected Printers</h2>
              </div>
              <span className="dash-count-badge tabular">
                {visiblePrinters.length} {visiblePrinters.length === 1 ? 'printer' : 'printers'}
              </span>
            </div>

            {visiblePrinters.length > 0 ? (
              <div className="dash-printer-grid">
                {visiblePrinters.map((p) => {
                  const statusCls = p.status === 'online' ? 'ok' : p.status === 'offline' || p.status === 'error' ? 'err' : 'muted';
                  return (
                    <article className="dash-printer-card" key={p.name}>
                      <div className="dash-printer-head">
                        <div className="dash-printer-main">
                          <span className={`dash-printer-icon ${p.status}`}>
                            <IconPrinter size={18} />
                          </span>
                          <div style={{ minWidth: 0 }}>
                            <div className="dash-printer-name">{p.name}</div>
                            <div className="dash-printer-tags">
                              {p.isDefault && <span className="dash-tag primary">Default</span>}
                              {p.isColourCapable && <span className="dash-tag">Colour</span>}
                              {p.supportsDuplex && <span className="dash-tag">Duplex</span>}
                              {typeof p.queueLength === 'number' && p.queueLength > 0 && (
                                <span className="dash-tag tabular">{p.queueLength} queued</span>
                              )}
                            </div>
                          </div>
                        </div>
                        <span className={`dash-pill ${statusCls}`}>
                          <span className="dash-dot" aria-hidden="true" />
                          {formatJobStatus(p.status)}
                        </span>
                      </div>
                      {session.mode === 'live' && (
                        <div className="dash-printer-foot">
                          <span className="muted" style={{ fontSize: 12 }}>Hardware ready</span>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            style={{ minHeight: 34, padding: '0 12px', fontSize: 12 }}
                            disabled={busyAction}
                            onClick={() => void handleLocalTestPage(p.name)}
                          >
                            Test Page
                          </button>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="dash-empty">
                <span className="dash-empty-icon"><IconPrinter size={20} /></span>
                <strong>No physical printers detected</strong>
                <p>Connect a Canon, Epson, Brother, HP, Kyocera, or Konica Minolta printer to your Windows PC.</p>
              </div>
            )}
          </section>

          <section className="dash-panel">
            <div className="dash-card-head">
              <div className="dash-card-title-group">
                <span className="dash-card-icon"><IconActivity size={17} /></span>
                <h2 className="dash-card-title">Print Jobs</h2>
              </div>
              <span className="dash-count-badge">
                {session.mode === 'live' ? 'Live controls' : 'Read-only'}
              </span>
            </div>
            {sync && sync.recentJobs.length > 0 ? (
              renderJobList(sync.recentJobs, session.mode === 'live')
            ) : (
              <div className="dash-empty">
                <span className="dash-empty-icon"><IconInbox size={20} /></span>
                <strong>Queue is empty</strong>
                <p>Customer QR orders will show up here automatically.</p>
              </div>
            )}
          </section>
        </div>
      )}

      {tab === 'tools' && (
        <section className="dash-panel">
          <div className="tool-panel">
            <div className="dash-tool-rail" role="tablist" aria-label="Staff tools">
              {TOOL_TABS.map((t) => (
                <button
                  key={t.id}
                  id={`staff-tab-${t.id}`}
                  type="button"
                  role="tab"
                  aria-selected={activeTool === t.id}
                  className={`dash-tool-pill ${activeTool === t.id ? 'active' : ''}`}
                  onClick={() => setActiveTool(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div style={{ marginTop: 4 }}>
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
        </section>
      )}

      {tab === 'profile' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <section className="dash-panel" aria-labelledby="customer-services-heading">
            <div className="dash-card-head">
              <div className="dash-card-title-group">
                <span className="dash-card-icon"><IconTools size={17} /></span>
                <div>
                  <h2 id="customer-services-heading" className="dash-card-title">Customer Services</h2>
                  <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
                    Choose which tools customers see after scanning your shop QR code.
                  </p>
                </div>
              </div>
              <span className={`dash-pill ${servicesDirty ? 'warn' : 'ok'}`}>
                <span className="dash-dot" aria-hidden="true" />
                {enabledDraftCount} / {CUSTOMER_SERVICE_ITEMS.length} enabled
              </span>
            </div>

            {serviceError && (
              <div className="alert alert-err" role="alert" style={{ marginTop: 10, marginBottom: 0 }}>
                {serviceError}
              </div>
            )}

            <div className="svc-grid">
              {CUSTOMER_SERVICE_ITEMS.map((item) => {
                const enabled = draftServices[item.key];
                return (
                  <div className={`svc-row ${enabled ? 'is-enabled' : ''}`} key={item.key}>
                    <div className="svc-meta">
                      <div className="svc-title-line">
                        <strong>{item.label}</strong>
                        <span className={`dash-pill ${enabled ? 'ok' : 'muted'}`} style={{ fontSize: 11, padding: '2px 8px' }}>
                          {enabled ? 'Visible' : 'Hidden'}
                        </span>
                      </div>
                      <p>{item.description}</p>
                    </div>
                    <button
                      id={`toggle-svc-${item.key}`}
                      type="button"
                      role="switch"
                      aria-checked={enabled}
                      aria-label={`Enable ${item.label} for customers`}
                      className="svc-switch"
                      disabled={savingServices}
                      onClick={() => handleToggleCustomerService(item.key)}
                    />
                  </div>
                );
              })}
            </div>

            <div className="svc-footer">
              <span className="muted" style={{ fontSize: 12.5 }}>
                {session.mode === 'cloud'
                  ? servicesDirty
                    ? 'Unsaved changes — save to update your live QR page.'
                    : 'Synced with your live Customer QR Page.'
                  : 'Preview mode: saved in this browser. Sign in with Shop Login ID to sync across all phones.'}
              </span>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                {enabledDraftCount < CUSTOMER_SERVICE_ITEMS.length && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={savingServices}
                    onClick={handleEnableAllServices}
                  >
                    Enable All
                  </button>
                )}
                <button
                  id="btn-save-customer-services"
                  type="button"
                  className="btn btn-primary"
                  disabled={savingServices || !servicesDirty}
                  onClick={() => void handleSaveCustomerServices()}
                >
                  {savingServices ? 'Saving…' : 'Save Changes'}
                </button>
              </div>
            </div>
          </section>

          <div className="dash-two-col">
          <section className="dash-panel" style={{ textAlign: 'center' }}>
            <div className="dash-card-head" style={{ justifyContent: 'center' }}>
              <h2 className="dash-card-title">Counter QR Standee</h2>
            </div>
            <p className="muted">Customers scan to upload and print directly.</p>
            <div className="dash-qr-frame">
              {qrDataUrl && <img className="qr-img" src={qrDataUrl} alt={`QR code for ${shopDisplayName}`} />}
              <div className="qr-url">{qrUrl}</div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  onOpenPublicSite();
                  window.setTimeout(() => window.print(), 250);
                }}
              >
                <IconPrinter size={16} />
                Print Standee
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  void navigator.clipboard?.writeText(qrUrl);
                  showToast('Copied Customer QR URL.');
                }}
              >
                <IconCopy size={15} />
                Copy Link
              </button>
            </div>
          </section>

          <section className="dash-panel">
            <div className="dash-card-head">
              <div className="dash-card-title-group">
                <span className="dash-card-icon"><IconRupee size={17} /></span>
                <h2 className="dash-card-title">Rate Card</h2>
              </div>
            </div>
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
        </div>
      )}

      {tab === 'sync' && (
        <div className="dash-two-col">
          <section className="dash-panel">
            <div className="dash-card-head">
              <div className="dash-card-title-group">
                <span className="dash-card-icon"><IconSync size={17} /></span>
                <h2 className="dash-card-title">PC Sync Status</h2>
              </div>
              <span className={pcStatusBadge.cls}>
                <span className="dash-dot" aria-hidden="true" />
                {pcStatusBadge.label}
              </span>
            </div>
            <dl className="dash-meta-list">
              <div>
                <dt>Shop ID</dt>
                <dd className="mono">{cloudData?.shop.id ?? session.shopId ?? config.slug}</dd>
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

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 18 }}>
              <a
                href={WINDOWS_MSI_DOWNLOAD_URL}
                className="btn btn-primary"
                target="_blank"
                rel="noopener noreferrer"
              >
                <IconDownload size={16} />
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

          <section className="dash-panel">
            <div className="dash-card-head">
              <h2 className="dash-card-title">Link PrintMantra Desktop</h2>
            </div>
            <ol className="dash-timeline">
              <li className="dash-timeline-step">
                <span className="dash-timeline-num">1</span>
                <span>Install and open <strong>PrintMantra Desktop</strong> on your Windows 10/11 PC.</span>
              </li>
              <li className="dash-timeline-step">
                <span className="dash-timeline-num">2</span>
                <span>Open the <strong>Dashboard Sync</strong> tab inside the desktop app.</span>
              </li>
              <li className="dash-timeline-step">
                <span className="dash-timeline-num">3</span>
                <span>
                  {session.loginId ? (
                    <>
                      Enter Login ID <strong className="mono">{session.loginId}</strong> and password, then click{' '}
                      <strong>Connect PC</strong>.
                    </>
                  ) : (
                    <>
                      Enter your Shop Login ID and password, then click <strong>Connect PC</strong>.
                    </>
                  )}
                </span>
              </li>
            </ol>
          </section>
        </div>
      )}
    </div>
  );
}
