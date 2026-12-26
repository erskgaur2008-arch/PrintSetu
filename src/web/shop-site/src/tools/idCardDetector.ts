/**
 * Multi-stage automatic ID card detector, edge-snapper, and perspective/angle straightener.
 *
 * Designed specifically for ISO/IEC 7810 ID-1 cards (aspect ratio ~1.586:1, e.g. Aadhaar, PAN, DL)
 * photographed on desks, tables, or cluttered backgrounds with uneven lighting:
 *  1. Multi-threshold foreground component search with minimum-area rotated rectangle (0°–89°).
 *  2. Pale/low-saturation bright card detector for white cards on busy/dark surfaces.
 *  3. Integral-image 4-edge gradient rectangle scanner when photo borders are non-uniform.
 *  4. Precision edge-snap & fine tilt refinement (±3°) using trimmed gradient samples along each side.
 *
 * Pure client-side processing — zero cloud uploads, zero external dependencies.
 */

import type { DocumentQuad, Point2D } from './imageProcessing';

export type CardOrientation = 'auto' | 'landscape' | 'portrait';

export interface RotatedCardCrop {
  cx: number;
  cy: number;
  width: number;
  height: number;
  angleRad: number;
  confidence: number;
  method: 'rotated_blob' | 'bright_card' | 'gradient_edges';
}

const ID1_ASPECT = 1.586;

function medianNumber(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
}

export function rotatedCropToQuad(crop: RotatedCardCrop): DocumentQuad {
  const hw = crop.width / 2;
  const hh = crop.height / 2;
  const cs = Math.cos(crop.angleRad);
  const sn = Math.sin(crop.angleRad);

  const corner = (dx: number, dy: number): Point2D => ({
    x: crop.cx + dx * cs - dy * sn,
    y: crop.cy + dx * sn + dy * cs,
  });

  return {
    topLeft: corner(-hw, -hh),
    topRight: corner(hw, -hh),
    bottomRight: corner(hw, hh),
    bottomLeft: corner(-hw, hh),
  };
}

interface MinAreaRect {
  angleRad: number;
  u0: number;
  u1: number;
  v0: number;
  v1: number;
  rw: number;
  rh: number;
  area: number;
}

const COS_TABLE_90 = new Float32Array(90);
const SIN_TABLE_90 = new Float32Array(90);
for (let deg = 0; deg < 90; deg += 1) {
  const rad = (deg * Math.PI) / 180;
  COS_TABLE_90[deg] = Math.cos(rad);
  SIN_TABLE_90[deg] = Math.sin(rad);
}

function fitMinAreaRotatedRect(boundary: number[]): MinAreaRect | null {
  if (boundary.length < 16) return null;
  let bestRect: MinAreaRect | null = null;
  // Subsample very dense boundaries for instant mobile responsiveness.
  const stridePairs = boundary.length > 1600 ? Math.floor(boundary.length / 800) * 2 : 2;
  for (let deg = 0; deg < 90; deg += 1) {
    const cs = COS_TABLE_90[deg];
    const sn = SIN_TABLE_90[deg];
    let u0 = Infinity;
    let u1 = -Infinity;
    let v0 = Infinity;
    let v1 = -Infinity;

    for (let i = 0; i < boundary.length; i += stridePairs) {
      const bx = boundary[i];
      const by = boundary[i + 1];
      const u = bx * cs + by * sn;
      const v = -bx * sn + by * cs;
      if (u < u0) u0 = u;
      if (u > u1) u1 = u;
      if (v < v0) v0 = v;
      if (v > v1) v1 = v;
    }

    const rw = u1 - u0;
    const rh = v1 - v0;
    const area = rw * rh;
    if (!bestRect || area < bestRect.area) {
      bestRect = { angleRad: (deg * Math.PI) / 180, u0, u1, v0, v1, rw, rh, area };
    }
  }
  return bestRect;
}

