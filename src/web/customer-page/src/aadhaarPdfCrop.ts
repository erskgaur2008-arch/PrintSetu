export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type PdfDocumentMode = 'auto' | 'aadhaar' | 'epan' | 'evoter';

export type IdPdfDetectionMethod =
  | 'borders_and_cutline'
  | 'red_band_fallback'
  | 'epan_tinted_cards'
  | 'epan_card_boxes'
  | 'evoter_card_boxes'
  | 'evoter_tinted_cards'
  | 'default_aadhaar'
  | 'default_epan'
  | 'default_evoter';

export interface AadhaarDetectionResult {
  front: CropRect;
  back: CropRect;
  method: IdPdfDetectionMethod;
  documentType: 'aadhaar' | 'epan' | 'evoter';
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

// Standard A4 e-PAN (NSDL/Protean & UTIITSL) bottom side-by-side card fallback ratios.
export const DEFAULT_EPAN_RATIOS = {
  outerLeft: 0.06,
  innerLeft: 0.485,
  innerRight: 0.515,
  outerRight: 0.94,
  topY: 0.675,
  bottomY: 0.865,
} as const;

// Standard A4 ECI e-EPIC Voter ID card top side-by-side fallback ratios.
export const DEFAULT_EVOTER_RATIOS = {
  outerLeft: 0.06,
  innerLeft: 0.475,
  innerRight: 0.525,
  outerRight: 0.94,
  topY: 0.105,
  bottomY: 0.295,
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
    documentType: 'aadhaar',
    cutLineY,
    outerBottomY,
    confidence: Math.round(confidence * 100) / 100,
  };
}

function isPanCardTintedPixel(data: Uint8ClampedArray, idx: number): boolean {
  const r = data[idx];
  const g = data[idx + 1];
  const b = data[idx + 2];
  if (r > 240 && g > 240 && b > 240) return false;
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  // Indian e-PAN cards (NSDL/Protean, UTIITSL, Instant e-PAN) have a distinct sky-blue/cyan card tint.
  return (b - r >= 6 && maxC - minC >= 10) || maxC - minC >= 20 || (r + g + b) / 3 < 210;
}

/**
 * Automatically detects the Front and Back cut-out cards from an Indian e-PAN PDF
 * (NSDL / Protean, UTIITSL, or Income Tax Instant e-PAN).
 * Strategy 1: Detects two side-by-side tinted rectangular card faces separated by a white gutter.
 * Strategy 2: Detects two side-by-side dark/blue bordered card frames matching ISO ID-1 ratio.
 */
