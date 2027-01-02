import { countSelectedPages, estimatePricePaise } from './pricing';
import type {
  JobReceipt,
  JobStatus,
  PrintConfig,
  PublicShop,
  QuoteBreakdownSnapshot,
  UploadedDocument,
} from './types';

/**
 * Strictly opt-in static preview mode for public hosting without a connected shop PC
 * (e.g. GitHub Pages). Never active in local/Windows builds where PrintSetu.LocalService serves the app.
 */
export const IS_STATIC_PREVIEW = import.meta.env.VITE_STATIC_PREVIEW === 'true';

const PREVIEW_STORE_KEY = 'printsetu_static_preview_jobs_v1';

interface StoredPreviewRecord {
  doc: UploadedDocument;
  config: PrintConfig;
  selectedPageCount: number;
  status: JobStatus;
}

const previewJobs = new Map<string, StoredPreviewRecord>();

function persistPreviewJobs(): void {
  try {
    const obj: Record<string, StoredPreviewRecord> = {};
    for (const [id, rec] of previewJobs.entries()) {
      obj[id] = rec;
    }
    window.sessionStorage.setItem(PREVIEW_STORE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage unavailability in restricted browser modes.
  }
}

function hydratePreviewJob(jobId: string): StoredPreviewRecord | undefined {
  const cached = previewJobs.get(jobId);
  if (cached) return cached;
  try {
    const raw = window.sessionStorage.getItem(PREVIEW_STORE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Record<string, StoredPreviewRecord>;
    const entry = parsed[jobId];
    if (entry) {
      previewJobs.set(jobId, entry);
    }
    return entry;
  } catch {
    return undefined;
  }
}

export function buildPreviewShop(slug: string): PublicShop {
  const safeSlug = slug.trim() || 'demo';
  return {
    id: 'preview-shop-1',
    slug: safeSlug,
    name: safeSlug === 'demo' ? 'PrintMantra Demo Shop (Preview)' : `${safeSlug} (Preview)`,
    address: 'Static public preview — files stay in your browser',
    phone: '',
    whatsApp: '',
    openingHoursJson: JSON.stringify({ 'Mon – Sat': '09:30 AM – 08:30 PM', Sunday: 'Closed' }),
    supportInfo: 'Connect a Windows PC running PrintSetu.LocalService to enable real printing.',
    currencyCode: 'INR',
    counters: [
      { id: 'c1', code: 'C1', name: 'Main Counter' },
      { id: 'c2', code: 'C2', name: 'Express Counter' },
    ],
    services: [
      {
        id: 's1',
        code: 'print',
        name: 'Document Printing',
        description: 'Sample B&W and colour rates for preview only.',
      },
    ],
    priceRules: [
      {
        id: 'pr-a4-bw-s',
        serviceCode: 'print',
        counterId: null,
        paperSize: 'A4',
        isColour: false,
        isDuplex: false,
        unitPricePaise: 200,
        minChargePaise: 0,
        currencyCode: 'INR',
        ruleVersion: 1,
      },
      {
        id: 'pr-a4-bw-d',
        serviceCode: 'print',
        counterId: null,
        paperSize: 'A4',
        isColour: false,
        isDuplex: true,
        unitPricePaise: 150,
        minChargePaise: 0,
        currencyCode: 'INR',
        ruleVersion: 1,
      },
      {
        id: 'pr-a4-cl-s',
        serviceCode: 'print',
        counterId: null,
        paperSize: 'A4',
        isColour: true,
        isDuplex: false,
        unitPricePaise: 1000,
        minChargePaise: 0,
        currencyCode: 'INR',
        ruleVersion: 1,
      },
      {
        id: 'pr-a4-cl-d',
        serviceCode: 'print',
        counterId: null,
        paperSize: 'A4',
        isColour: true,
        isDuplex: true,
        unitPricePaise: 800,
        minChargePaise: 0,
        currencyCode: 'INR',
        ruleVersion: 1,
      },
      {
        id: 'pr-a3-bw-s',
        serviceCode: 'print',
        counterId: null,
        paperSize: 'A3',
        isColour: false,
        isDuplex: false,
        unitPricePaise: 500,
        minChargePaise: 0,
        currencyCode: 'INR',
        ruleVersion: 1,
      },
      {
        id: 'pr-a3-cl-s',
        serviceCode: 'print',
        counterId: null,
        paperSize: 'A3',
        isColour: true,
        isDuplex: false,
        unitPricePaise: 2000,
        minChargePaise: 0,
        currencyCode: 'INR',
        ruleVersion: 1,
      },
      {
        id: 'pr-4x6-cl-s',
        serviceCode: 'print',
        counterId: null,
        paperSize: '4x6',
        isColour: true,
        isDuplex: false,
        unitPricePaise: 2500,
        minChargePaise: 0,
        currencyCode: 'INR',
        ruleVersion: 1,
      },
    ],
    taxRules: [],
  };
}

async function estimateLocalPageCount(file: File): Promise<number> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg') || lower.endsWith('.png')) {
    return 1;
  }

  try {
    // Best-effort client-side PDF page count estimate for static preview only.
    const buffer = await file.arrayBuffer();
    const text = new TextDecoder('latin1').decode(buffer);
    const matches = text.match(/\/Type\s*\/Page\b(?!s)/g);
    return matches && matches.length > 0 ? matches.length : 1;
  } catch {
    return 1;
  }
}

