export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AadhaarDetectionResult {
  front: CropRect;
  back: CropRect;
  method: 'borders_and_cutline' | 'red_band_fallback';
  cutLineY: number;
  outerBottomY: number;
  confidence: number;
}

export interface PdfRenderOutcome {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  pageCount: number;
}

// ISO/IEC 7810 ID-1 card aspect ratio (85.6 mm x 53.98 mm)
const ID1_ASPECT = 85.6 / 53.98;

// Measured UIDAI e-Aadhaar A4 letter fallback ratios (used only when borders/cut-line are faint).
export const DEFAULT_AADHAAR_RATIOS = {
  outerLeft: 0.0784,
  innerLeft: 0.4926,
  innerRight: 0.5069,
  outerRight: 0.9216,
  cutLineY: 0.7222,
  outerBottomY: 0.9265,
} as const;

interface LineCluster {
  center: number;
  strength: number;
}

function clusterPositions(items: Array<{ pos: number; count: number }>, maxGap: number): LineCluster[] {
  const groups: Array<Array<{ pos: number; count: number }>> = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (!last || item.pos > last[last.length - 1].pos + maxGap) {
      groups.push([item]);
    } else {
      last.push(item);
    }
  }
  return groups.map((g) => ({
    center: Math.round(g.reduce((acc, it) => acc + it.pos, 0) / g.length),
    strength: Math.max(...g.map((it) => it.count)),
  }));
}

function isDarkPixel(data: Uint8ClampedArray, idx: number, threshold = 165): boolean {
  return data[idx] < threshold && data[idx + 1] < threshold && data[idx + 2] < threshold;
}

function isRedPixel(data: Uint8ClampedArray, idx: number): boolean {
  return data[idx] > 165 && data[idx + 1] < 85 && data[idx + 2] < 85;
}

/**
 * Automatically detects the Front and Back cut-out Aadhaar cards along the bottom of a
 * standard UIDAI e-Aadhaar letter (rasterized PDF page, vector PDF render, or screenshot).
 * Pure function operating on RGBA bytes so it runs identically in browsers and Vitest.
 */
export function detectAadhaarCardsFromRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): AadhaarDetectionResult | null {
  if (width < 200 || height < 260 || data.length < width * height * 4) {
    return null;
  }

  const maxGap = Math.max(4, Math.round(Math.min(width, height) * 0.005));

  // 1. Find full-height solid vertical borders (outer left, center divider(s), outer right).
  const vHits: Array<{ pos: number; count: number }> = [];
  const sampleStepY = height > 2000 ? 2 : 1;
  const vThreshold = (height / sampleStepY) * 0.45;
  for (let x = 0; x < width; x++) {
    let dark = 0;
    for (let y = 0; y < height; y += sampleStepY) {
      if (isDarkPixel(data, (y * width + x) * 4)) dark++;
    }
    if (dark >= vThreshold) vHits.push({ pos: x, count: dark * sampleStepY });
  }
  const vClusters = clusterPositions(vHits, maxGap);

  const outerLeftCluster = vClusters.find((c) => c.center >= width * 0.02 && c.center <= width * 0.22);
  const outerRightCluster = [...vClusters]
    .reverse()
    .find((c) => c.center >= width * 0.78 && c.center <= width * 0.98);

  const outerLeft = outerLeftCluster?.center ?? Math.round(width * DEFAULT_AADHAAR_RATIOS.outerLeft);
  const outerRight = outerRightCluster?.center ?? Math.round(width * DEFAULT_AADHAAR_RATIOS.outerRight);
  const totalSpan = outerRight - outerLeft;
  if (totalSpan < width * 0.55) {
    return null;
  }

  const frameMid = (outerLeft + outerRight) / 2;
  const centerHalfBand = totalSpan * 0.035;
  const centerClusters = vClusters.filter(
    (c) => c.center >= frameMid - centerHalfBand && c.center <= frameMid + centerHalfBand,
  );

  // Pick the strongest vertical divider on each side of frameMid (ignores inner bullet/table edges).
  const leftDividers = centerClusters.filter((c) => c.center < frameMid);
  const rightDividers = centerClusters.filter((c) => c.center >= frameMid);
  const strongestLeft = leftDividers.sort((a, b) => b.strength - a.strength)[0] ?? null;
  const strongestRight = rightDividers.sort((a, b) => b.strength - a.strength)[0] ?? null;

  let frontRight: number;
  let backLeft: number;
  const defaultInset = Math.max(2, Math.round(width * 0.0025));

  if (strongestLeft && strongestRight) {
    frontRight = strongestLeft.center;
    backLeft = strongestRight.center;
  } else if (centerClusters.length >= 2) {
    frontRight = centerClusters[0].center;
    backLeft = centerClusters[centerClusters.length - 1].center;
  } else if (centerClusters.length === 1) {
    const mid = centerClusters[0].center;
    frontRight = mid - defaultInset;
    backLeft = mid + defaultInset;
  } else {
    const mid = Math.round(frameMid);
    frontRight = mid - defaultInset;
    backLeft = mid + defaultInset;
  }

  const approxCardWidth = Math.max(frontRight - outerLeft, outerRight - backLeft);
  const idealCardHeight = approxCardWidth / ID1_ASPECT;

  // 2. Find lowest solid horizontal card border (outerBottom).
  const hHits: Array<{ pos: number; count: number }> = [];
  const sampleStepX = width > 2000 ? 2 : 1;
  const spanSamples = (outerRight - outerLeft) / sampleStepX;
  for (let y = Math.floor(height * 0.80); y < height; y++) {
    let dark = 0;
    for (let x = outerLeft; x <= outerRight; x += sampleStepX) {
      if (isDarkPixel(data, (y * width + x) * 4)) dark++;
    }
    if (dark >= spanSamples * 0.72) hHits.push({ pos: y, count: dark });
  }
  const bottomClusters = clusterPositions(hHits, maxGap);
  const bottomCluster = bottomClusters.length > 0 ? bottomClusters[bottomClusters.length - 1] : null;

  // 3. Find horizontal Aadhaar red bottom band (great secondary anchor).
  const redHits: Array<{ pos: number; count: number }> = [];
  for (let y = Math.floor(height * 0.82); y < Math.floor(height * 0.98); y++) {
    let red = 0;
    for (let x = outerLeft; x <= outerRight; x += sampleStepX) {
      if (isRedPixel(data, (y * width + x) * 4)) red++;
    }
    if (red >= spanSamples * 0.45) redHits.push({ pos: y, count: red });
  }
  const redClusters = clusterPositions(redHits, maxGap);
  const redBandY = redClusters.length > 0 ? redClusters[redClusters.length - 1].center : null;

  let outerBottomY: number;
  let method: 'borders_and_cutline' | 'red_band_fallback' = 'borders_and_cutline';
  if (bottomCluster) {
    outerBottomY = bottomCluster.center;
  } else if (redBandY !== null) {
    outerBottomY = Math.min(height - 1, Math.round(redBandY + height * 0.0175));
    method = 'red_band_fallback';
  } else {
    // Neither solid bottom line nor UIDAI red strip found — not a recognizable e-Aadhaar letter.
    return null;
  }

  // 4. Locate the horizontal dashed scissors cut line above outerBottomY.
  // Score dash transitions + fill ratio + proximity to ISO ID-1 aspect ratio so text rows never win.
  const scanStartX = Math.max(0, Math.round(outerLeft + totalSpan * 0.04));
  const scanEndX = Math.min(width - 1, Math.round(outerRight - totalSpan * 0.04));
  const scanWidth = Math.max(1, scanEndX - scanStartX);
  const yMin = Math.max(0, Math.floor(outerBottomY - idealCardHeight * 1.32));
  const yMax = Math.min(height - 1, Math.ceil(outerBottomY - idealCardHeight * 0.72));

  let bestCutY: number | null = null;
  let bestScore = -1;

  for (let y = yMin; y <= yMax; y++) {
    let prevDark = false;
    let segments = 0;
    let darkCount = 0;
    for (let x = scanStartX; x <= scanEndX; x++) {
      const dark = isDarkPixel(data, (y * width + x) * 4, 170);
      if (dark) {
        darkCount++;
        if (!prevDark) segments++;
      }
      prevDark = dark;
    }
    const fill = darkCount / scanWidth;
    if (segments < 18 || fill < 0.18 || fill > 0.88) continue;

    const candidateH = outerBottomY - y;
    const aspect = approxCardWidth / Math.max(1, candidateH);
    const aspectDiff = Math.abs(aspect - ID1_ASPECT);
    // Reject absurd ratios and reward fill near 0.45-0.65 (classic dashed line) + ISO ID-1 ratio.
    if (aspectDiff > 0.35) continue;

    const aspectBonus = 1 - aspectDiff / 0.35;
    const fillBonus = 1 - Math.min(1, Math.abs(fill - 0.52) / 0.4);
    const score = segments * 0.4 + aspectBonus * 60 + fillBonus * 35;

    if (score > bestScore) {
      bestScore = score;
      bestCutY = y;
    }
  }

  let cutLineY: number;
  let confidence: number;
  if (bestCutY !== null) {
    cutLineY = bestCutY;
    confidence = Math.min(0.99, 0.72 + (outerLeftCluster && outerRightCluster ? 0.14 : 0) + (centerClusters.length > 0 ? 0.08 : 0) + (redBandY !== null ? 0.05 : 0));
  } else if (redBandY !== null) {
    method = 'red_band_fallback';
    cutLineY = Math.max(0, Math.round(outerBottomY - idealCardHeight));
    confidence = 0.62;
  } else {
    return null;
  }

  const insetX = Math.max(2, Math.round(width * 0.002));
  const insetY = Math.max(2, Math.round(height * 0.002));

  const front: CropRect = {
    x: outerLeft + insetX,
    y: cutLineY + insetY,
    width: Math.max(1, frontRight - outerLeft - insetX * 2),
    height: Math.max(1, outerBottomY - cutLineY - insetY * 2),
  };

  const back: CropRect = {
    x: backLeft + insetX,
    y: cutLineY + insetY,
    width: Math.max(1, outerRight - backLeft - insetX * 2),
    height: Math.max(1, outerBottomY - cutLineY - insetY * 2),
  };

  return {
    front,
    back,
    method,
    cutLineY,
    outerBottomY,
    confidence: Math.round(confidence * 100) / 100,
  };
}