export function detectEPanCardsFromRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): AadhaarDetectionResult | null {
  if (width < 200 || height < 260 || data.length < width * height * 4) {
    return null;
  }

  const sampleStepX = width > 2000 ? 2 : 1;
  const leftStart = Math.floor(width * 0.03);
  const leftEnd = Math.floor(width * 0.48);
  const rightStart = Math.floor(width * 0.52);
  const rightEnd = Math.floor(width * 0.97);
  const midStart = Math.floor(width * 0.485);
  const midEnd = Math.ceil(width * 0.515);

  const leftSamples = Math.max(1, Math.floor((leftEnd - leftStart) / sampleStepX));
  const rightSamples = Math.max(1, Math.floor((rightEnd - rightStart) / sampleStepX));
  const midSamples = Math.max(1, Math.floor((midEnd - midStart) / sampleStepX));

  // Strategy 1: Side-by-side sky-blue / colored card-face bands separated by a white center gutter.
  const bandRows: number[] = [];
  const yStart = Math.floor(height * 0.14);
  const yEnd = Math.floor(height * 0.96);

  for (let y = yStart; y < yEnd; y++) {
    let leftTint = 0;
    let rightTint = 0;
    let midTint = 0;
    const rowOff = y * width;
    for (let x = leftStart; x < leftEnd; x += sampleStepX) {
      if (isPanCardTintedPixel(data, (rowOff + x) * 4)) leftTint++;
    }
    for (let x = rightStart; x < rightEnd; x += sampleStepX) {
      if (isPanCardTintedPixel(data, (rowOff + x) * 4)) rightTint++;
    }
    for (let x = midStart; x < midEnd; x += sampleStepX) {
      if (isPanCardTintedPixel(data, (rowOff + x) * 4)) midTint++;
    }
    if (
      leftTint / leftSamples >= 0.42 &&
      rightTint / rightSamples >= 0.42 &&
      midTint / midSamples <= 0.35
    ) {
      bandRows.push(y);
    }
  }

  // Group contiguous rows into candidate dual-card bands.
  const bands: Array<{ top: number; bottom: number; height: number }> = [];
  const maxRowGap = Math.max(6, Math.round(height * 0.01));
  for (const y of bandRows) {
    const last = bands[bands.length - 1];
    if (!last || y > last.bottom + maxRowGap) {
      bands.push({ top: y, bottom: y, height: 1 });
    } else {
      last.bottom = y;
      last.height = last.bottom - last.top + 1;
    }
  }

  // Pick the best band (height 12%..38% of page; prefer lower cut-out position when tied).
  const validBands = bands
    .filter((b) => b.height >= height * 0.12 && b.height <= height * 0.38)
    .sort((a, b) => b.height + b.top * 0.15 - (a.height + a.top * 0.15));

  for (const band of validBands) {
    const colSpanY = Math.max(1, band.bottom - band.top + 1);
    const findBounds = (x0: number, x1: number): [number, number] | null => {
      let first = -1;
      let last = -1;
      for (let x = x0; x <= x1; x++) {
        let tint = 0;
        for (let y = band.top; y <= band.bottom; y += 2) {
          if (isPanCardTintedPixel(data, (y * width + x) * 4)) tint++;
        }
        const ratio = tint / Math.max(1, colSpanY / 2);
        if (ratio >= 0.45) {
          if (first === -1) first = x;
          last = x;
        }
      }
      return first !== -1 && last > first + width * 0.22 ? [first, last] : null;
    };

    const leftBounds = findBounds(Math.floor(width * 0.015), Math.floor(width * 0.50));
    const rightBounds = findBounds(Math.floor(width * 0.50), Math.floor(width * 0.985));
    if (!leftBounds || !rightBounds) continue;

    const frontW = leftBounds[1] - leftBounds[0] + 1;
    const backW = rightBounds[1] - rightBounds[0] + 1;
    const frontAspect = frontW / colSpanY;
    const backAspect = backW / colSpanY;
    if (frontAspect >= 1.28 && frontAspect <= 1.95 && backAspect >= 1.28 && backAspect <= 1.95) {
      const insetX = Math.max(2, Math.round(width * 0.0015));
      const insetY = Math.max(2, Math.round(height * 0.0015));
      const aspectErr = (Math.abs(frontAspect - ID1_ASPECT) + Math.abs(backAspect - ID1_ASPECT)) / 2;
      const confidence = Math.min(0.97, Math.max(0.76, 0.96 - aspectErr * 0.4));
      return {
        front: {
          x: leftBounds[0] + insetX,
          y: band.top + insetY,
          width: Math.max(1, frontW - insetX * 2),
          height: Math.max(1, colSpanY - insetY * 2),
        },
        back: {
          x: rightBounds[0] + insetX,
          y: band.top + insetY,
          width: Math.max(1, backW - insetX * 2),
          height: Math.max(1, colSpanY - insetY * 2),
        },
        method: 'epan_tinted_cards',
        documentType: 'epan',
        cutLineY: band.top,
        outerBottomY: band.bottom,
        confidence: Math.round(confidence * 100) / 100,
      };
    }
  }

  // Strategy 2: Border-based fallback for B&W / lightly-tinted e-PAN PDFs (solid or dashed card boxes).
  const maxGap = Math.max(4, Math.round(Math.min(width, height) * 0.005));
  const hLines: Array<{ pos: number; count: number }> = [];
  for (let y = Math.floor(height * 0.15); y < Math.floor(height * 0.97); y++) {
    let leftDark = 0;
    let rightDark = 0;
    const rowOff = y * width;
    for (let x = leftStart; x < leftEnd; x += sampleStepX) {
      if (isDarkPixel(data, (rowOff + x) * 4, 155)) leftDark++;
    }
    for (let x = rightStart; x < rightEnd; x += sampleStepX) {
      if (isDarkPixel(data, (rowOff + x) * 4, 155)) rightDark++;
    }
    if (leftDark / leftSamples >= 0.60 && rightDark / rightSamples >= 0.60) {
      hLines.push({ pos: y, count: leftDark + rightDark });
    }
  }
  const hClusters = clusterPositions(hLines, maxGap);

  // Pair top/bottom horizontal lines matching ISO ID-1 single-card aspect ratio (~1.5858).
  let bestPair: { top: number; bottom: number; score: number } | null = null;
  const approxCardW = width * 0.42;
  for (let i = 0; i < hClusters.length; i++) {
    for (let j = i + 1; j < hClusters.length; j++) {
      const top = hClusters[i].center;
      const bottom = hClusters[j].center;
      const h = bottom - top;
      if (h < height * 0.12 || h > height * 0.36) continue;
      const aspect = approxCardW / h;
      const diff = Math.abs(aspect - ID1_ASPECT);
      if (diff > 0.28) continue;

      // Verify vertical border lines exist on left and right edges within this band.
      const vStep = Math.max(1, Math.floor(h / 120));
      let hasOuterLeft = false;
      let hasOuterRight = false;
      for (let x = Math.floor(width * 0.02); x <= Math.floor(width * 0.16); x++) {
        let dark = 0;
        let tot = 0;
        for (let y = top; y <= bottom; y += vStep) {
          tot++;
          if (isDarkPixel(data, (y * width + x) * 4, 165)) dark++;
        }
        if (dark / Math.max(1, tot) >= 0.72) {
          hasOuterLeft = true;
          break;
        }
      }
      for (let x = Math.floor(width * 0.84); x <= Math.floor(width * 0.98); x++) {
        let dark = 0;
        let tot = 0;
        for (let y = top; y <= bottom; y += vStep) {
          tot++;
          if (isDarkPixel(data, (y * width + x) * 4, 165)) dark++;
        }
        if (dark / Math.max(1, tot) >= 0.72) {
          hasOuterRight = true;
          break;
        }
      }
      if (!hasOuterLeft || !hasOuterRight) continue;
      const score = (1 - diff / 0.28) * 100 + (bottom / height) * 15;
      if (!bestPair || score > bestPair.score) {
        bestPair = { top, bottom, score };
      }
    }
  }

  if (bestPair) {
    const outerLeft = Math.round(width * DEFAULT_EPAN_RATIOS.outerLeft);
    const innerLeft = Math.round(width * DEFAULT_EPAN_RATIOS.innerLeft);
    const innerRight = Math.round(width * DEFAULT_EPAN_RATIOS.innerRight);
    const outerRight = Math.round(width * DEFAULT_EPAN_RATIOS.outerRight);
    const insetX = Math.max(2, Math.round(width * 0.002));
    const insetY = Math.max(2, Math.round(height * 0.002));
    const h = bestPair.bottom - bestPair.top;

    // Refine exact left/right vertical borders inside the band.
    const findV = (x0: number, x1: number, fallback: number, fromRight = false): number => {
      const start = fromRight ? x1 : x0;
      const end = fromRight ? x0 - 1 : x1 + 1;
      const step = fromRight ? -1 : 1;
      for (let x = start; x !== end; x += step) {
        let dark = 0;
        let tot = 0;
        for (let y = bestPair!.top; y <= bestPair!.bottom; y += 2) {
          tot++;
          if (isDarkPixel(data, (y * width + x) * 4, 165)) dark++;
        }
        if (dark / Math.max(1, tot) >= 0.72) return x;
      }
      return fallback;
    };

    const lEdge = findV(Math.floor(width * 0.02), Math.floor(width * 0.16), outerLeft, false);
    const rEdge = findV(Math.floor(width * 0.84), Math.floor(width * 0.98), outerRight, true);
    const mlEdge = findV(Math.floor(width * 0.44), Math.floor(width * 0.50), innerLeft, true);
    const mrEdge = findV(Math.floor(width * 0.50), Math.floor(width * 0.56), innerRight, false);

    return {
      front: {
        x: lEdge + insetX,
        y: bestPair.top + insetY,
        width: Math.max(1, mlEdge - lEdge - insetX * 2),
        height: Math.max(1, h - insetY * 2),
      },
      back: {
        x: mrEdge + insetX,
        y: bestPair.top + insetY,
        width: Math.max(1, rEdge - mrEdge - insetX * 2),
        height: Math.max(1, h - insetY * 2),
      },
      method: 'epan_card_boxes',
      documentType: 'epan',
      cutLineY: bestPair.top,
      outerBottomY: bestPair.bottom,
      confidence: 0.86,
    };
  }

  return null;
}

