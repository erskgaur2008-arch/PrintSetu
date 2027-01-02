import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiRequestError,
  acceptJobQuote,
  createQuotedJob,
  fetchJobStatus,
  fetchPhotoPresets,
  fetchPublicShop,
  uploadDocumentWithProgress,
} from './api';
import { BatchPhotoTool } from './BatchPhotoTool';
import { DocumentScanPanel, type DocumentScanOptions } from './DocumentScanPanel';
import { FileCompressorTool } from './FileCompressorTool';
import { IdCardTool } from './IdCardTool';
import { ImageConverterTool } from './ImageConverterTool';
import { PassportPhotoTool } from './PassportPhotoTool';
import { RemoteRelayPanel } from './RemoteRelayPanel';
import { SignatureTool } from './SignatureTool';
import { IS_STATIC_PREVIEW } from './previewMode';
import { getRelayParamsFromSearch } from './remoteRelay';
import { BUILT_IN_PHOTO_PRESETS, canvasToPngFile, type PassportPhotoPreset } from './sheetLayout';
import {
  countSelectedPages,
  estimatePricePaise,
  formatBytes,
  formatJobStatusLabel,
  formatMoney,
  isTerminalJobStatus,
} from './pricing';
import type {
  JobReceipt,
  JobStatus,
  PrintConfig,
  PublicShop,
  QuoteBreakdownSnapshot,
  UploadedDocument,
} from './types';

interface SavedActiveJob {
  shopSlug: string;
  jobId: string;
  jobNumber: string;
  statusToken: string;
  expiresAtMs: number;
}

type WorkflowStep = 'upload' | 'quote' | 'receipt';
type ToolMode = 'document' | 'passport' | 'id_card' | 'batch_photo' | 'compressor' | 'signature' | 'converter';

const SESSION_KEY = 'printsetu_active_job_v1';
const ACCEPTED_TYPES = ['.pdf', '.jpg', '.jpeg', '.png'];
const MAX_CLIENT_BYTES = 25 * 1024 * 1024;

function readQueryContext(): { shopSlug: string; counterId: string | null } {
  const params = new URLSearchParams(window.location.search);
  const slug = (params.get('shop') ?? 'demo').trim() || 'demo';
  const counterId = params.get('counter')?.trim() || null;
  return { shopSlug: slug, counterId };
}