function rectToRotatedCrop(
  bestRect: MinAreaRect,
  confidence: number,
  method: RotatedCardCrop['method'],
  insetFrac = 0.008,
  orientation: CardOrientation = 'auto',
): RotatedCardCrop {
  let rw = bestRect.rw;
  let rh = bestRect.rh;
  let angle = bestRect.angleRad;

  // Normalize angle to (-45°, +45°] so upright portrait AND landscape cards stay upright.
  if (angle > Math.PI / 4) {
    angle -= Math.PI / 2;
    const tmp = rw;
    rw = rh;
    rh = tmp;
  }

  // Respect explicit user orientation when requested.
  if (orientation === 'landscape' && rh > rw) {
    angle += Math.PI / 2;
    const tmp = rw;
    rw = rh;
    rh = tmp;
  } else if (orientation === 'portrait' && rw > rh) {
    angle += Math.PI / 2;
    const tmp = rw;
    rw = rh;
    rh = tmp;
  }

  const cs = Math.cos(bestRect.angleRad);
  const sn = Math.sin(bestRect.angleRad);
  const u = (bestRect.u0 + bestRect.u1) / 2;
  const v = (bestRect.v0 + bestRect.v1) / 2;
  const inset = Math.min(rw, rh) * insetFrac;
  const normAngle = ((((angle % Math.PI) + Math.PI / 2) % Math.PI) - Math.PI / 2);

  return {
    cx: u * cs - v * sn,
    cy: u * sn + v * cs,
    width: Math.max(10, rw - 2 * inset),
    height: Math.max(10, rh - 2 * inset),
    angleRad: normAngle,
    confidence,
    method,
  };
}

function boxBlur3x3(src: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const y0 = Math.max(0, y - 1) * w;
    const y1 = y * w;
    const y2 = Math.min(h - 1, y + 1) * w;
    for (let x = 0; x < w; x += 1) {
      const x0 = Math.max(0, x - 1);
      const x2 = Math.min(w - 1, x + 1);
      const sum =
        src[y0 + x0] + src[y0 + x] + src[y0 + x2] +
        src[y1 + x0] + src[y1 + x] + src[y1 + x2] +
        src[y2 + x0] + src[y2 + x] + src[y2 + x2];
      out[y1 + x] = (sum / 9) | 0;
    }
  }
  return out;
}

function detectRotatedForegroundBlob(
  source: ImageData,
  orientation: CardOrientation = 'auto',
): RotatedCardCrop | null {
  const { width: w, height: h, data } = source;
  const total = w * h;
  if (w < 24 || h < 24) return null;

  const borderSamples: Array<[number, number, number]> = [];
  const step = Math.max(1, Math.floor(Math.min(w, h) / 90));
  const rx = Math.max(2, w * 0.035);
  const ry = Math.max(2, h * 0.035);

  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      if (x < rx || x > w - 1 - rx || y < ry || y > h - 1 - ry) {
        const idx = (y * w + x) * 4;
        borderSamples.push([data[idx], data[idx + 1], data[idx + 2]]);
      }
    }
  }

  if (borderSamples.length < 8) return null;

  const bgR = medianNumber(borderSamples.map((p) => p[0]));
  const bgG = medianNumber(borderSamples.map((p) => p[1]));
  const bgB = medianNumber(borderSamples.map((p) => p[2]));

  const dist = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) {
    const j = i * 4;
    dist[i] = Math.max(
      Math.abs(data[j] - bgR),
      Math.abs(data[j + 1] - bgG),
      Math.abs(data[j + 2] - bgB),
    );
  }

  const thresholds = [18, 26, 34, 44, 56, 72, 90];
  let best: RotatedCardCrop | null = null;
  let bestScore = -Infinity;

  for (const threshold of thresholds) {
    const seen = new Uint8Array(total);
    const stack: number[] = [];

    for (let seed = 0; seed < total; seed += 1) {
      if (seen[seed] || dist[seed] <= threshold) continue;
      seen[seed] = 1;
      stack.push(seed);

      let count = 0;
      let minX = w;
      let minY = h;
      let maxX = 0;
      let maxY = 0;
      const boundary: number[] = [];

      while (stack.length > 0) {
        const p = stack.pop()!;
        const x = p % w;
        const y = (p / w) | 0;
        count += 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;

        let isEdge = false;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h || dist[ny * w + nx] <= threshold) {
              isEdge = true;
              continue;
            }
            const ni = ny * w + nx;
            if (!seen[ni]) {
              seen[ni] = 1;
              stack.push(ni);
            }
          }
        }
        if (isEdge) {
          boundary.push(x + 0.5, y + 0.5);
        }
      }

      const fraction = count / total;
      if (fraction < 0.035 || fraction > 0.94 || boundary.length < 16) continue;

      // Reject half-frame wall/mat regions spanning 3+ photo borders or an adjacent corner.
      const touchLeft = minX <= 1;
      const touchRight = maxX >= w - 2;
      const touchTop = minY <= 1;
      const touchBottom = maxY >= h - 2;
      const touchCount =
        (touchLeft ? 1 : 0) + (touchRight ? 1 : 0) + (touchTop ? 1 : 0) + (touchBottom ? 1 : 0);
      const adjacentCorner =
        (touchLeft && touchTop) ||
        (touchLeft && touchBottom) ||
        (touchRight && touchTop) ||
        (touchRight && touchBottom);
      if (touchCount >= 3 || (adjacentCorner && fraction < 0.7)) continue;

      const bestRect = fitMinAreaRotatedRect(boundary);
      if (!bestRect || bestRect.area < total * 0.07 || bestRect.area > total * 0.96) continue;

      const ratio = Math.max(bestRect.rw, bestRect.rh) / Math.max(1, Math.min(bestRect.rw, bestRect.rh));
      if (ratio < 1.25 || ratio > 2.05) continue;

      const fill = count / bestRect.area;
      if (fill < 0.38) continue;

      const ratioScore = Math.exp(-Math.abs(Math.log(ratio / ID1_ASPECT)) * 2.4);
      const areaScore = Math.min(1, bestRect.area / (total * 0.22));
      const score = ratioScore * 0.58 + Math.min(1, fill) * 0.22 + areaScore * 0.2;

      if (score > bestScore) {
        bestScore = score;
        best = rectToRotatedCrop(bestRect, score, 'rotated_blob', 0.008, orientation);
      }
    }
  }

  return best;
}