function isVoterCardTintedPixel(data: Uint8ClampedArray, idx: number): boolean {
  const r = data[idx];
  const g = data[idx + 1];
  const b = data[idx + 2];
  // Pure white A4 background is ignored; soft peach, cream, blue, or mint e-EPIC security tints count.
  if (r > 246 && g > 246 && b > 246) return false;
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  const luma = (r + g + b) / 3;
  return maxC - minC >= 7 || luma < 236;
}

/**
 * Automatically detects the Front and Back cut-out cards from an Indian Voter ID / e-EPIC PDF
 * (voters.eci.gov.in / NVSP layouts).
 * - Modern e-EPIC places Front + Back side-by-side in the TOP portion of the A4 page (y ~ 0.09..0.30).
 * - Older state/portal layouts may place Front + Back side-by-side in the middle or bottom.
 * Strategy 1: Side-by-side dark/grey bordered card rectangles matching ISO ID-1 ratio (~1.5858).
 * Strategy 2: Side-by-side soft-tinted / watermarked card faces separated by a white center gutter.
 */
export function detectEVoterCardsFromRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): AadhaarDetectionResult | null {
  if (width < 200 || height < 260 || data.length < width * height * 4) {
    return null;
  }

  const sampleStepX = width > 2000 ? 2 : 1;
  const leftStart = Math.floor(width * 0.03);
  const leftEnd = Math.floor(width * 0.475);
  const rightStart = Math.floor(width * 0.525);
  const rightEnd = Math.floor(width * 0.97);
  const midStart = Math.floor(width * 0.48);
  const midEnd = Math.ceil(width * 0.52);

  const leftSamples = Math.max(1, Math.floor((leftEnd - leftStart) / sampleStepX));
  const rightSamples = Math.max(1, Math.floor((rightEnd - rightStart) / sampleStepX));
  const midSamples = Math.max(1, Math.floor((midEnd - midStart) / sampleStepX));

  // Strategy 1: Bordered card boxes (works on modern top-row e-EPIC and B&W/legacy layouts).
  const maxGap = Math.max(4, Math.round(Math.min(width, height) * 0.005));
  const hLines: Array<{ pos: number; count: number }> = [];
  for (let y = Math.floor(height * 0.04); y < Math.floor(height * 0.96); y++) {
    let leftDark = 0;
    let rightDark = 0;
    const rowOff = y * width;
    for (let x = leftStart; x < leftEnd; x += sampleStepX) {
      if (isDarkPixel(data, (rowOff + x) * 4, 175)) leftDark++;
    }
    for (let x = rightStart; x < rightEnd; x += sampleStepX) {
      if (isDarkPixel(data, (rowOff + x) * 4, 175)) rightDark++;
    }
    if (leftDark / leftSamples >= 0.55 && rightDark / rightSamples >= 0.55) {
      hLines.push({ pos: y, count: leftDark + rightDark });
    }
  }
  const hClusters = clusterPositions(hLines, maxGap);

  const approxCardW = width * 0.415;
  let bestPair: { top: number; bottom: number; score: number } | null = null;
  for (let i = 0; i < hClusters.length; i++) {
    for (let j = i + 1; j < hClusters.length; j++) {
      const top = hClusters[i].center;
      const bottom = hClusters[j].center;
      const h = bottom - top;
      if (h < height * 0.12 || h > height * 0.34) continue;
      const aspect = approxCardW / h;
      const diff = Math.abs(aspect - ID1_ASPECT);
      if (diff > 0.32) continue;

      const vStep = Math.max(1, Math.floor(h / 100));
      const hasVertical = (x0: number, x1: number) => {
        for (let x = x0; x <= x1; x++) {
          let dark = 0;
          let tot = 0;
          for (let y = top; y <= bottom; y += vStep) {
            tot++;
            if (isDarkPixel(data, (y * width + x) * 4, 180)) dark++;
          }
          if (dark / Math.max(1, tot) >= 0.65) return true;
        }
        return false;
      };

      const hasOuterLeft = hasVertical(Math.floor(width * 0.015), Math.floor(width * 0.16));
      const hasOuterRight = hasVertical(Math.floor(width * 0.84), Math.floor(width * 0.985));
      if (!hasOuterLeft || !hasOuterRight) continue;

      // Check subtle inner gap vertical edges if present (boosts confidence).
      const hasInnerLeft = hasVertical(Math.floor(width * 0.42), Math.floor(width * 0.50));
      const hasInnerRight = hasVertical(Math.floor(width * 0.50), Math.floor(width * 0.58));

      // Modern ECI e-EPIC places Front + Back at the TOP of the page (y < 0.45 * height).
      const topHalfBonus = top < height * 0.45 ? 18 : 0;
      const innerBonus = hasInnerLeft && hasInnerRight ? 15 : 0;
      const score = (1 - diff / 0.32) * 100 + topHalfBonus + innerBonus;
      if (!bestPair || score > bestPair.score) {
        bestPair = { top, bottom, score };
      }
    }
  }

  if (bestPair) {
    const outerLeft = Math.round(width * DEFAULT_EVOTER_RATIOS.outerLeft);
    const innerLeft = Math.round(width * DEFAULT_EVOTER_RATIOS.innerLeft);
    const innerRight = Math.round(width * DEFAULT_EVOTER_RATIOS.innerRight);
    const outerRight = Math.round(width * DEFAULT_EVOTER_RATIOS.outerRight);
    const insetX = Math.max(2, Math.round(width * 0.002));
    const insetY = Math.max(2, Math.round(height * 0.002));
    const h = bestPair.bottom - bestPair.top;

    const findV = (x0: number, x1: number, fallback: number, fromRight = false): number => {
      const start = fromRight ? x1 : x0;
      const end = fromRight ? x0 - 1 : x1 + 1;
      const step = fromRight ? -1 : 1;
      for (let x = start; x !== end; x += step) {
        let dark = 0;
        let tot = 0;
        for (let y = bestPair!.top; y <= bestPair!.bottom; y += 2) {
          tot++;
          if (isDarkPixel(data, (y * width + x) * 4, 180)) dark++;
        }
        if (dark / Math.max(1, tot) >= 0.65) return x;
      }
      return fallback;
    };

    const lEdge = findV(Math.floor(width * 0.015), Math.floor(width * 0.16), outerLeft, false);
    const rEdge = findV(Math.floor(width * 0.84), Math.floor(width * 0.985), outerRight, true);
    const mlEdge = findV(Math.floor(width * 0.42), Math.floor(width * 0.50), innerLeft, true);
    const mrEdge = findV(Math.floor(width * 0.50), Math.floor(width * 0.58), innerRight, false);

    return {
      front: {
        x: lEdge + insetX,
        y: bestPair.top + insetY,
        width: Math.max(1, mlEdge - lEdge - insetX * 2),
        height: Math.max(1, h - insetY * 2),
      },
      back: {
        x: mrEdge + insetX,
        y: bestPair.top + insetY,
        width: Math.max(1, rEdge - mrEdge - insetX * 2),
        height: Math.max(1, h - insetY * 2),
      },
      method: 'evoter_card_boxes',
      documentType: 'evoter',
      cutLineY: bestPair.top,
      outerBottomY: bestPair.bottom,
      confidence: bestPair.top < height * 0.45 ? 0.93 : 0.86,
    };
  }

  // Strategy 2: Side-by-side soft-tinted / watermarked e-EPIC card faces with white center gutter.
  const bandRows: number[] = [];
  for (let y = Math.floor(height * 0.05); y < Math.floor(height * 0.95); y++) {
    let leftTint = 0;
    let rightTint = 0;
    let midTint = 0;
    const rowOff = y * width;
    for (let x = leftStart; x < leftEnd; x += sampleStepX) {
      if (isVoterCardTintedPixel(data, (rowOff + x) * 4)) leftTint++;
    }
    for (let x = rightStart; x < rightEnd; x += sampleStepX) {
      if (isVoterCardTintedPixel(data, (rowOff + x) * 4)) rightTint++;
    }
    for (let x = midStart; x < midEnd; x += sampleStepX) {
      if (isVoterCardTintedPixel(data, (rowOff + x) * 4)) midTint++;
    }
    if (
      leftTint / leftSamples >= 0.40 &&
      rightTint / rightSamples >= 0.40 &&
      midTint / midSamples <= 0.30
    ) {
      bandRows.push(y);
    }
  }

  const bands: Array<{ top: number; bottom: number; height: number }> = [];
  const maxRowGap = Math.max(6, Math.round(height * 0.01));
  for (const y of bandRows) {
    const last = bands[bands.length - 1];
    if (!last || y > last.bottom + maxRowGap) {
      bands.push({ top: y, bottom: y, height: 1 });
    } else {
      last.bottom = y;
      last.height = last.bottom - last.top + 1;
    }
  }

  const validBands = bands
    .filter((b) => b.height >= height * 0.12 && b.height <= height * 0.34)
    .sort((a, b) => {
      const aScore = a.height + (a.top < height * 0.45 ? height * 0.12 : 0);
      const bScore = b.height + (b.top < height * 0.45 ? height * 0.12 : 0);
      return bScore - aScore;
    });

  for (const band of validBands) {
    const colSpanY = Math.max(1, band.bottom - band.top + 1);
    const findBounds = (x0: number, x1: number): [number, number] | null => {
      let first = -1;
      let last = -1;
      for (let x = x0; x <= x1; x++) {
        let tint = 0;
        for (let y = band.top; y <= band.bottom; y += 2) {
          if (isVoterCardTintedPixel(data, (y * width + x) * 4)) tint++;
        }
        if (tint / Math.max(1, colSpanY / 2) >= 0.42) {
          if (first === -1) first = x;
          last = x;
        }
      }
      return first !== -1 && last > first + width * 0.22 ? [first, last] : null;
    };

    const leftBounds = findBounds(Math.floor(width * 0.015), Math.floor(width * 0.50));
    const rightBounds = findBounds(Math.floor(width * 0.50), Math.floor(width * 0.985));
    if (!leftBounds || !rightBounds) continue;

    const frontW = leftBounds[1] - leftBounds[0] + 1;
    const backW = rightBounds[1] - rightBounds[0] + 1;
    const frontAspect = frontW / colSpanY;
    const backAspect = backW / colSpanY;
    if (frontAspect >= 1.28 && frontAspect <= 1.95 && backAspect >= 1.28 && backAspect <= 1.95) {
      const insetX = Math.max(2, Math.round(width * 0.0015));
      const insetY = Math.max(2, Math.round(height * 0.0015));
      const aspectErr = (Math.abs(frontAspect - ID1_ASPECT) + Math.abs(backAspect - ID1_ASPECT)) / 2;
      const confidence = Math.min(0.95, Math.max(0.75, 0.94 - aspectErr * 0.35));
      return {
        front: {
          x: leftBounds[0] + insetX,
          y: band.top + insetY,
          width: Math.max(1, frontW - insetX * 2),
          height: Math.max(1, colSpanY - insetY * 2),
        },
        back: {
          x: rightBounds[0] + insetX,
          y: band.top + insetY,
          width: Math.max(1, backW - insetX * 2),
          height: Math.max(1, colSpanY - insetY * 2),
        },
        method: 'evoter_tinted_cards',
        documentType: 'evoter',
        cutLineY: band.top,
        outerBottomY: band.bottom,
        confidence: Math.round(confidence * 100) / 100,
      };
    }
  }

  return null;
}