function loadSavedJob(shopSlug: string): SavedActiveJob | null {
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedActiveJob;
    if (parsed.shopSlug !== shopSlug || parsed.expiresAtMs <= Date.now()) {
      window.sessionStorage.removeItem(SESSION_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function saveActiveJob(job: SavedActiveJob | null): void {
  try {
    if (!job) {
      window.sessionStorage.removeItem(SESSION_KEY);
    } else {
      window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(job));
    }
  } catch {
    // Ignore storage unavailability in restricted browser modes.
  }
}

function parseBreakdown(raw: string): QuoteBreakdownSnapshot | null {
  try {
    return JSON.parse(raw) as QuoteBreakdownSnapshot;
  } catch {
    return null;
  }
}

export function App() {
  const { shopSlug, counterId } = useMemo(() => readQueryContext(), []);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [shop, setShop] = useState<PublicShop | null>(null);
  const [loadingShop, setLoadingShop] = useState(true);
  const [shopError, setShopError] = useState<string | null>(null);

  const [step, setStep] = useState<WorkflowStep>('upload');
  const [toolMode, setToolMode] = useState<ToolMode>('document');
  const [photoPresets, setPhotoPresets] = useState<PassportPhotoPreset[]>(BUILT_IN_PHOTO_PRESETS);
  const [uploadedDoc, setUploadedDoc] = useState<UploadedDocument | null>(null);
  const [scanOptions, setScanOptions] = useState<DocumentScanOptions>({
    autoCrop: false,
    enhanceMode: 'none',
    rotationDeg: 0,
  });
  const scanCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const scanModifiedRef = useRef<boolean>(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const [config, setConfig] = useState<PrintConfig>({
    serviceCode: 'print',
    paperSize: 'A4',
    colorMode: 'bw',
    orientation: 'portrait',
    duplexMode: 'simplex',
    scalingMode: 'fit',
    copies: 1,
    pageRange: 'all',
  });

  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => crypto.randomUUID());
  const [receipt, setReceipt] = useState<JobReceipt | null>(null);
  const [activeToken, setActiveToken] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState<JobStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showRates, setShowRates] = useState(false);

  // Load shop profile, photo presets, and resume any non-expired active receipt in sessionStorage.
  useEffect(() => {
    let cancelled = false;
    setLoadingShop(true);
    setShopError(null);

    void fetchPhotoPresets().then((presets) => {
      if (!cancelled && presets.length > 0) {
        setPhotoPresets(presets);
      }
    });

    fetchPublicShop(shopSlug)
      .then((data) => {
        if (cancelled) return;
        setShop(data);
        if (data.services.length > 0) {
          setConfig((prev) => ({
            ...prev,
            serviceCode: data.services[0].code,
            paperSize: data.priceRules[0]?.paperSize ?? 'A4',
          }));
        }

        const saved = loadSavedJob(shopSlug);
        if (saved) {
          setActiveToken(saved.statusToken);
          setReceipt({
            jobId: saved.jobId,
            jobNumber: saved.jobNumber,
            isDuplicate: true,
            status: 'queued',
            quoteVersion: 0,
            quotedAmountPaise: 0,
            currencyCode: data.currencyCode,
            pricingBreakdownJson: '{}',
            statusToken: saved.statusToken,
            statusTokenExpiresAtMs: saved.expiresAtMs,
          });
          setStep('receipt');
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setShopError(
          err instanceof Error
            ? err.message
            : 'Unable to load shop information from the local print server.',
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingShop(false);
      });

    return () => {
      cancelled = true;
    };
  }, [shopSlug]);

  // Revoke object URLs created for image previews on change/unmount.
  useEffect(() => {
    return () => {
      if (uploadedDoc?.previewUrl) {
        URL.revokeObjectURL(uploadedDoc.previewUrl);
      }
    };
  }, [uploadedDoc?.previewUrl]);

  // Poll scoped job status while on receipt step until terminal or token expires.
  const refreshStatus = useCallback(async (jobId: string, token: string) => {
    try {
      const status = await fetchJobStatus(jobId, token);
      setJobStatus(status);
      if (isTerminalJobStatus(status.status)) {
        return true;
      }
    } catch (err: unknown) {
      if (err instanceof ApiRequestError && (err.status === 401 || err.status === 403)) {
        setError('Your temporary job tracking token has expired. Ask the counter for your order number.');
        return true;
      }
    }
    return false;
  }, []);

  useEffect(() => {
    if (step !== 'receipt' || !receipt?.jobId || !activeToken) {
      return;
    }

    let stopped = false;
    let timer: number | undefined;

    const poll = async () => {
      if (stopped) return;
      const done = await refreshStatus(receipt.jobId, activeToken);
      if (!stopped && !done) {
        timer = window.setTimeout(() => void poll(), 5000);
      }
    };

    void poll();
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [step, receipt?.jobId, activeToken, refreshStatus]);

  const availablePaperSizes = useMemo(() => {
    if (!shop) return ['A4'];
    const unique = Array.from(new Set(shop.priceRules.map((r) => r.paperSize)));
    return unique.length > 0 ? unique : ['A4'];
  }, [shop]);

  const counterLabel = useMemo(() => {
    if (!counterId || !shop) return null;
    const match = shop.counters.find((c) => c.id === counterId || c.code === counterId);
    return match ? match.name : counterId;
  }, [counterId, shop]);

  const pageSelection = useMemo(
    () =>
      uploadedDoc
        ? countSelectedPages(config.pageRange, uploadedDoc.pageCount)
        : { valid: true, count: 0 },
    [config.pageRange, uploadedDoc],
  );

  const clientEstimate = useMemo(() => {
    if (!shop || !uploadedDoc || !pageSelection.valid) {
      return { matchedRule: null, subtotalPaise: 0, taxPaise: 0, totalPaise: 0 };
    }
    return estimatePricePaise(shop.priceRules, shop.taxRules, config, pageSelection.count, counterId);
  }, [shop, uploadedDoc, pageSelection, config, counterId]);

  const handleFileSelected = async (file: File | null) => {
    if (!file || !shop) return;
    setError(null);

    const lower = file.name.toLowerCase();
    const validExt = ACCEPTED_TYPES.some((ext) => lower.endsWith(ext));
    if (!validExt) {
      setError('Unsupported file type. Please choose a PDF, JPG, JPEG, or PNG file.');
      return;
    }

    if (file.size === 0) {
      setError('Selected file is empty.');
      return;
    }

    if (file.size > MAX_CLIENT_BYTES) {
      setError(`File is too large (${formatBytes(file.size)}). Maximum allowed is 25 MB.`);
      return;
    }

    setBusy(true);
    setUploadProgress(0);
    try {
      const uploaded = await uploadDocumentWithProgress(shop.slug, file, (pct) => setUploadProgress(pct));
      const previewUrl = uploaded.contentType.startsWith('image/') ? URL.createObjectURL(file) : undefined;
      setUploadedDoc({ ...uploaded, previewUrl });
      setScanOptions({ autoCrop: false, enhanceMode: 'none', rotationDeg: 0 });
      scanCanvasRef.current = null;
      scanModifiedRef.current = false;
      setConfig((prev) => ({ ...prev, pageRange: 'all' }));
      setIdempotencyKey(crypto.randomUUID());
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Upload failed. Please retry.');
    } finally {
      setBusy(false);
      setUploadProgress(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleProcessedCanvasReady = useCallback(
    (canvas: HTMLCanvasElement | null, isModified: boolean) => {
      scanCanvasRef.current = canvas;
      scanModifiedRef.current = isModified;
    },
    [],
  );

  const handleRequestQuote = async () => {
    if (!shop || !uploadedDoc || !pageSelection.valid) return;
    setError(null);
    setBusy(true);

    try {
      let targetDoc = uploadedDoc;
      if (scanModifiedRef.current && scanCanvasRef.current) {
        const baseName = uploadedDoc.fileName.replace(/\.[^.]+$/, '') || 'document';
        const enhancedFile = await canvasToPngFile(scanCanvasRef.current, `${baseName}-scan.png`);
        const reuploaded = await uploadDocumentWithProgress(shop.slug, enhancedFile, (pct) =>
          setUploadProgress(pct),
        );
        targetDoc = { ...reuploaded, previewUrl: uploadedDoc.previewUrl };
      }

      const created = await createQuotedJob(shop.slug, counterId, idempotencyKey, targetDoc, config);
      setReceipt(created);
      if (created.statusToken) {
        setActiveToken(created.statusToken);
      }
      setStep('quote');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not calculate server quote.');
    } finally {
      setBusy(false);
      setUploadProgress(null);
    }
  };

  const handleSheetReady = async (file: File, suggestedConfig: Partial<PrintConfig>) => {
    if (!shop) return;
    setError(null);
    setBusy(true);
    setUploadProgress(0);

    try {
      const uploaded = await uploadDocumentWithProgress(shop.slug, file, (pct) => setUploadProgress(pct));
      const previewUrl = URL.createObjectURL(file);
      const nextDoc: UploadedDocument = { ...uploaded, previewUrl };
      const nextConfig: PrintConfig = { ...config, ...suggestedConfig, pageRange: 'all' };
      const nextKey = crypto.randomUUID();

      setUploadedDoc(nextDoc);
      setScanOptions({ autoCrop: false, enhanceMode: 'none', rotationDeg: 0 });
      scanCanvasRef.current = null;
      scanModifiedRef.current = false;
      setConfig(nextConfig);
      setIdempotencyKey(nextKey);

      const created = await createQuotedJob(shop.slug, counterId, nextKey, nextDoc, nextConfig);
      setReceipt(created);
      if (created.statusToken) {
        setActiveToken(created.statusToken);
      }
      setToolMode('document');
      setStep('quote');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not upload sheet or calculate quote.');
    } finally {
      setBusy(false);
      setUploadProgress(null);
    }
  };

  const handleConfirmAndSend = async () => {
    if (!shop || !receipt || !activeToken) return;
    setError(null);
    setBusy(true);

    try {
      await acceptJobQuote(receipt.jobId, activeToken, receipt.quoteVersion, receipt.quotedAmountPaise);
      saveActiveJob({
        shopSlug: shop.slug,
        jobId: receipt.jobId,
        jobNumber: receipt.jobNumber,
        statusToken: activeToken,
        expiresAtMs: receipt.statusTokenExpiresAtMs ?? Date.now() + 24 * 3_600_000,
      });
      setStep('receipt');
      await refreshStatus(receipt.jobId, activeToken);
    } catch (err: unknown) {
      if (err instanceof ApiRequestError && err.status === 409) {
        setError('The shop price or quote changed/expired. Go back and request a fresh quote.');
      } else {
        setError(err instanceof Error ? err.message : 'Could not confirm order. Please retry.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleStartNewJob = () => {
    saveActiveJob(null);
    setUploadedDoc(null);
    setScanOptions({ autoCrop: false, enhanceMode: 'none', rotationDeg: 0 });
    scanCanvasRef.current = null;
    scanModifiedRef.current = false;
    setReceipt(null);
    setActiveToken(null);
    setJobStatus(null);
    setError(null);
    setIdempotencyKey(crypto.randomUUID());
    setStep('upload');
  };

  const breakdown = receipt ? parseBreakdown(receipt.pricingBreakdownJson) : null;

  return (
    <main className="page-shell">
      <header className="shop-header">
        <div>
          <div className="brand-mark">
            <img src="./favicon.svg" alt="" width={24} height={24} style={{ borderRadius: 6, flexShrink: 0 }} />
            <span>PrintSetu Local</span>
          </div>
          <h1 className="shop-title">{shop ? shop.name : 'PrintSetu'}</h1>
          <p className="shop-subtitle">
            {shop ? (shop.address || 'Upload & print directly on shop Wi-Fi') : 'Connecting to local print server…'}
          </p>
        </div>
        {counterLabel && <span className="counter-chip">{counterLabel}</span>}
      </header>

      {(() => {
        const relayCtx = getRelayParamsFromSearch(window.location.search);
        return relayCtx ? (
          <RemoteRelayPanel shopId={relayCtx.shopId} relayUrl={relayCtx.relayUrl} />
        ) : null;
      })()}

      {IS_STATIC_PREVIEW && !getRelayParamsFromSearch(window.location.search) && (
        <div className="alert alert-warning" role="status" style={{ fontSize: 13 }}>
          <strong>Preview mode:</strong> No shop PC is connected. Files stay on your device.
        </div>
      )}

      <nav className="stepper" aria-label="Order steps">
        <div className={`step-pill ${step === 'upload' ? 'active' : 'done'}`}>
          <span className="step-num">1</span>
          <span>Upload</span>
        </div>
        <div className={`step-pill ${step === 'quote' ? 'active' : step === 'receipt' ? 'done' : ''}`}>
          <span className="step-num">2</span>
          <span>Quote</span>
        </div>
        <div className={`step-pill ${step === 'receipt' ? 'active' : ''}`}>
          <span className="step-num">3</span>
          <span>Track</span>
        </div>
      </nav>

      {loadingShop && (
        <section className="sheet" aria-live="polite">
          <p className="muted">Loading verified shop profile and current rates…</p>
        </section>
      )}

      {!loadingShop && shopError && (
        <section className="sheet">
          <div className="alert alert-error" role="alert">
            {shopError}
          </div>
          <button
            id="btn-retry-shop"
            type="button"
            className="btn btn-secondary"
            onClick={() => window.location.reload()}
          >
            Retry Connection
          </button>
        </section>
      )}

      {!loadingShop && shop && step === 'upload' && (
        <section className="sheet">
          <div className="mode-tabs" role="tablist" aria-label="Choose print service">
            <button
              id="tab-document"
              type="button"
              role="tab"
              aria-selected={toolMode === 'document'}
              className={`mode-tab ${toolMode === 'document' ? 'active' : ''}`}
              onClick={() => {
                setError(null);
                setToolMode('document');
              }}
            >
              Document Print
            </button>
            <button
              id="tab-passport"
              type="button"
              role="tab"
              aria-selected={toolMode === 'passport'}
              className={`mode-tab ${toolMode === 'passport' ? 'active' : ''}`}
              onClick={() => {
                setError(null);
                setToolMode('passport');
              }}
            >
              Passport Photo
            </button>
            <button
              id="tab-id-card"
              type="button"
              role="tab"
              aria-selected={toolMode === 'id_card'}
              className={`mode-tab ${toolMode === 'id_card' ? 'active' : ''}`}
              onClick={() => {
                setError(null);
                setToolMode('id_card');
              }}
            >
              ID Card A4
            </button>
            <button
              id="tab-batch-photo"
              type="button"
              role="tab"
              aria-selected={toolMode === 'batch_photo'}
              className={`mode-tab ${toolMode === 'batch_photo' ? 'active' : ''}`}
              onClick={() => {
                setError(null);
                setToolMode('batch_photo');
              }}
            >
              Name &amp; Date
            </button>
            <button
              id="tab-compressor"
              type="button"
              role="tab"
              aria-selected={toolMode === 'compressor'}
              className={`mode-tab ${toolMode === 'compressor' ? 'active' : ''}`}
              onClick={() => {
                setError(null);
                setToolMode('compressor');
              }}
            >
              KB Compressor
            </button>
            <button
              id="tab-signature"
              type="button"
              role="tab"
              aria-selected={toolMode === 'signature'}
              className={`mode-tab ${toolMode === 'signature' ? 'active' : ''}`}
              onClick={() => {
                setError(null);
                setToolMode('signature');
              }}
            >
              Signature
            </button>
            <button
              id="tab-converter"
              type="button"
              role="tab"
              aria-selected={toolMode === 'converter'}
              className={`mode-tab ${toolMode === 'converter' ? 'active' : ''}`}
              onClick={() => {
                setError(null);
                setToolMode('converter');
              }}
            >
              Converter
            </button>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2 className="section-heading">
              {toolMode === 'document'
                ? 'Upload Document'
                : toolMode === 'passport'
                  ? 'Photo Print & Sizes'
                  : toolMode === 'id_card'
                    ? 'ID Card Front + Back'
                    : toolMode === 'batch_photo'
                      ? 'Batch Name & Date Photo'
                      : toolMode === 'compressor'
                        ? 'File Compressor (KB)'
                        : toolMode === 'signature'
                          ? 'Signature Crop & Compress'
                          : 'Image Converter'}
            </h2>
            <button
              id="btn-toggle-rates"
              type="button"
              className="btn-link"
              onClick={() => setShowRates((v) => !v)}
            >
              {showRates ? 'Hide Rates' : 'Price Guide'}
            </button>
          </div>

          {showRates && (
            <div className="rate-list" aria-label="Shop price guide">
              {shop.priceRules.length === 0 && <p className="muted">No active pricing rules published yet.</p>}
              {shop.priceRules.map((rule) => (
                <div className="rate-item" key={rule.id}>
                  <span>
                    {rule.paperSize} • {rule.isColour ? 'Colour' : 'B&W'} • {rule.isDuplex ? 'Duplex' : 'Single-sided'}
                  </span>
                  <strong className="tabular">{formatMoney(rule.unitPricePaise, rule.currencyCode)} / pg</strong>
                </div>
              ))}
            </div>
          )}

          {error && (
            <div className="alert alert-error" role="alert">
              {error}
            </div>
          )}

          {toolMode === 'passport' && (
            <PassportPhotoTool
              presets={photoPresets}
              availablePaperSizes={availablePaperSizes}
              busy={busy}
              onSheetReady={handleSheetReady}
            />
          )}

          {toolMode === 'id_card' && (
            <IdCardTool
              availablePaperSizes={availablePaperSizes}
              busy={busy}
              onSheetReady={handleSheetReady}
            />
          )}

          {toolMode === 'batch_photo' && <BatchPhotoTool />}

          {toolMode === 'compressor' && <FileCompressorTool />}

          {toolMode === 'signature' && <SignatureTool />}

          {toolMode === 'converter' && <ImageConverterTool />}

          {toolMode === 'document' && (
            <>
          {!uploadedDoc ? (
            <label
              htmlFor="file-upload-input"
              className={`upload-zone ${dragOver ? 'drag-over' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                void handleFileSelected(e.dataTransfer.files[0] ?? null);
              }}
            >
              <input
                ref={fileInputRef}
                id="file-upload-input"
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                onChange={(e) => void handleFileSelected(e.target.files?.[0] ?? null)}
                disabled={busy}
              />
              <span className="upload-title">Tap to choose PDF or photo</span>
              <span className="upload-hint">PDF, JPG, or PNG • Max 25 MB</span>
              {uploadProgress !== null && (
                <div className="progress-track" aria-label={`Upload progress ${uploadProgress}%`}>
                  <div className="progress-fill" style={{ width: `${uploadProgress}%` }} />
                </div>
              )}
            </label>
          ) : (
            <div className="doc-row">
              {uploadedDoc.previewUrl ? (
                <img src={uploadedDoc.previewUrl} alt="Document preview" className="doc-thumb" />
              ) : (
                <div className="doc-badge">PDF</div>
              )}
              <div className="doc-meta">
                <div className="doc-name" title={uploadedDoc.fileName}>
                  {uploadedDoc.fileName}
                </div>
                <div className="doc-sub tabular">
                  {uploadedDoc.pageCount} {uploadedDoc.pageCount === 1 ? 'page' : 'pages'} • {formatBytes(uploadedDoc.sizeBytes)}
                </div>
              </div>
              <button
                id="btn-change-file"
                type="button"
                className="btn-link"
                onClick={() => {
                  setUploadedDoc(null);
                  setScanOptions({ autoCrop: false, enhanceMode: 'none', rotationDeg: 0 });
                  scanCanvasRef.current = null;
                  scanModifiedRef.current = false;
                }}
                disabled={busy}
              >
                Change
              </button>
            </div>
          )}

          {uploadedDoc && (
            <>
              {uploadedDoc.contentType.startsWith('image/') && uploadedDoc.previewUrl && (
                <DocumentScanPanel
                  imageUrl={uploadedDoc.previewUrl}
                  fileName={uploadedDoc.fileName}
                  options={scanOptions}
                  onChange={setScanOptions}
                  onProcessedCanvasReady={handleProcessedCanvasReady}
                />
              )}

              <div className="field">
                <span className="field-label">Colour Mode</span>
                <div className="segmented" role="group" aria-label="Colour Mode">
                  <button
                    id="btn-color-bw"
                    type="button"
                    className={`seg-btn ${config.colorMode === 'bw' ? 'selected' : ''}`}
                    onClick={() => setConfig((p) => ({ ...p, colorMode: 'bw' }))}
                  >
                    Black &amp; White
                  </button>
                  <button
                    id="btn-color-colour"
                    type="button"
                    className={`seg-btn ${config.colorMode === 'colour' ? 'selected' : ''}`}
                    onClick={() => setConfig((p) => ({ ...p, colorMode: 'colour' }))}
                  >
                    Colour
                  </button>
                </div>
              </div>

              <div className="field-grid">
                <div className="field">
                  <label className="field-label" htmlFor="select-paper-size">
                    Paper Size
                  </label>
                  <select
                    id="select-paper-size"
                    className="select"
                    value={config.paperSize}
                    onChange={(e) => setConfig((p) => ({ ...p, paperSize: e.target.value }))}
                  >
                    {availablePaperSizes.map((size) => (
                      <option key={size} value={size}>
                        {size}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label className="field-label" htmlFor="select-duplex">
                    Sides
                  </label>
                  <select
                    id="select-duplex"
                    className="select"
                    value={config.duplexMode}
                    onChange={(e) =>
                      setConfig((p) => ({
                        ...p,
                        duplexMode: e.target.value as PrintConfig['duplexMode'],
                      }))
                    }
                  >
                    <option value="simplex">Single-sided</option>
                    <option value="duplex_long">Double-sided (Long edge)</option>
                    <option value="duplex_short">Double-sided (Short edge)</option>
                  </select>
                </div>
              </div>

              <div className="field-grid">
                <div className="field">
                  <span className="field-label">Copies</span>
                  <div className="copies-stepper">
                    <button
                      id="btn-copies-dec"
                      type="button"
                      className="copies-btn"
                      aria-label="Decrease copies"
                      onClick={() => setConfig((p) => ({ ...p, copies: Math.max(1, p.copies - 1) }))}
                    >
                      −
                    </button>
                    <span className="copies-value tabular" id="copies-value">
                      {config.copies}
                    </span>
                    <button
                      id="btn-copies-inc"
                      type="button"
                      className="copies-btn"
                      aria-label="Increase copies"
                      onClick={() => setConfig((p) => ({ ...p, copies: Math.min(500, p.copies + 1) }))}
                    >
                      +
                    </button>
                  </div>
                </div>

                <div className="field">
                  <label className="field-label" htmlFor="input-page-range">
                    Pages (1–{uploadedDoc.pageCount})
                  </label>
                  <input
                    id="input-page-range"
                    className="input"
                    type="text"
                    value={config.pageRange}
                    placeholder="all or 1-3, 5"
                    onChange={(e) => setConfig((p) => ({ ...p, pageRange: e.target.value }))}
                  />
                </div>
              </div>

              <div className="field-grid">
                <div className="field">
                  <label className="field-label" htmlFor="select-orientation">
                    Orientation
                  </label>
                  <select
                    id="select-orientation"
                    className="select"
                    value={config.orientation}
                    onChange={(e) =>
                      setConfig((p) => ({ ...p, orientation: e.target.value as PrintConfig['orientation'] }))
                    }
                  >
                    <option value="portrait">Portrait</option>
                    <option value="landscape">Landscape</option>
                  </select>
                </div>

                <div className="field">
                  <label className="field-label" htmlFor="select-scaling">
                    Scaling
                  </label>
                  <select
                    id="select-scaling"
                    className="select"
                    value={config.scalingMode}
                    onChange={(e) =>
                      setConfig((p) => ({ ...p, scalingMode: e.target.value as PrintConfig['scalingMode'] }))
                    }
                  >
                    <option value="fit">Fit to page</option>
                    <option value="actual">Actual size</option>
                    <option value="shrink">Shrink oversized</option>
                  </select>
                </div>
              </div>

              {!pageSelection.valid && (
                <div className="alert alert-warning" role="alert">
                  {pageSelection.error}
                </div>
              )}

              <div className="price-summary">
                <div className="price-row total">
                  <span>Estimated Total</span>
                  <span className="tabular">
                    {clientEstimate.matchedRule
                      ? formatMoney(clientEstimate.totalPaise, shop.currencyCode)
                      : 'Calculated at Quote'}
                  </span>
                </div>
                <span className="estimate-note">
                  Final total confirmed at quote step.
                </span>
              </div>

              <button
                id="btn-get-quote"
                type="button"
                className="btn btn-primary"
                disabled={busy || !pageSelection.valid}
                onClick={() => void handleRequestQuote()}
              >
                {busy ? 'Calculating Quote…' : 'Review Server Quote'}
              </button>
            </>
          )}
            </>
          )}
        </section>
      )}

      {!loadingShop && shop && step === 'quote' && receipt && (
        <section className="sheet">
          <h2 className="section-heading">Confirm Official Quote</h2>
          <p className="muted">
            Calculated directly by <strong>{shop.name}</strong> (rule version v{receipt.quoteVersion}).
          </p>

          {error && (
            <div className="alert alert-error" role="alert">
              {error}
            </div>
          )}

          <div className="doc-row">
            <div className="doc-badge">{uploadedDoc?.contentType === 'application/pdf' ? 'PDF' : 'IMG'}</div>
            <div className="doc-meta">
              <div className="doc-name">{uploadedDoc?.fileName ?? receipt.jobNumber}</div>
              <div className="doc-sub">
                {config.paperSize} • {config.colorMode === 'colour' ? 'Colour' : 'B&W'} •{' '}
                {config.copies} {config.copies === 1 ? 'copy' : 'copies'} • Pages: {config.pageRange || 'all'}
              </div>
            </div>
          </div>

          <div className="price-summary">
            {breakdown && (
              <>
                <div className="price-row">
                  <span>Subtotal</span>
                  <span className="tabular">{formatMoney(breakdown.subtotalPaise, receipt.currencyCode)}</span>
                </div>
                {breakdown.discountPaise > 0 && (
                  <div className="price-row">
                    <span>Discount</span>
                    <span className="tabular">−{formatMoney(breakdown.discountPaise, receipt.currencyCode)}</span>
                  </div>
                )}
                {breakdown.taxPaise > 0 && (
                  <div className="price-row">
                    <span>Tax {breakdown.taxInclusive ? '(included)' : ''}</span>
                    <span className="tabular">{formatMoney(breakdown.taxPaise, receipt.currencyCode)}</span>
                  </div>
                )}
              </>
            )}
            <div className="price-row total">
              <span>{IS_STATIC_PREVIEW ? 'Sample Preview Total' : 'Authoritative Total'}</span>
              <span className="tabular">{formatMoney(receipt.quotedAmountPaise, receipt.currencyCode)}</span>
            </div>
          </div>

          <div className="button-row">
            <button
              id="btn-back-upload"
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => {
                setError(null);
                setIdempotencyKey(crypto.randomUUID());
                setStep('upload');
              }}
            >
              Edit
            </button>
            <button
              id="btn-confirm-print"
              type="button"
              className="btn btn-primary"
              disabled={busy || !activeToken}
              onClick={() => void handleConfirmAndSend()}
            >
              {busy ? 'Sending…' : 'Confirm & Send to Counter'}
            </button>
          </div>
        </section>
      )}

      {!loadingShop && shop && step === 'receipt' && receipt && (
        <section className="sheet receipt-ticket">
          <div className="job-number-box">
            <div className="job-number-label">Your Order Number</div>
            <div className="job-number-value" id="receipt-job-number">
              {jobStatus?.jobNumber ?? receipt.jobNumber}
            </div>
            <div className="status-badge" id="receipt-status-badge">
              {formatJobStatusLabel(jobStatus?.status ?? receipt.status)}
            </div>
          </div>

          {error && (
            <div className="alert alert-warning" role="alert">
              {error}
            </div>
          )}

          {jobStatus && (
            <>
              <div className="price-summary" style={{ borderTop: 'none', paddingTop: 0 }}>
                <div className="price-row total" style={{ borderTop: 'none', paddingTop: 0 }}>
                  <span>Amount Due at Counter</span>
                  <span className="tabular">{formatMoney(jobStatus.quotedAmountPaise, jobStatus.currencyCode)}</span>
                </div>
              </div>

              <div>
                <h2 className="section-heading" style={{ fontSize: 14, marginBottom: 10 }}>
                  Order Progress
                </h2>
                <ul className="timeline">
                  {jobStatus.timeline.map((entry, idx) => (
                    <li className="timeline-item" key={`${entry.occurredAtMs}-${idx}`}>
                      <span className="timeline-dot" aria-hidden="true" />
                      <div>
                        <strong>{formatJobStatusLabel(entry.toStatus)}</strong>
                        <div className="muted">{entry.reason}</div>
                        <div className="timeline-time">
                          {new Date(entry.occurredAtMs).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </>
          )}

          <button id="btn-new-print" type="button" className="btn btn-secondary" onClick={handleStartNewJob}>
            Print Another Document
          </button>
        </section>
      )}

      <footer className="privacy-footer">
        {IS_STATIC_PREVIEW
          ? 'Files stay on your device in preview mode.'
          : 'Files are deleted after printing.'}
      </footer>
    </main>
  );
}