export async function previewUploadDocument(
  file: File,
  onProgress: (percent: number) => void,
): Promise<UploadedDocument> {
  onProgress(35);
  const pageCount = await estimateLocalPageCount(file);
  onProgress(100);

  const now = Date.now();
  const docId = `preview-doc-${crypto.randomUUID()}`;
  const lower = file.name.toLowerCase();
  const contentType = lower.endsWith('.pdf')
    ? 'application/pdf'
    : lower.endsWith('.png')
      ? 'image/png'
      : 'image/jpeg';

  const doc: UploadedDocument = {
    documentId: docId,
    fileName: file.name,
    contentType,
    sizeBytes: file.size,
    pageCount,
    uploadToken: `preview-upload-${now}`,
    uploadTokenExpiresAtMs: now + 3_600_000,
  };
  return doc;
}

export function previewCreateQuotedJob(
  slug: string,
  counterId: string | null,
  doc: UploadedDocument,
  config: PrintConfig,
): JobReceipt {
  const shop = buildPreviewShop(slug);
  const selection = countSelectedPages(config.pageRange, doc.pageCount);
  const pageCount = selection.valid ? selection.count : doc.pageCount;
  const estimate = estimatePricePaise(shop.priceRules, shop.taxRules, config, pageCount, counterId);

  const jobId = `preview-job-${crypto.randomUUID()}`;
  const suffix = String(Math.floor(1000 + Math.random() * 9000));
  const jobNumber = `DEMO-${suffix}`;
  const now = Date.now();
  const statusToken = `preview-token-${crypto.randomUUID()}`;

  const breakdown: QuoteBreakdownSnapshot = {
    currencyCode: shop.currencyCode,
    subtotalPaise: estimate.subtotalPaise,
    discountPaise: 0,
    taxPaise: estimate.taxPaise,
    taxRateBasisPoints: 0,
    taxInclusive: false,
    totalPaise: estimate.totalPaise,
    maxRuleVersion: estimate.matchedRule?.ruleVersion ?? 1,
  };

  const status: JobStatus = {
    jobId,
    jobNumber,
    status: 'quoted',
    quotedAmountPaise: estimate.totalPaise,
    currencyCode: shop.currencyCode,
    quoteVersion: 1,
    paymentStatus: 'unpaid',
    createdAtMs: now,
    updatedAtMs: now,
    completedAtMs: null,
    items: [
      {
        documentName: doc.fileName,
        contentType: doc.contentType,
        copies: config.copies,
        pageRange: config.pageRange.trim() || 'all',
        colorMode: config.colorMode,
        paperSize: config.paperSize,
        orientation: config.orientation,
        duplexMode: config.duplexMode,
        scalingMode: config.scalingMode,
        pageCount,
        lineAmountPaise: estimate.subtotalPaise,
      },
    ],
    timeline: [
      {
        fromStatus: 'draft',
        toStatus: 'quoted',
        reason: 'Sample estimate calculated locally in your browser (static preview).',
        occurredAtMs: now,
      },
    ],
  };

  previewJobs.set(jobId, { doc, config, selectedPageCount: pageCount, status });
  persistPreviewJobs();

  return {
    jobId,
    jobNumber,
    isDuplicate: false,
    status: 'quoted',
    quoteVersion: 1,
    quotedAmountPaise: estimate.totalPaise,
    currencyCode: shop.currencyCode,
    pricingBreakdownJson: JSON.stringify(breakdown),
    statusToken,
    statusTokenExpiresAtMs: now + 3_600_000,
  };
}

export function previewAcceptJobQuote(jobId: string): { jobId: string; jobNumber: string; status: string } {
  const existing = hydratePreviewJob(jobId);
  const now = Date.now();
  if (!existing) {
    return { jobId, jobNumber: 'DEMO', status: 'queued' };
  }

  existing.status.status = 'queued';
  existing.status.updatedAtMs = now;
  existing.status.timeline = [
    ...existing.status.timeline,
    {
      fromStatus: 'quoted',
      toStatus: 'queued',
      reason: 'Simulated preview only — no shop PC is connected, so nothing was sent to a printer.',
      occurredAtMs: now,
    },
  ];
  persistPreviewJobs();

  return {
    jobId: existing.status.jobId,
    jobNumber: existing.status.jobNumber,
    status: existing.status.status,
  };
}

export function previewFetchJobStatus(jobId: string): JobStatus {
  const existing = hydratePreviewJob(jobId);
  if (existing) {
    return { ...existing.status, timeline: [...existing.status.timeline] };
  }

  const now = Date.now();
  return {
    jobId,
    jobNumber: 'DEMO',
    status: 'queued',
    quotedAmountPaise: 0,
    currencyCode: 'INR',
    quoteVersion: 1,
    paymentStatus: 'unpaid',
    createdAtMs: now,
    updatedAtMs: now,
    completedAtMs: null,
    items: [],
    timeline: [
      {
        fromStatus: 'quoted',
        toStatus: 'queued',
        reason: 'Simulated preview session (not connected to a shop printer).',
        occurredAtMs: now,
      },
    ],
  };
}