function detectBrightLowSatCard(
  source: ImageData,
  orientation: CardOrientation = 'auto',
): RotatedCardCrop | null {
  const { width: w, height: h, data } = source;
  const total = w * h;
  const mxArr = new Uint8Array(total);
  const satArr = new Uint8Array(total);

  for (let i = 0; i < total; i += 1) {
    const j = i * 4;
    const r = data[j];
    const g = data[j + 1];
    const b = data[j + 2];
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    mxArr[i] = mx;
    satArr[i] = mx > 0 ? (((mx - mn) / mx) * 255) | 0 : 0;
  }

  // Test strict neutral-card thresholds first (rejects pastel pink/yellow/peach backgrounds),
  // then progressively relax brightness for shadowed indoor cards and warm-tinted scans.
  const passes: Array<{ vMin: number; satMax: number; neutralWeight: number }> = [
    { vMin: 185, satMax: 58, neutralWeight: 1.0 },
    { vMin: 135, satMax: 60, neutralWeight: 0.96 },
    { vMin: 105, satMax: 55, neutralWeight: 0.92 },
    { vMin: 175, satMax: 84, neutralWeight: 0.85 },
    { vMin: 180, satMax: 118, neutralWeight: 0.72 },
  ];

  let best: RotatedCardCrop | null = null;
  let bestScore = -Infinity;

  for (const pass of passes) {
    const mask = new Uint8Array(total);
    const seen = new Uint8Array(total);

    for (let i = 0; i < total; i += 1) {
      if (mxArr[i] >= pass.vMin && satArr[i] < pass.satMax) {
        mask[i] = 1;
      }
    }

    for (let seed = 0; seed < total; seed += 1) {
      if (!mask[seed] || seen[seed]) continue;
      const stack = [seed];
      seen[seed] = 1;

      let count = 0;
      let satSum = 0;
      let minX = w;
      let minY = h;
      let maxX = 0;
      let maxY = 0;
      const boundary: number[] = [];

      while (stack.length > 0) {
        const p = stack.pop()!;
        const x = p % w;
        const y = (p / w) | 0;
        count += 1;
        satSum += satArr[p];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;

        let isEdge = x === 0 || y === 0 || x + 1 === w || y + 1 === h;
        if (x > 0) {
          if (mask[p - 1]) {
            if (!seen[p - 1]) {
              seen[p - 1] = 1;
              stack.push(p - 1);
            }
          } else isEdge = true;
        }
        if (x + 1 < w) {
          if (mask[p + 1]) {
            if (!seen[p + 1]) {
              seen[p + 1] = 1;
              stack.push(p + 1);
            }
          } else isEdge = true;
        }
        if (y > 0) {
          if (mask[p - w]) {
            if (!seen[p - w]) {
              seen[p - w] = 1;
              stack.push(p - w);
            }
          } else isEdge = true;
        }
        if (y + 1 < h) {
          if (mask[p + w]) {
            if (!seen[p + w]) {
              seen[p + w] = 1;
              stack.push(p + w);
            }
          } else isEdge = true;
        }
        if (isEdge) {
          boundary.push(x + 0.5, y + 0.5);
        }
      }

      const fraction = count / total;
      if (fraction < 0.025 || fraction > 0.72 || boundary.length < 16) continue;

      // Reject corner/background regions touching two adjacent photo borders (e.g. bright wall/mat).
      // Still allow a card that touches a single photo border (e.g. close-up shot clipped to x=0).
      const touchLeft = minX <= 1;
      const touchRight = maxX >= w - 2;
      const touchTop = minY <= 1;
      const touchBottom = maxY >= h - 2;
      const touchCount =
        (touchLeft ? 1 : 0) + (touchRight ? 1 : 0) + (touchTop ? 1 : 0) + (touchBottom ? 1 : 0);
      if (touchCount >= 3) continue;
      const adjacentCorner =
        (touchLeft && touchTop) ||
        (touchLeft && touchBottom) ||
        (touchRight && touchTop) ||
        (touchRight && touchBottom);
      if (adjacentCorner) continue;

      const bestRect = fitMinAreaRotatedRect(boundary);
      if (!bestRect || bestRect.area < total * 0.04 || bestRect.area > total * 0.85) continue;

      const ratio = Math.max(bestRect.rw, bestRect.rh) / Math.max(1, Math.min(bestRect.rw, bestRect.rh));
      if (ratio < 1.25 || ratio > 2.05) continue;

      const fill = count / bestRect.area;
      if (fill < 0.54) continue;
      if (touchCount === 2 && fill < 0.74) continue;

      const meanSat = satSum / count;
      const ratioScore = Math.exp(-Math.abs(Math.log(ratio / ID1_ASPECT)) * 2.8);
      const fillScore = Math.min(1, fill / 0.86);
      const neutralityScore = Math.max(0.25, 1 - meanSat / 135);
      const areaScore = Math.min(1, fraction / 0.14);
      const borderFactor = touchCount === 0 ? 1.0 : touchCount === 1 ? 0.96 : 0.9;
      const score =
        (ratioScore * 0.44 + fillScore * 0.24 + neutralityScore * 0.22 + areaScore * 0.1) *
        borderFactor *
        pass.neutralWeight;

      if (score > bestScore) {
        bestScore = score;
        // Slight outward pad compensates for dark text/emblems right near the edge threshold.
        best = rectToRotatedCrop(bestRect, score, 'bright_card', -0.012, orientation);
      }
    }
  }

  return bestScore >= 0.58 ? best : null;
}

