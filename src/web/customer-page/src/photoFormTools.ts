/**
 * Pure client-side utilities for Indian form-filling & Xerox shop workflows:
 *  1. Name & Date of Click (DOP) photo stamping (extend or bottom overlay strip)
 *  2. Exact target-KB image compressor (JPG / WebP / PNG) + safe PDF JPEG-stream optimizer
 *  3. Signature auto-cropper, paper shadow cleaner & ink colour enhancer
 *  4. Zero-dependency PKZIP (STORE) bundler for batch .ZIP downloads
 *
 * Zero cloud uploads, zero external dependencies, zero AGPL libraries.
 */

export type DateStampFormat = 'dd-mm-yyyy' | 'dd/mm/yyyy' | 'dd-mmm-yyyy' | 'yyyy-mm-dd';
export type OutputImageMime = 'image/jpeg' | 'image/webp' | 'image/png';
export type SignatureInkMode = 'original' | 'black' | 'blue';

export interface NameDateStampOptions {
  name: string;
  dateIso: string; // YYYY-MM-DD
  dateLabel?: string; // e.g. 'DOP:', 'Date:', or ''
  dateFormat?: DateStampFormat;
  uppercaseName?: boolean;
  stripMode?: 'extend' | 'overlay';
  stripHeightRatio?: number; // 0.14 - 0.26
  dividerLine?: boolean;
  textColor?: string;
  stripColor?: string;
}

export interface CompressTargetOptions {
  targetKb: number;
  mimeType: OutputImageMime;
  maxWidth?: number;
  maxHeight?: number;
  exactWidth?: number;
  exactHeight?: number;
  fillHex?: string;
}

export interface CompressCanvasResult {
  blob: Blob;
  width: number;
  height: number;
  quality: number;
  mimeType: OutputImageMime;
  bytes: number;
  hitTarget: boolean;
}

export interface SignatureBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  found: boolean;
}

export interface SignatureCleanOptions {
  sensitivity: number; // 15 - 95 (higher keeps fainter pen strokes)
  inkMode: SignatureInkMode;
  transparentBackground?: boolean;
  cleanPaper?: boolean;
}

const MONTHS_SHORT = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

export function extensionForMime(mime: OutputImageMime): string {
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/png') return 'png';
  return 'jpg';
}

export function formatDateForStamp(isoDate: string, format: DateStampFormat = 'dd-mm-yyyy'): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!m) return isoDate.trim();
  const [, yyyy, mm, dd] = m;
  if (format === 'yyyy-mm-dd') return `${yyyy}-${mm}-${dd}`;
  if (format === 'dd/mm/yyyy') return `${dd}/${mm}/${yyyy}`;
  if (format === 'dd-mmm-yyyy') {
    const idx = Math.max(0, Math.min(11, Number(mm) - 1));
    return `${dd} ${MONTHS_SHORT[idx]} ${yyyy}`;
  }
  return `${dd}-${mm}-${yyyy}`;
}

export function formatStampLines(
  name: string,
  dateIso: string,
  dateLabel = 'DOP:',
  dateFormat: DateStampFormat = 'dd-mm-yyyy',
  uppercaseName = true,
): string[] {
  const lines: string[] = [];
  const trimmedName = name.trim();
  if (trimmedName) {
    lines.push(uppercaseName ? trimmedName.toUpperCase() : trimmedName);
  }
  const formattedDate = formatDateForStamp(dateIso, dateFormat);
  if (formattedDate) {
    const prefix = dateLabel.trim();
    lines.push(prefix ? `${prefix} ${formattedDate}` : formattedDate);
  }
  return lines;
}

/**
 * Stamps a crisp exam/form-ready Name & Date of Click banner onto a copy of sourceCanvas.
 */