export function buildDefaultAadhaarResult(width: number, height: number): AadhaarDetectionResult {
  const outerLeft = Math.round(width * DEFAULT_AADHAAR_RATIOS.outerLeft);
  const innerLeft = Math.round(width * DEFAULT_AADHAAR_RATIOS.innerLeft);
  const innerRight = Math.round(width * DEFAULT_AADHAAR_RATIOS.innerRight);
  const outerRight = Math.round(width * DEFAULT_AADHAAR_RATIOS.outerRight);
  const cutLineY = Math.round(height * DEFAULT_AADHAAR_RATIOS.cutLineY);
  const outerBottomY = Math.round(height * DEFAULT_AADHAAR_RATIOS.outerBottomY);
  const insetX = Math.max(2, Math.round(width * 0.002));
  const insetY = Math.max(2, Math.round(height * 0.002));
  return {
    front: {
      x: outerLeft + insetX,
      y: cutLineY + insetY,
      width: Math.max(1, innerLeft - outerLeft - insetX * 2),
      height: Math.max(1, outerBottomY - cutLineY - insetY * 2),
    },
    back: {
      x: innerRight + insetX,
      y: cutLineY + insetY,
      width: Math.max(1, outerRight - innerRight - insetX * 2),
      height: Math.max(1, outerBottomY - cutLineY - insetY * 2),
    },
    method: 'borders_and_cutline',
    cutLineY,
    outerBottomY,
    confidence: 0.5,
  };
}

export function cropCanvasToDataUrl(
  sourceCanvas: HTMLCanvasElement,
  rect: CropRect,
): string {
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(rect.width));
  out.height = Math.max(1, Math.round(rect.height));
  const ctx = out.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(
      sourceCanvas,
      rect.x,
      rect.y,
      rect.width,
      rect.height,
      0,
      0,
      out.width,
      out.height,
    );
  }
  return out.toDataURL('image/png');
}

export class PdfPasswordRequiredError extends Error {
  readonly reason: 'needed' | 'incorrect';

  constructor(reason: 'needed' | 'incorrect') {
    super(
      reason === 'incorrect'
        ? 'Incorrect PDF password. For e-Aadhaar, enter the first 4 letters of your name (UPPERCASE) + birth year (YYYY).'
        : 'This PDF is password-protected. Enter the PDF password to extract the card.',
    );
    this.reason = reason;
    this.name = 'PdfPasswordRequiredError';
  }
}

/**
 * Renders page 1 of a PDF entirely client-side using pdfjs-dist (Apache-2.0).
 * Zero file bytes ever leave the user's browser.
 */
export async function renderPdfFirstPageToCanvas(
  file: File,
  password?: string,
  targetWidthPx = 2200,
): Promise<PdfRenderOutcome> {
  const pdfjs = await import('pdfjs-dist');
  const workerMod = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;

  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    password: password || undefined,
  });

  let pdf;
  try {
    pdf = await loadingTask.promise;
  } catch (err: unknown) {
    const maybe = err as { name?: string; code?: number };
    if (maybe?.name === 'PasswordException') {
      throw new PdfPasswordRequiredError(maybe.code === 2 ? 'incorrect' : 'needed');
    }
    throw err;
  }

  try {
    const page = await pdf.getPage(1);
    const baseViewport = page.getViewport({ scale: 1 });
    const rawScale = targetWidthPx / Math.max(1, baseViewport.width);
    const scale = Math.max(1.5, Math.min(4, rawScale));
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize canvas for PDF rendering.');
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    return {
      canvas,
      width: canvas.width,
      height: canvas.height,
      pageCount: pdf.numPages,
    };
  } finally {
    await pdf.cleanup();
    await loadingTask.destroy();
  }
}