/**
 * Auto-detects Front + Back ID cards from a rendered PDF page (e-Aadhaar, e-PAN, or e-EPIC Voter ID).
 */
export function detectIdCardsFromPdfRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  mode: PdfDocumentMode = 'auto',
): AadhaarDetectionResult | null {
  if (mode === 'aadhaar') {
    return detectAadhaarCardsFromRgba(data, width, height);
  }
  if (mode === 'epan') {
    return detectEPanCardsFromRgba(data, width, height);
  }
  if (mode === 'evoter') {
    return detectEVoterCardsFromRgba(data, width, height);
  }
  // Auto mode:
  // 1) High-confidence e-Aadhaar dashed cut-line (bottom of page)
  const aadhaar = detectAadhaarCardsFromRgba(data, width, height);
  if (aadhaar && aadhaar.method === 'borders_and_cutline' && aadhaar.confidence >= 0.85) {
    return aadhaar;
  }
  // 2) Top-half side-by-side cards strongly indicate ECI e-EPIC Voter ID
  const evoter = detectEVoterCardsFromRgba(data, width, height);
  if (evoter && evoter.cutLineY < height * 0.45) {
    return evoter;
  }
  // 3) e-PAN (bottom/middle tinted or bordered side-by-side cards)
  const epan = detectEPanCardsFromRgba(data, width, height);
  if (epan) {
    return epan;
  }
  return evoter ?? aadhaar;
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
    method: 'default_aadhaar',
    documentType: 'aadhaar',
    cutLineY,
    outerBottomY,
    confidence: 0.5,
  };
}