export function drawNameDateStampCanvas(
  sourceCanvas: HTMLCanvasElement,
  options: NameDateStampOptions,
): HTMLCanvasElement {
  const lines = formatStampLines(
    options.name,
    options.dateIso,
    options.dateLabel ?? 'DOP:',
    options.dateFormat ?? 'dd-mm-yyyy',
    options.uppercaseName ?? true,
  );
  if (lines.length === 0) {
    return sourceCanvas;
  }

  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  const stripMode = options.stripMode ?? 'extend';
  const ratio = Math.max(0.12, Math.min(0.3, options.stripHeightRatio ?? (lines.length > 1 ? 0.19 : 0.12)));
  const stripH = Math.max(28, Math.round(h * ratio));

  const out = document.createElement('canvas');
  out.width = w;
  out.height = stripMode === 'extend' ? h + stripH : h;
  const ctx = out.getContext('2d');
  if (!ctx) return sourceCanvas;

  ctx.fillStyle = options.stripColor ?? '#FFFFFF';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(sourceCanvas, 0, 0, w, h);

  const stripY = stripMode === 'extend' ? h : h - stripH;
  ctx.fillStyle = options.stripColor ?? '#FFFFFF';
  ctx.fillRect(0, stripY, w, stripH);

  if (options.dividerLine ?? true) {
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = Math.max(1, Math.round(w / 240));
    ctx.beginPath();
    ctx.moveTo(0, stripY + ctx.lineWidth / 2);
    ctx.lineTo(w, stripY + ctx.lineWidth / 2);
    ctx.stroke();
  }

  const maxTextW = w * 0.92;
  const lineSlotH = stripH / lines.length;
  ctx.fillStyle = options.textColor ?? '#111827';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  lines.forEach((line, idx) => {
    const weight = idx === 0 && lines.length > 1 ? '700' : '600';
    let fontSize = Math.max(10, Math.round(lineSlotH * (lines.length > 1 ? 0.62 : 0.56)));
    ctx.font = `${weight} ${fontSize}px system-ui, -apple-system, sans-serif`;
    let measured = ctx.measureText(line).width;
    if (measured > maxTextW && measured > 0) {
      fontSize = Math.max(8, Math.floor((fontSize * maxTextW) / measured));
      ctx.font = `${weight} ${fontSize}px system-ui, -apple-system, sans-serif`;
    }
    const centerY = stripY + lineSlotH * (idx + 0.5);
    ctx.fillText(line, w / 2, centerY, maxTextW);
  });

  return out;
}

/**
 * Resizes a canvas to exact dimensions (cover or contain with fillHex) or max bounding box.
 */
export function resizeCanvasToSpec(
  sourceCanvas: HTMLCanvasElement,
  spec: {
    exactWidth?: number;
    exactHeight?: number;
    maxWidth?: number;
    maxHeight?: number;
    fillHex?: string;
    fitMode?: 'cover' | 'contain';
  },
): HTMLCanvasElement {
  const sw = sourceCanvas.width;
  const sh = sourceCanvas.height;
  if (sw === 0 || sh === 0) return sourceCanvas;

  if (spec.exactWidth && spec.exactHeight) {
    const out = document.createElement('canvas');
    out.width = Math.max(16, Math.round(spec.exactWidth));
    out.height = Math.max(16, Math.round(spec.exactHeight));
    const ctx = out.getContext('2d');
    if (!ctx) return sourceCanvas;
    if (spec.fillHex && spec.fillHex !== 'transparent') {
      ctx.fillStyle = spec.fillHex;
      ctx.fillRect(0, 0, out.width, out.height);
    }
    const mode = spec.fitMode ?? 'cover';
    const scale =
      mode === 'contain'
        ? Math.min(out.width / sw, out.height / sh)
        : Math.max(out.width / sw, out.height / sh);
    const dw = sw * scale;
    const dh = sh * scale;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sourceCanvas, (out.width - dw) / 2, (out.height - dh) / 2, dw, dh);
    return out;
  }

  let scale = 1;
  if (spec.maxWidth && sw * scale > spec.maxWidth) {
    scale = Math.min(scale, spec.maxWidth / sw);
  }
  if (spec.maxHeight && sh * scale > spec.maxHeight) {
    scale = Math.min(scale, spec.maxHeight / sh);
  }
  if (scale >= 0.999) return sourceCanvas;

  const out = document.createElement('canvas');
  out.width = Math.max(16, Math.round(sw * scale));
  out.height = Math.max(16, Math.round(sh * scale));
  const ctx = out.getContext('2d');
  if (!ctx) return sourceCanvas;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(sourceCanvas, 0, 0, out.width, out.height);
  return out;
}