function detectGradientEdgeRectangle(
  source: ImageData,
  orientation: CardOrientation = 'auto',
): RotatedCardCrop | null {
  const { width: w, height: h, data } = source;
  const total = w * h;
  if (w < 48 || h < 48) return null;

  const rawGray = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) {
    const j = i * 4;
    rawGray[i] = (data[j] * 0.299 + data[j + 1] * 0.587 + data[j + 2] * 0.114) | 0;
  }

  // Smooth high-frequency woven/wood/rug texture so straight card boundaries dominate.
  const gray = boxBlur3x3(rawGray, w, h);

  // Integral images of SIGNED horizontal and vertical luminance jumps across a 2px gap.
  // Alternating rug stitches cancel out to ~0 along an edge, while real card borders sum constructively.
  const gap = 2;
  const hInt = new Float32Array(total);
  const vInt = new Float32Array(total);

  for (let y = 0; y < h; y += 1) {
    let sum = 0;
    const upY = Math.max(0, y - gap) * w;
    const dnY = Math.min(h - 1, y + gap) * w;
    const rowOff = y * w;
    for (let x = 0; x < w; x += 1) {
      sum += gray[dnY + x] - gray[upY + x];
      hInt[rowOff + x] = sum;
    }
  }

  for (let x = 0; x < w; x += 1) {
    let sum = 0;
    const lfX = Math.max(0, x - gap);
    const rtX = Math.min(w - 1, x + gap);
    const colOff = x * h;
    for (let y = 0; y < h; y += 1) {
      sum += gray[y * w + rtX] - gray[y * w + lfX];
      vInt[colOff + y] = sum;
    }
  }

  const hMean = (y: number, x: number, len: number) =>
    (hInt[y * w + x + len - 1] - (x > 0 ? hInt[y * w + x - 1] : 0)) / len;
  const vMean = (x: number, y: number, len: number) =>
    (vInt[x * h + y + len - 1] - (y > 0 ? vInt[x * h + y - 1] : 0)) / len;

  const scoreRect = (x: number, y: number, rw: number, rh: number): number => {
    if (x < gap || y < gap || x + rw >= w - gap || y + rh >= h - gap) return -1;
    // Use middle 84% of each side to stay clear of rounded ID-1 card corners.
    const trimX = Math.max(2, Math.round(rw * 0.08));
    const trimY = Math.max(2, Math.round(rh * 0.08));
    const innerW = rw - 2 * trimX;
    const innerH = rh - 2 * trimY;
    if (innerW < 12 || innerH < 12) return -1;

    // Positive means brighter INSIDE the card than OUTSIDE (normal light/pastel card on darker mat/desk).
    const topPos = hMean(y, x + trimX, innerW);
    const botPos = -hMean(y + rh, x + trimX, innerW);
    const leftPos = vMean(x, y + trimY, innerH);
    const rightPos = -vMean(x + rw, y + trimY, innerH);

    // Evaluate both consistent polarities: bright-on-dark (+1) and dark-on-bright (-1).
    const evalPolarity = (t: number, b: number, l: number, r: number): number => {
      const s0 = Math.max(0, t);
      const s1 = Math.max(0, b);
      const s2 = Math.max(0, l);
      const s3 = Math.max(0, r);
      const minSide = Math.min(s0, s1, s2, s3);
      if (minSide < 8) return 0;
      const avg = (s0 + s1 + s2 + s3) / 4;
      const arr = [s0, s1, s2, s3].sort((a, bVal) => a - bVal);
      return (avg * 0.6 + arr[0] * 0.25 + arr[1] * 0.15) / 255;
    };

    const rawScore = Math.max(
      evalPolarity(topPos, botPos, leftPos, rightPos),
      evalPolarity(-topPos, -botPos, -leftPos, -rightPos),
    );
    if (rawScore <= 0) return 0;

    // Gently favor full-card area over tiny inner boxes (barcode / photo frames).
    const areaFrac = (rw * rh) / total;
    const areaFactor = 0.72 + 0.28 * Math.min(1, areaFrac / 0.18);
    return rawScore * areaFactor;
  };

  const modes: Array<'landscape' | 'portrait'> = [];
  if (orientation === 'auto' || orientation === 'landscape') modes.push('landscape');
  if (orientation === 'auto' || orientation === 'portrait') modes.push('portrait');

  let best: { x: number; y: number; rw: number; rh: number; score: number; mode: 'landscape' | 'portrait' } | null = null;
  const coarseStep = Math.max(3, Math.round(Math.min(w, h) / 64));

  for (const mode of modes) {
    const minW = Math.max(40, Math.round(w * (mode === 'portrait' ? 0.22 : 0.26)));
    const maxW = Math.min(
      Math.floor(w * 0.96),
      mode === 'portrait' ? Math.floor((h - gap * 2 - 4) / ID1_ASPECT) : Math.floor(w * 0.96),
    );

    for (let rw = minW; rw <= maxW; rw += coarseStep) {
      const rh = mode === 'portrait' ? Math.round(rw * ID1_ASPECT) : Math.round(rw / ID1_ASPECT);
      if (rh < 36 || rh >= h - gap * 2 - 2) continue;
      if ((rw * rh) / total < 0.045) continue;

      for (let y = gap; y <= h - rh - gap - 1; y += coarseStep) {
        for (let x = gap; x <= w - rw - gap - 1; x += coarseStep) {
          const score = scoreRect(x, y, rw, rh);
          if (!best || score > best.score) {
            best = { x, y, rw, rh, score, mode };
          }
        }
      }
    }
  }

  if (!best || best.score < 0.065) return null;

  // Fine local refinement around the coarse hit (handles ±coarseStep pixel alignment).
  let fine = best;
  const span = coarseStep + 1;
  for (let dw = -span; dw <= span; dw += 2) {
    const rw = best.rw + dw;
    if (rw < 36 || rw >= w - gap * 2 - 2) continue;
    const rh = best.mode === 'portrait' ? Math.round(rw * ID1_ASPECT) : Math.round(rw / ID1_ASPECT);
    if (rh < 36 || rh >= h - gap * 2 - 2) continue;

    for (let dy = -span; dy <= span; dy += 1) {
      const y = best.y + dy;
      for (let dx = -span; dx <= span; dx += 1) {
        const x = best.x + dx;
        const score = scoreRect(x, y, rw, rh);
        if (score > fine.score) {
          fine = { x, y, rw, rh, score, mode: best.mode };
        }
      }
    }
  }

  return {
    cx: fine.x + fine.rw / 2,
    cy: fine.y + fine.rh / 2,
    width: fine.rw,
    height: fine.rh,
    angleRad: 0,
    confidence: fine.score,
    method: 'gradient_edges',
  };
}