export function buildDefaultEPanResult(width: number, height: number): AadhaarDetectionResult {
  const outerLeft = Math.round(width * DEFAULT_EPAN_RATIOS.outerLeft);
  const innerLeft = Math.round(width * DEFAULT_EPAN_RATIOS.innerLeft);
  const innerRight = Math.round(width * DEFAULT_EPAN_RATIOS.innerRight);
  const outerRight = Math.round(width * DEFAULT_EPAN_RATIOS.outerRight);
  const topY = Math.round(height * DEFAULT_EPAN_RATIOS.topY);
  const bottomY = Math.round(height * DEFAULT_EPAN_RATIOS.bottomY);
  const insetX = Math.max(2, Math.round(width * 0.002));
  const insetY = Math.max(2, Math.round(height * 0.002));
  return {
    front: {
      x: outerLeft + insetX,
      y: topY + insetY,
      width: Math.max(1, innerLeft - outerLeft - insetX * 2),
      height: Math.max(1, bottomY - topY - insetY * 2),
    },
    back: {
      x: innerRight + insetX,
      y: topY + insetY,
      width: Math.max(1, outerRight - innerRight - insetX * 2),
      height: Math.max(1, bottomY - topY - insetY * 2),
    },
    method: 'default_epan',
    documentType: 'epan',
    cutLineY: topY,
    outerBottomY: bottomY,
    confidence: 0.5,
  };
}