function canvasToBlobAsync(canvas: HTMLCanvasElement, mime: OutputImageMime, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error(`Could not encode ${mime} file in browser.`));
          return;
        }
        resolve(blob);
      },
      mime,
      mime === 'image/png' ? undefined : quality,
    );
  });
}

function paintCanvasCopy(src: HTMLCanvasElement, w: number, h: number, fillHex?: string): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(16, Math.round(w));
  c.height = Math.max(16, Math.round(h));
  const ctx = c.getContext('2d');
  if (!ctx) return src;
  if (fillHex && fillHex !== 'transparent') {
    ctx.fillStyle = fillHex;
    ctx.fillRect(0, 0, c.width, c.height);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

/**
 * Compresses a canvas cleanly to meet targetKb using quality binary search (JPG/WebP)
 * and progressive dimension scaling when required (also handles lossless PNG).
 */
export async function compressCanvasToTargetKb(
  sourceCanvas: HTMLCanvasElement,
  options: CompressTargetOptions,
): Promise<CompressCanvasResult> {
  const targetBytes = Math.max(1024, Math.round(options.targetKb * 1024));
  const fillHex = options.mimeType === 'image/jpeg' ? (options.fillHex ?? '#FFFFFF') : options.fillHex;

  let working = resizeCanvasToSpec(sourceCanvas, {
    exactWidth: options.exactWidth,
    exactHeight: options.exactHeight,
    maxWidth: options.maxWidth,
    maxHeight: options.maxHeight,
    fillHex,
    fitMode: options.exactWidth && options.exactHeight ? 'cover' : 'contain',
  });

  if (fillHex && fillHex !== 'transparent' && working === sourceCanvas) {
    working = paintCanvasCopy(sourceCanvas, sourceCanvas.width, sourceCanvas.height, fillHex);
  }

  // PNG is lossless — if over target KB and no exact size is locked, step down dimensions.
  if (options.mimeType === 'image/png') {
    let blob = await canvasToBlobAsync(working, 'image/png', 1);
    let step = 0;
    const allowDownscale = !(options.exactWidth && options.exactHeight);
    while (blob.size > targetBytes && allowDownscale && step < 10 && Math.max(working.width, working.height) > 80) {
      const ratio = Math.max(0.55, Math.min(0.88, Math.sqrt(targetBytes / blob.size) * 0.96));
      working = paintCanvasCopy(working, working.width * ratio, working.height * ratio);
      blob = await canvasToBlobAsync(working, 'image/png', 1);
      step += 1;
    }
    return {
      blob,
      width: working.width,
      height: working.height,
      quality: 1,
      mimeType: 'image/png',
      bytes: blob.size,
      hitTarget: blob.size <= targetBytes,
    };
  }

  // Lossy JPG / WebP: binary search highest quality that stays <= targetBytes.
  const searchQuality = async (canvas: HTMLCanvasElement): Promise<{ blob: Blob; quality: number }> => {
    const highBlob = await canvasToBlobAsync(canvas, options.mimeType, 0.94);
    if (highBlob.size <= targetBytes) {
      return { blob: highBlob, quality: 0.94 };
    }
    let lo = 0.08;
    let hi = 0.92;
    let bestBlob = await canvasToBlobAsync(canvas, options.mimeType, lo);
    let bestQ = lo;

    for (let i = 0; i < 8; i += 1) {
      const mid = (lo + hi) / 2;
      const midBlob = await canvasToBlobAsync(canvas, options.mimeType, mid);
      if (midBlob.size <= targetBytes) {
        bestBlob = midBlob;
        bestQ = mid;
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return { blob: bestBlob, quality: bestQ };
  };

  let res = await searchQuality(working);
  const allowDownscale = !(options.exactWidth && options.exactHeight);
  let scaleTries = 0;

  while (res.blob.size > targetBytes && allowDownscale && scaleTries < 8 && Math.max(working.width, working.height) > 96) {
    const factor = Math.max(0.55, Math.min(0.86, Math.sqrt(targetBytes / res.blob.size) * 0.92));
    working = paintCanvasCopy(working, working.width * factor, working.height * factor, fillHex);
    res = await searchQuality(working);
    scaleTries += 1;
  }

  return {
    blob: res.blob,
    width: working.width,
    height: working.height,
    quality: res.quality,
    mimeType: options.mimeType,
    bytes: res.blob.size,
    hitTarget: res.blob.size <= targetBytes,
  };
}

/**
 * Computes tight ink bounding box around a handwritten signature on white/cream/lined paper.
 */
export function detectSignatureBoundsImageData(
  source: ImageData,
  sensitivity = 58,
): SignatureBounds {
  const { width: w, height: h, data } = source;
  const total = w * h;
  if (w < 8 || h < 8) {
    return { left: 0, top: 0, right: w, bottom: h, found: false };
  }

  // Estimate paper background brightness using 80th percentile luma.
  const hist = new Uint32Array(256);
  for (let i = 0; i < total; i += 1) {
    const j = i * 4;
    const l = (data[j] * 0.299 + data[j + 1] * 0.587 + data[j + 2] * 0.114) | 0;
    hist[l] += 1;
  }
  let acc = 0;
  let paperLuma = 235;
  for (let v = 0; v < 256; v += 1) {
    acc += hist[v];
    if (acc >= total * 0.8) {
      paperLuma = v;
      break;
    }
  }

  // Higher sensitivity catches lighter ink strokes (smaller drop below paper luminance).
  const dropRequired = Math.max(16, Math.round(92 - (Math.max(15, Math.min(95, sensitivity)) - 15) * 0.82));
  const ink = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) {
    const j = i * 4;
    const l = data[j] * 0.299 + data[j + 1] * 0.587 + data[j + 2] * 0.114;
    if (paperLuma - l >= dropRequired) {
      ink[i] = 1;
    }
  }

  // Ignore 1-pixel specks and thin border shadows (margin 2px).
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  const padEdge = Math.min(4, Math.floor(Math.min(w, h) * 0.015));

  for (let y = padEdge; y < h - padEdge; y += 1) {
    for (let x = padEdge; x < w - padEdge; x += 1) {
      const idx = y * w + x;
      if (!ink[idx]) continue;
      const neighbors =
        ink[idx - 1] +
        ink[idx + 1] +
        ink[idx - w] +
        ink[idx + w] +
        ink[idx - w - 1] +
        ink[idx - w + 1] +
        ink[idx + w - 1] +
        ink[idx + w + 1];
      if (neighbors >= 1) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX <= minX + 4 || maxY <= minY + 4) {
    return { left: 0, top: 0, right: w, bottom: h, found: false };
  }

  return { left: minX, top: minY, right: maxX + 1, bottom: maxY + 1, found: true };
}

/**
 * Removes uneven shadows & paper tint from a signature photo and optionally converts ink to
 * Deep Black or Royal Blue with pure white or transparent background.
 */
export function cleanSignatureImageData(
  source: ImageData,
  options: SignatureCleanOptions,
): ImageData {
  const { width: w, height: h, data } = source;
  const total = w * h;
  if (total === 0) return source;

  const cleanPaper = options.cleanPaper ?? true;
  const transparent = options.transparentBackground ?? false;
  const sens = Math.max(15, Math.min(95, options.sensitivity));

  const luma = new Float32Array(total);
  for (let i = 0; i < total; i += 1) {
    const j = i * 4;
    luma[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
  }

  // Local illumination mean via summed-area table to flatten camera shadows cleanly.
  const stride = w + 1;
  const integral = new Float64Array(stride * (h + 1));
  for (let y = 1; y <= h; y += 1) {
    let rowSum = 0;
    const rowOff = y * stride;
    const prevOff = (y - 1) * stride;
    const lOff = (y - 1) * w;
    for (let x = 1; x <= w; x += 1) {
      rowSum += luma[lOff + x - 1];
      integral[rowOff + x] = integral[prevOff + x] + rowSum;
    }
  }

  const radius = Math.max(12, Math.min(44, Math.floor(Math.min(w, h) / 6)));
  // Higher sensitivity keeps fainter strokes darker.
  const bgRatio = 0.89 + ((95 - sens) / 80) * 0.06; // 0.89 (sensitive) to 0.95 (aggressive clean)
  const blackRatio = 0.45 + ((sens - 15) / 80) * 0.2; // 0.45 to 0.65

  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < h; y += 1) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h, y + radius + 1);
    for (let x = 0; x < w; x += 1) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w, x + radius + 1);
      const mean =
        (integral[y1 * stride + x1] -
          integral[y0 * stride + x1] -
          integral[y1 * stride + x0] +
          integral[y0 * stride + x0]) /
        ((x1 - x0) * (y1 - y0));

      const pos = y * w + x;
      const idx = pos * 4;
      const norm = Math.max(52, mean);
      const ratio = luma[pos] / norm;

      if (!cleanPaper) {
        if (options.inkMode === 'black') {
          const g = Math.round(luma[pos]);
          out[idx] = g;
          out[idx + 1] = g;
          out[idx + 2] = g;
        } else if (options.inkMode === 'blue') {
          const t = luma[pos] / 255;
          out[idx] = Math.round(14 + t * (255 - 14));
          out[idx + 1] = Math.round(52 + t * (255 - 52));
          out[idx + 2] = Math.round(158 + t * (255 - 158));
        } else {
          out[idx] = data[idx];
          out[idx + 1] = data[idx + 1];
          out[idx + 2] = data[idx + 2];
        }
        out[idx + 3] = 255;
        continue;
      }

      if (ratio >= bgRatio) {
        out[idx] = 255;
        out[idx + 1] = 255;
        out[idx + 2] = 255;
        out[idx + 3] = transparent ? 0 : 255;
        continue;
      }

      const t = Math.max(0, Math.min(1, (ratio - blackRatio) / Math.max(0.05, bgRatio - blackRatio)));
      const stroke = 1 - Math.pow(t, 1.15); // 1 = darkest ink, 0 = paper

      if (options.inkMode === 'black') {
        const inkV = Math.round(255 * (1 - stroke * 0.96));
        out[idx] = inkV;
        out[idx + 1] = inkV;
        out[idx + 2] = inkV;
      } else if (options.inkMode === 'blue') {
        out[idx] = Math.round(255 * (1 - stroke) + 12 * stroke);
        out[idx + 1] = Math.round(255 * (1 - stroke) + 56 * stroke);
        out[idx + 2] = Math.round(255 * (1 - stroke) + 168 * stroke);
      } else {
        const gain = Math.min(2.1, 248 / norm);
        out[idx] = Math.max(0, Math.min(255, Math.round(data[idx] * gain * (1 - stroke * 0.35))));
        out[idx + 1] = Math.max(0, Math.min(255, Math.round(data[idx + 1] * gain * (1 - stroke * 0.35))));
        out[idx + 2] = Math.max(0, Math.min(255, Math.round(data[idx + 2] * gain * (1 - stroke * 0.35))));
      }
      out[idx + 3] = transparent ? Math.round(Math.max(40, stroke * 255)) : 255;
    }
  }

  return typeof ImageData !== 'undefined'
    ? new ImageData(out, w, h)
    : ({ data: out, width: w, height: h, colorSpace: 'srgb' } as ImageData);
}