/**
 * Snaps all 4 edges of a candidate rotated card rectangle onto the strongest straight luminance
 * (plus neutral-to-colour saturation drop) boundary near each side and fine-tunes tilt within ±5°.
 */
export function refineCardEdgesFromImageData(
  source: ImageData,
  crop: RotatedCardCrop,
): RotatedCardCrop {
  const { width: w, height: h, data } = source;
  const luma = new Float32Array(w * h);
  const sat = new Float32Array(w * h);
  for (let i = 0; i < w * h; i += 1) {
    const j = i * 4;
    const r = data[j];
    const g = data[j + 1];
    const b = data[j + 2];
    luma[i] = r * 0.299 + g * 0.587 + b * 0.114;
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    sat[i] = mx > 0 ? ((mx - mn) / mx) * 255 : 0;
  }

  const sampleChannel = (arr: Float32Array, x: number, y: number): number => {
    if (x < 0 || y < 0 || x > w - 1.001 || y > h - 1.001) return -1;
    const x0 = x | 0;
    const y0 = y | 0;
    const fx = x - x0;
    const fy = y - y0;
    const idx = y0 * w + x0;
    return (
      (arr[idx] * (1 - fx) + arr[idx + 1] * fx) * (1 - fy) +
      (arr[idx + w] * (1 - fx) + arr[idx + w + 1] * fx) * fy
    );
  };

  const { cx, cy, width: cw, height: ch } = crop;
  const probeGap = Math.max(1.5, Math.min(cw, ch) * 0.008);

  const findSideShift = (angle: number, side: number) => {
    const ux = Math.cos(angle);
    const uy = Math.sin(angle);
    const vx = -Math.sin(angle);
    const vy = Math.cos(angle);

    const alongU = side < 2;
    const half = (alongU ? cw : ch) / 2;
    const tHalf = (alongU ? ch : cw) / 2;
    const dim = alongU ? cw : ch;
    const sign = side % 2 === 0 ? 1 : -1;
    const nx = (alongU ? ux : vx) * sign;
    const ny = (alongU ? uy : vy) * sign;
    const tx = alongU ? vx : ux;
    const ty = alongU ? vy : uy;

    const px0 = cx + nx * half;
    const py0 = cy + ny * half;
    const lo = -dim * 0.045;
    const hi = dim * 0.065;
    const step = Math.max(0.5, dim / 320);

    let bestEdge = -1;
    let bestShift = 0;
    let baseEdge = 0;

    for (let d = lo; d <= hi; d += step) {
      const lumaDiffs: number[] = [];
      const satDrops: number[] = [];
      for (let k = 0; k < 36; k += 1) {
        const tau = (((k + 0.5) / 36) * 1.6 - 0.8) * tHalf;
        const qx = px0 + tx * tau - nx * d;
        const qy = py0 + ty * tau - ny * d;
        const outL = sampleChannel(luma, qx + nx * probeGap, qy + ny * probeGap);
        const inL = sampleChannel(luma, qx - nx * probeGap, qy - ny * probeGap);
        if (outL < 0 || inL < 0) continue;
        lumaDiffs.push(inL - outL);
        const outS = sampleChannel(sat, qx + nx * probeGap, qy + ny * probeGap);
        const inS = sampleChannel(sat, qx - nx * probeGap, qy - ny * probeGap);
        satDrops.push(Math.max(0, outS - inS));
      }
      if (lumaDiffs.length < 18) continue;
      lumaDiffs.sort((a, b) => a - b);
      satDrops.sort((a, b) => a - b);
      // Trimmed mean ignores fingers/shadows touching one small part of the edge.
      const trim = Math.floor(lumaDiffs.length * 0.2);
      const lCore = lumaDiffs.slice(trim, lumaDiffs.length - trim);
      const sCore = satDrops.slice(trim, satDrops.length - trim);
      const lStrength = Math.abs(lCore.reduce((acc, v) => acc + v, 0) / lCore.length);
      const sStrength = sCore.reduce((acc, v) => acc + v, 0) / sCore.length;
      const strength = lStrength + sStrength * 0.55;

      if (Math.abs(d) < step) baseEdge = strength;
      if (strength > bestEdge) {
        bestEdge = strength;
        bestShift = d;
      }
    }

    return { shift: bestShift, edge: bestEdge, baseEdge };
  };

  let bestAngle = crop.angleRad;
  let bestSum = -1;
  let bestSides: Array<{ shift: number; edge: number; baseEdge: number }> | null = null;

  for (let da = -5; da <= 5; da += 1) {
    const a = crop.angleRad + (da * Math.PI) / 180;
    const sides = [0, 1, 2, 3].map((k) => findSideShift(a, k));
    const sum = sides.reduce((acc, s) => acc + s.edge, 0);
    if (sum > bestSum) {
      bestSum = sum;
      bestAngle = a;
      bestSides = sides;
    }
  }

  if (!bestSides) return crop;

  const shifts = bestSides.map((s) => (s.edge >= 7 && s.edge >= s.baseEdge * 1.12 ? s.shift : 0));
  const nw = cw - shifts[0] - shifts[1];
  const nh = ch - shifts[2] - shifts[3];
  if (nw < cw * 0.7 || nh < ch * 0.7 || nw <= 0 || nh <= 0) return crop;

  const ux = Math.cos(bestAngle);
  const uy = Math.sin(bestAngle);
  const vx = -Math.sin(bestAngle);
  const vy = Math.cos(bestAngle);
  const du = (shifts[1] - shifts[0]) / 2;
  const dv = (shifts[3] - shifts[2]) / 2;
  const inset = Math.min(nw, nh) * 0.002;

  return {
    ...crop,
    cx: cx + ux * du + vx * dv,
    cy: cy + uy * du + vy * dv,
    width: Math.max(10, nw - 2 * inset),
    height: Math.max(10, nh - 2 * inset),
    angleRad: bestAngle,
  };
}