export function buildDefaultEVoterResult(width: number, height: number): AadhaarDetectionResult {
  const outerLeft = Math.round(width * DEFAULT_EVOTER_RATIOS.outerLeft);
  const innerLeft = Math.round(width * DEFAULT_EVOTER_RATIOS.innerLeft);
  const innerRight = Math.round(width * DEFAULT_EVOTER_RATIOS.innerRight);
  const outerRight = Math.round(width * DEFAULT_EVOTER_RATIOS.outerRight);
  const topY = Math.round(height * DEFAULT_EVOTER_RATIOS.topY);
  const bottomY = Math.round(height * DEFAULT_EVOTER_RATIOS.bottomY);
  const insetX = Math.max(2, Math.round(width * 0.002));
  const insetY = Math.max(2, Math.round(height * 0.002));
  return {
    front: {
      x: outerLeft + insetX,
      y: topY + insetY,
      width: Math.max(1, innerLeft - outerLeft - insetX * 2),
      height: Math.max(1, bottomY - topY - insetY * 2),
    },
    back: {
      x: innerRight + insetX,
      y: topY + insetY,
      width: Math.max(1, outerRight - innerRight - insetX * 2),
      height: Math.max(1, bottomY - topY - insetY * 2),
    },
    method: 'default_evoter',
    documentType: 'evoter',
    cutLineY: topY,
    outerBottomY: bottomY,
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
        ? 'Incorrect PDF password. e-Aadhaar: ABCD1996 • e-PAN: DDMMYYYY • e-EPIC Voter ID: usually no password.'
        : 'This PDF is password-protected. Enter password (e-Aadhaar: ABCD1996, e-PAN: DDMMYYYY).',
    );
    this.reason = reason;
    this.name = 'PdfPasswordRequiredError';
  }
}

/**
 * Renders a specific page (1-indexed) of a PDF entirely client-side using pdfjs-dist (Apache-2.0).
 * Zero file bytes ever leave the user's browser.
 */
export async function renderPdfPageToCanvas(
  file: File,
  pageNumber = 1,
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
    const safePage = Math.max(1, Math.min(pdf.numPages, Math.round(pageNumber)));
    const page = await pdf.getPage(safePage);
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

/**
 * Renders page 1 of a PDF entirely client-side using pdfjs-dist (Apache-2.0).
 * Zero file bytes ever leave the user's browser.
 */
export async function renderPdfFirstPageToCanvas(
  file: File,
  password?: string,
  targetWidthPx = 2200,
): Promise<PdfRenderOutcome> {
  return renderPdfPageToCanvas(file, 1, password, targetWidthPx);
}