/**
 * Pure-TS PDF embedded-JPEG stream optimizer.
 * Safely re-encodes `/DCTDecode` JPEG streams inside classic-xref PDFs and rebuilds the xref table
 * cleanly. Leaves text-only or xref-stream PDFs untouched rather than risking corruption.
 */
export async function compressPdfEmbeddedJpegs(
  pdfBytes: Uint8Array,
  reencodeJpeg: (jpegBytes: Uint8Array) => Promise<Uint8Array>,
): Promise<{ bytes: Uint8Array; optimized: boolean; replacedImages: number; note: string }> {
  const decoder = new TextDecoder('latin1');
  const encoder = new TextEncoder();
  const text = decoder.decode(pdfBytes);

  if (!text.startsWith('%PDF-')) {
    return { bytes: pdfBytes, optimized: false, replacedImages: 0, note: 'Not a standard PDF file.' };
  }
  const hasClassicXref = /\nxref\r?\n/.test(text);
  const startXrefIdx = text.lastIndexOf('startxref');
  const trailerIdx = text.lastIndexOf('trailer');
  if (!hasClassicXref || startXrefIdx < 0 || trailerIdx < 0) {
    return {
      bytes: pdfBytes,
      optimized: false,
      replacedImages: 0,
      note: 'Compressed xref / vector PDF detected — original kept safely.',
    };
  }

  const objRegex = /(\d+)\s+(\d+)\s+obj\b/g;
  const spans: Array<{
    objNum: number;
    genNum: number;
    start: number;
    end: number;
    dictText: string;
    jpegStart?: number;
    jpegEnd?: number;
    lenValStart?: number;
    lenValEnd?: number;
  }> = [];

  let match: RegExpExecArray | null;
  while ((match = objRegex.exec(text)) !== null) {
    const start = match.index;
    const objNum = Number(match[1]);
    const genNum = Number(match[2]);
    const endIdx = text.indexOf('endobj', start);
    if (endIdx < 0) continue;
    const end = endIdx + 6;
    const body = text.slice(start, end);
    const streamKw = body.indexOf('stream');
    let span: (typeof spans)[number] = { objNum, genNum, start, end, dictText: body };

    if (streamKw > 0) {
      const dictText = body.slice(0, streamKw);
      if (/\/DCTDecode\b/.test(dictText)) {
        const lenMatch = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dictText);
        if (lenMatch) {
          let dataStart = start + streamKw + 6;
          if (pdfBytes[dataStart] === 0x0d && pdfBytes[dataStart + 1] === 0x0a) dataStart += 2;
          else if (pdfBytes[dataStart] === 0x0a || pdfBytes[dataStart] === 0x0d) dataStart += 1;
          const declaredLen = Number(lenMatch[1]);
          const dataEnd = dataStart + declaredLen;
          if (
            dataEnd <= start + endIdx - start &&
            pdfBytes[dataStart] === 0xff &&
            pdfBytes[dataStart + 1] === 0xd8
          ) {
            const lenValStart = start + lenMatch.index + lenMatch[0].indexOf(lenMatch[1]);
            const lenValEnd = lenValStart + lenMatch[1].length;
            span = {
              objNum,
              genNum,
              start,
              end,
              dictText,
              jpegStart: dataStart,
              jpegEnd: dataEnd,
              lenValStart,
              lenValEnd,
            };
          }
        }
      }
    }
    spans.push(span);
  }

  const imageSpans = spans.filter((s) => s.jpegStart !== undefined && s.jpegEnd !== undefined);
  if (imageSpans.length === 0) {
    return {
      bytes: pdfBytes,
      optimized: false,
      replacedImages: 0,
      note: 'PDF contains no compressible JPEG scans (likely text/vector PDF).',
    };
  }

  const headerEnd = spans[0].start;
  const parts: Uint8Array[] = [pdfBytes.slice(0, headerEnd)];
  let cursor = headerEnd;
  let replacedImages = 0;
  const offsets = new Map<number, { offset: number; gen: number }>();

  for (const s of spans) {
    offsets.set(s.objNum, { offset: cursor, gen: s.genNum });
    if (s.jpegStart !== undefined && s.jpegEnd !== undefined && s.lenValStart !== undefined && s.lenValEnd !== undefined) {
      const origJpeg = pdfBytes.slice(s.jpegStart, s.jpegEnd);
      const nextJpeg = await reencodeJpeg(origJpeg);
      if (nextJpeg.length > 0 && nextJpeg.length < origJpeg.length) {
        const prefix = pdfBytes.slice(s.start, s.lenValStart);
        const lenBytes = encoder.encode(String(nextJpeg.length));
        const mid = pdfBytes.slice(s.lenValEnd, s.jpegStart);
        const suffix = pdfBytes.slice(s.jpegEnd, s.end);
        const nl = encoder.encode('\n');
        parts.push(prefix, lenBytes, mid, nextJpeg, suffix, nl);
        cursor += prefix.length + lenBytes.length + mid.length + nextJpeg.length + suffix.length + nl.length;
        replacedImages += 1;
        continue;
      }
    }
    const rawObj = pdfBytes.slice(s.start, s.end);
    const nl = encoder.encode('\n');
    parts.push(rawObj, nl);
    cursor += rawObj.length + nl.length;
  }

  if (replacedImages === 0) {
    return {
      bytes: pdfBytes,
      optimized: false,
      replacedImages: 0,
      note: 'Embedded images are already smaller than target quality.',
    };
  }

  const maxObj = Math.max(...Array.from(offsets.keys()));
  const xrefOffset = cursor;
  let xrefStr = `xref\n0 ${maxObj + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= maxObj; id += 1) {
    const entry = offsets.get(id);
    if (!entry) {
      xrefStr += '0000000000 65535 f \n';
    } else {
      xrefStr += `${String(entry.offset).padStart(10, '0')} ${String(entry.gen).padStart(5, '0')} n \n`;
    }
  }

  const trailerRaw = text.slice(trailerIdx, startXrefIdx).trim();
  const tailStr = `${xrefStr}${trailerRaw}\nstartxref\n${xrefOffset}\n%%EOF\n`;
  parts.push(encoder.encode(tailStr));

  const totalLen = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }

  if (out.length >= pdfBytes.length) {
    return {
      bytes: pdfBytes,
      optimized: false,
      replacedImages: 0,
      note: 'Already optimized — original file is smaller.',
    };
  }

  return {
    bytes: out,
    optimized: true,
    replacedImages,
    note: `Re-compressed ${replacedImages} scanned image${replacedImages > 1 ? 's' : ''} inside PDF.`,
  };
}

// CRC-32 lookup table for zero-dependency PKZIP STORE bundling.
const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Bundles multiple files into a real PKZIP archive using STORE mode (zero external deps).
 */
export function buildStoredZip(entries: Array<{ name: string; data: Uint8Array }>): Blob {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  const seenNames = new Map<string, number>();

  for (const entry of entries) {
    const base = entry.name.replace(/[/\\:*?"<>|]/g, '_').trim() || 'file';
    const prevCount = seenNames.get(base) ?? 0;
    seenNames.set(base, prevCount + 1);
    const safeName = prevCount === 0 ? base : base.replace(/(\.[^.]+)?$/, `-${prevCount + 1}$1`);

    const nameBytes = encoder.encode(safeName);
    const data = entry.data;
    const sum = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true); // Version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // Compression = STORE
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, sum, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    localParts.push(local, data);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central directory signature
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, sum, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.length + data.length;
  }

  const centralSize = centralParts.reduce((acc, p) => acc + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const chunks = [...localParts, ...centralParts, eocd];
  const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
  const combined = new Uint8Array(totalLen);
  let p = 0;
  for (const c of chunks) {
    combined.set(c, p);
    p += c.length;
  }
  return new Blob([combined], { type: 'application/zip' });
}