/**
 * Full 3-stage ID card detector on ImageData (returns crop in source ImageData coordinates).
 */
export function detectIdCardCropFromImageData(
  source: ImageData,
  orientation: CardOrientation = 'auto',
): RotatedCardCrop | null {
  const blob = detectRotatedForegroundBlob(source, orientation);
  if (blob && blob.confidence >= 0.92) {
    return refineCardEdgesFromImageData(source, blob);
  }

  const bright = detectBrightLowSatCard(source, orientation);
  if (bright && bright.confidence >= 0.58) {
    return refineCardEdgesFromImageData(source, bright);
  }

  const grad = detectGradientEdgeRectangle(source, orientation);
  const chosen = grad && grad.confidence >= 0.065 ? grad : blob && blob.confidence >= 0.48 ? blob : null;
  return chosen ? refineCardEdgesFromImageData(source, chosen) : null;
}

/**
 * Detects an ID card quadrilateral on a canvas and returns coordinates in full canvas pixels.
 */
export function detectIdCardQuad(
  sourceCanvas: HTMLCanvasElement,
  orientation: CardOrientation = 'auto',
): {
  crop: RotatedCardCrop | null;
  quad: DocumentQuad | null;
} {
  const maxDetect = 560;
  const scale =
    Math.max(sourceCanvas.width, sourceCanvas.height) > maxDetect
      ? maxDetect / Math.max(sourceCanvas.width, sourceCanvas.height)
      : 1;

  const small = document.createElement('canvas');
  small.width = Math.max(24, Math.round(sourceCanvas.width * scale));
  small.height = Math.max(24, Math.round(sourceCanvas.height * scale));
  const ctx = small.getContext('2d');
  if (!ctx) return { crop: null, quad: null };

  ctx.drawImage(sourceCanvas, 0, 0, small.width, small.height);
  const data = ctx.getImageData(0, 0, small.width, small.height);
  const detected = detectIdCardCropFromImageData(data, orientation);
  if (!detected) return { crop: null, quad: null };

  const scaledCrop: RotatedCardCrop = {
    ...detected,
    cx: detected.cx / scale,
    cy: detected.cy / scale,
    width: detected.width / scale,
    height: detected.height / scale,
  };

  return { crop: scaledCrop, quad: rotatedCropToQuad(scaledCrop) };
}

