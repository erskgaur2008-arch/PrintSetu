import {
  IS_STATIC_PREVIEW,
  buildPreviewShop,
  previewAcceptJobQuote,
  previewCreateQuotedJob,
  previewFetchJobStatus,
  previewUploadDocument,
} from './previewMode';
import {
  BUILT_IN_PHOTO_PRESETS,
  type PassportPhotoPreset,
} from './sheetLayout';
import {
  DEFAULT_CUSTOMER_SERVICES,
  normalizeCustomerServices,
  type ApiErrorPayload,
  type CustomerServicesMap,
  type JobReceipt,
  type JobStatus,
  type PrintConfig,
  type PublicShop,
  type UploadedDocument,
} from './types';

export class ApiRequestError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? '';
const CLOUD_API_BASE =
  import.meta.env.VITE_CLOUD_API_BASE_URL ?? 'https://printsetu-admin-cloud-556215778605.asia-east1.run.app';
const CUSTOMER_SERVICES_LOCAL_PREFIX = 'printsetu_customer_services_v1:';

function readLocalPreviewCustomerServices(slug: string): CustomerServicesMap | null {
  try {
    const raw = window.localStorage.getItem(`${CUSTOMER_SERVICES_LOCAL_PREFIX}${slug.trim().toLowerCase() || 'demo'}`);
    if (!raw) return null;
    return normalizeCustomerServices(JSON.parse(raw) as Partial<Record<string, unknown>>);
  } catch {
    return null;
  }
}

export async function fetchPublicCustomerServices(slug: string): Promise<CustomerServicesMap> {
  const safeSlug = slug.trim().toLowerCase() || 'demo';
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(
      `${CLOUD_API_BASE}/api/v1/public/customer-services?slug=${encodeURIComponent(safeSlug)}`,
      { headers: { Accept: 'application/json' }, signal: controller.signal },
    );
    if (response.ok) {
      const data = (await response.json()) as {
        configured?: boolean;
        customerServices?: Partial<Record<string, unknown>>;
      };
      if (data.configured && data.customerServices) {
        return normalizeCustomerServices(data.customerServices);
      }
    }
  } catch {
    // Gracefully fall back if offline or backend unavailable.
  } finally {
    window.clearTimeout(timeout);
  }

  return readLocalPreviewCustomerServices(safeSlug) ?? { ...DEFAULT_CUSTOMER_SERVICES };
}

async function parseError(response: Response): Promise<ApiRequestError> {
  try {
    const body = (await response.json()) as Partial<ApiErrorPayload>;
    return new ApiRequestError(
      response.status,
      body.code ?? 'request_failed',
      body.message ?? `Request failed (${response.status}).`,
    );
  } catch {
    return new ApiRequestError(response.status, 'request_failed', `Request failed (${response.status}).`);
  }
}

export async function fetchPublicShop(slug: string): Promise<PublicShop> {
  if (IS_STATIC_PREVIEW) {
    return buildPreviewShop(slug);
  }

  const response = await fetch(`${API_BASE}/api/v1/public/shops/${encodeURIComponent(slug)}`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    throw await parseError(response);
  }
  return (await response.json()) as PublicShop;
}

export function uploadDocumentWithProgress(
  slug: string,
  file: File,
  onProgress: (percent: number) => void,
): Promise<UploadedDocument> {
  if (IS_STATIC_PREVIEW) {
    return previewUploadDocument(file, onProgress);
  }

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}/api/v1/public/shops/${encodeURIComponent(slug)}/uploads`);
    xhr.responseType = 'json';

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(xhr.response as UploadedDocument);
      } else {
        const body = xhr.response as Partial<ApiErrorPayload> | null;
        reject(
          new ApiRequestError(
            xhr.status,
            body?.code ?? 'upload_failed',
            body?.message ?? `Upload failed (${xhr.status}).`,
          ),
        );
      }
    };

    xhr.onerror = () => {
      reject(new ApiRequestError(0, 'network_error', 'Could not reach the shop print server. Check your Wi-Fi connection.'));
    };

    xhr.onabort = () => {
      reject(new ApiRequestError(0, 'upload_aborted', 'Upload was cancelled.'));
    };

    const formData = new FormData();
    formData.append('file', file, file.name);
    xhr.send(formData);
  });
}

export async function createQuotedJob(
  slug: string,
  counterId: string | null,
  idempotencyKey: string,
  doc: UploadedDocument,
  config: PrintConfig,
): Promise<JobReceipt> {
  if (IS_STATIC_PREVIEW) {
    return previewCreateQuotedJob(slug, counterId, doc, config);
  }

  const response = await fetch(`${API_BASE}/api/v1/public/shops/${encodeURIComponent(slug)}/jobs`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      counterId,
      idempotencyKey,
      items: [
        {
          documentId: doc.documentId,
          uploadToken: doc.uploadToken,
          serviceCode: config.serviceCode,
          paperSize: config.paperSize,
          colorMode: config.colorMode,
          orientation: config.orientation,
          duplexMode: config.duplexMode,
          scalingMode: config.scalingMode,
          copies: config.copies,
          pageRange: config.pageRange.trim() || 'all',
        },
      ],
    }),
  });

  if (!response.ok) {
    throw await parseError(response);
  }
  return (await response.json()) as JobReceipt;
}

export async function acceptJobQuote(
  jobId: string,
  statusToken: string,
  expectedQuoteVersion: number,
  expectedTotalPaise: number,
): Promise<{ jobId: string; jobNumber: string; status: string }> {
  if (IS_STATIC_PREVIEW) {
    return previewAcceptJobQuote(jobId);
  }

  const response = await fetch(`${API_BASE}/api/v1/public/jobs/${encodeURIComponent(jobId)}/accept`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Job-Token': statusToken,
    },
    body: JSON.stringify({
      expectedQuoteVersion,
      expectedTotalPaise,
    }),
  });

  if (!response.ok) {
    throw await parseError(response);
  }
  return (await response.json()) as { jobId: string; jobNumber: string; status: string };
}

export async function fetchJobStatus(jobId: string, statusToken: string): Promise<JobStatus> {
  if (IS_STATIC_PREVIEW) {
    return previewFetchJobStatus(jobId);
  }

  const response = await fetch(`${API_BASE}/api/v1/public/jobs/${encodeURIComponent(jobId)}`, {
    headers: {
      Accept: 'application/json',
      'X-Job-Token': statusToken,
    },
  });

  if (!response.ok) {
    throw await parseError(response);
  }
  return (await response.json()) as JobStatus;
}

export async function fetchPhotoPresets(): Promise<PassportPhotoPreset[]> {
  if (IS_STATIC_PREVIEW) {
    return BUILT_IN_PHOTO_PRESETS;
  }

  try {
    const response = await fetch(`${API_BASE}/api/v1/public/photo-presets`, {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      return BUILT_IN_PHOTO_PRESETS;
    }
    const data = (await response.json()) as PassportPhotoPreset[];
    return Array.isArray(data) && data.length > 0 ? data : BUILT_IN_PHOTO_PRESETS;
  } catch {
    return BUILT_IN_PHOTO_PRESETS;
  }
}