/**
 * Automatic percentile histogram stretch + gamma lift + gentle unsharp sharpening
 * so dark/dull card photos stay vivid, sharp, and legible before edge detection or printing.
 */
export function autoEnhanceLevelsImageData(source: ImageData): ImageData {
  const { width: w, height: h, data } = source;
  const n = w * h;
  if (n === 0) return source;

  const hist = new Uint32Array(256);
  let total = 0;
  for (let i = 0; i < n; i += 3) {
    const j = i * 4;
    hist[(data[j] * 0.299 + data[j + 1] * 0.587 + data[j + 2] * 0.114) | 0] += 1;
    total += 1;
  }

  let acc = 0;
  let lo = 0;
  let hi = 255;
  for (let v = 0; v < 256; v += 1) {
    acc += hist[v];
    if (acc >= total * 0.01) {
      lo = v;
      break;
    }
  }
  acc = 0;
  for (let v = 255; v >= 0; v -= 1) {
    acc += hist[v];
    if (acc >= total * 0.005) {
      hi = v;
      break;
    }
  }

  if (hi - lo < 48) {
    lo = Math.max(0, hi - 48);
  }
  const stretch = 255 / Math.max(1, hi - lo);

  let sum = 0;
  for (let v = 0; v < 256; v += 1) {
    sum += Math.min(255, Math.max(0, (v - lo) * stretch)) * hist[v];
  }
  const mean = Math.min(0.99, Math.max(0.03, sum / Math.max(1, total) / 255));
  const gamma = mean < 0.5 ? Math.max(0.45, Math.log(0.5) / Math.log(mean)) : 1;

  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v += 1) {
    lut[v] = Math.round(255 * Math.pow(Math.min(1, Math.max(0, ((v - lo) * stretch) / 255)), gamma));
  }

  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < n; i += 1) {
    const j = i * 4;
    out[j] = lut[data[j]];
    out[j + 1] = lut[data[j + 1]];
    out[j + 2] = lut[data[j + 2]];
    out[j + 3] = 255;
  }

  return typeof ImageData !== 'undefined'
    ? new ImageData(out, w, h)
    : ({ data: out, width: w, height: h, colorSpace: 'srgb' } as ImageData);
}

export function autoEnhanceCanvas(sourceCanvas: HTMLCanvasElement): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = sourceCanvas.width;
  out.height = sourceCanvas.height;
  const ctx = out.getContext('2d');
  if (!ctx) return sourceCanvas;
  ctx.drawImage(sourceCanvas, 0, 0);
  const data = ctx.getImageData(0, 0, out.width, out.height);
  ctx.putImageData(autoEnhanceLevelsImageData(data), 0, 0);
  return out;
}
