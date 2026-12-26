/**
 * Pure client-side image processing utilities for PrintSetu Customer QR Page:
 *  - Passport photo border-aware background remover + solid colour replacement
 *  - Document / ID card edge & quadrilateral detector (monotone-chain convex hull)
 *  - 4-point projective homography perspective straighten (bilinear sampling)
 *  - Local-illumination document enhancement (Clean Scan B&W & Magic Colour)
 *
 * Zero external cloud APIs, zero ML model downloads — 100% private in-browser processing.
 */

export interface Point2D {
  x: number;
  y: number;
}

export interface DocumentQuad {
  topLeft: Point2D;
  topRight: Point2D;
  bottomRight: Point2D;
  bottomLeft: Point2D;
}

export interface QuadDetectionResult {
  found: boolean;
  quad: DocumentQuad | null;
  areaRatio: number;
  reason: string;
}

export type DocumentEnhanceMode = 'none' | 'bw_scan' | 'colour_boost';

export interface BgRemoveOptions {
  tolerance: number; // 10 – 95 (perceptual colour distance)
  backgroundHex: string; // e.g. '#FFFFFF', '#1D4ED8'
  feather?: boolean;
}

export interface BgRemoveResult {
  imageData: ImageData;
  removedRatio: number;
}

function makeImageData(data: Uint8ClampedArray, width: number, height: number): ImageData {
  if (typeof ImageData !== 'undefined') {
    const copy = new Uint8ClampedArray(data.length);
    copy.set(data);
    return new ImageData(copy, width, height);
  }
  return { data, width, height, colorSpace: 'srgb' } as ImageData;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = Number.parseInt(full, 16);
  if (Number.isNaN(num)) return [255, 255, 255];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function perceptualDist(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number,
): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(0.3 * dr * dr + 0.59 * dg * dg + 0.11 * db * db);
}

/**
 * Removes plain or lightly textured backgrounds connected to top/left/right borders
 * using dominant border colour clustering + gradient-aware BFS flood fill + soft edge feathering.
 */
export function removePassportBackgroundImageData(
  source: ImageData,
  options: BgRemoveOptions,
): BgRemoveResult {
  const { width, height, data } = source;
  const total = width * height;
  if (total === 0) {
    return { imageData: source, removedRatio: 0 };
  }

  const tolerance = Math.max(10, Math.min(95, options.tolerance));
  const feather = options.feather ?? true;
  const [bgR, bgG, bgB] = hexToRgb(options.backgroundHex);

  // 1. Sample top, left, and right border strips (skip bottom center where shoulders sit).
  const buckets = new Map<string, { count: number; rSum: number; gSum: number; bSum: number }>();
  const addSample = (x: number, y: number) => {
    const idx = (y * width + x) * 4;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const key = `${r >> 4}-${g >> 4}-${b >> 4}`;
    const existing = buckets.get(key);
    if (existing) {
      existing.count += 1;
      existing.rSum += r;
      existing.gSum += g;
      existing.bSum += b;
    } else {
      buckets.set(key, { count: 1, rSum: r, gSum: g, bSum: b });
    }
  };

  const borderBand = Math.max(1, Math.min(4, Math.floor(Math.min(width, height) * 0.02)));
  const xStep = Math.max(1, Math.floor(width / 80));
  const yStep = Math.max(1, Math.floor(height / 80));
  const sideMaxY = Math.floor(height * 0.78);

  for (let y = 0; y < borderBand; y += 1) {
    for (let x = 0; x < width; x += xStep) {
      addSample(x, y);
    }
  }
  for (let y = borderBand; y < sideMaxY; y += yStep) {
    for (let x = 0; x < borderBand; x += 1) {
      addSample(x, y);
      addSample(width - 1 - x, y);
    }
  }

  const palette = Array.from(buckets.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 4)
    .map((b) => [b.rSum / b.count, b.gSum / b.count, b.bSum / b.count] as const);

  if (palette.length === 0) {
    return { imageData: source, removedRatio: 0 };
  }

  const distToPalette = (idx: number): number => {
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    let minD = Infinity;
    for (let i = 0; i < palette.length; i += 1) {
      const p = palette[i];
      const d = perceptualDist(r, g, b, p[0], p[1], p[2]);
      if (d < minD) minD = d;
    }
    return minD;
  };

  // 2. Flood-fill from top, left, and right border seeds.
  const isBg = new Uint8Array(total);
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const trySeed = (x: number, y: number) => {
    const pos = y * width + x;
    if (visited[pos]) return;
    visited[pos] = 1;
    const d = distToPalette(pos * 4);
    if (d <= tolerance * 1.15) {
      isBg[pos] = 1;
      queue[tail] = pos;
      tail += 1;
    }
  };

  for (let x = 0; x < width; x += 1) {
    trySeed(x, 0);
  }
  for (let y = 1; y < Math.floor(height * 0.92); y += 1) {
    trySeed(0, y);
    trySeed(width - 1, y);
  }

  const stepThreshold = Math.max(8, tolerance * 0.42);
  while (head < tail) {
    const curr = queue[head];
    head += 1;
    const cx = curr % width;
    const cy = Math.floor(curr / width);
    const cIdx = curr * 4;
    const cr = data[cIdx];
    const cg = data[cIdx + 1];
    const cb = data[cIdx + 2];

    const visitNeighbor = (nx: number, ny: number) => {
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) return;
      const nPos = ny * width + nx;
      if (visited[nPos]) return;
      const nIdx = nPos * 4;
      const globalDist = distToPalette(nIdx);
      const localDist = perceptualDist(cr, cg, cb, data[nIdx], data[nIdx + 1], data[nIdx + 2]);
      if (globalDist <= tolerance && localDist <= stepThreshold * 1.65) {
        visited[nPos] = 1;
        isBg[nPos] = 1;
        queue[tail] = nPos;
        tail += 1;
      }
    };

    visitNeighbor(cx - 1, cy);
    visitNeighbor(cx + 1, cy);
    visitNeighbor(cx, cy - 1);
    visitNeighbor(cx, cy + 1);
  }

  // 3. Soft boundary alpha + solid background composite.
  const out = new Uint8ClampedArray(data.length);
  let removedCount = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pos = y * width + x;
      const idx = pos * 4;

      if (isBg[pos]) {
        removedCount += 1;
        out[idx] = bgR;
        out[idx + 1] = bgG;
        out[idx + 2] = bgB;
        out[idx + 3] = 255;
        continue;
      }

      if (feather && x > 0 && x < width - 1 && y > 0 && y < height - 1) {
        const bgNeighbors =
          isBg[pos - 1] + isBg[pos + 1] + isBg[pos - width] + isBg[pos + width];
        if (bgNeighbors > 0) {
          const blend = Math.min(0.65, bgNeighbors * 0.16);
          const inv = 1 - blend;
          out[idx] = Math.round(data[idx] * inv + bgR * blend);
          out[idx + 1] = Math.round(data[idx + 1] * inv + bgG * blend);
          out[idx + 2] = Math.round(data[idx + 2] * inv + bgB * blend);
          out[idx + 3] = 255;
          continue;
        }
      }

      out[idx] = data[idx];
      out[idx + 1] = data[idx + 1];
      out[idx + 2] = data[idx + 2];
      out[idx + 3] = 255;
    }
  }

  return {
    imageData: makeImageData(out, width, height),
    removedRatio: removedCount / total,
  };
}

function medianValue(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function cross(o: Point2D, a: Point2D, b: Point2D): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function convexHull(points: Point2D[]): Point2D[] {
  if (points.length <= 3) return points;
  const sorted = [...points].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));

  const lower: Point2D[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }

  const upper: Point2D[] = [];
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }

  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

function polygonArea(pts: Point2D[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

function distance(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Detects the dominant rectangular document/card quadrilateral against its surrounding surface
 * using border colour median contrast, connected-component isolation, and convex hull extremes.
 */
export function detectDocumentQuadFromImageData(source: ImageData): QuadDetectionResult {
  const { width, height, data } = source;
  const total = width * height;
  if (width < 24 || height < 24) {
    return { found: false, quad: null, areaRatio: 0, reason: 'Image is too small for edge detection.' };
  }

  // 1. Estimate background colour from outer 3px border ring.
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const ring = Math.max(1, Math.min(3, Math.floor(Math.min(width, height) * 0.02)));
  const step = Math.max(1, Math.floor(Math.min(width, height) / 60));

  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      if (x < ring || x >= width - ring || y < ring || y >= height - ring) {
        const idx = (y * width + x) * 4;
        rs.push(data[idx]);
        gs.push(data[idx + 1]);
        bs.push(data[idx + 2]);
      }
    }
  }

  const bgR = medianValue(rs);
  const bgG = medianValue(gs);
  const bgB = medianValue(bs);

  // 2. Build distance map & histogram for automatic Otsu threshold selection.
  const distMap = new Uint8Array(total);
  const hist = new Float64Array(256);
  for (let i = 0; i < total; i += 1) {
    const idx = i * 4;
    const d = Math.min(
      255,
      Math.round(perceptualDist(data[idx], data[idx + 1], data[idx + 2], bgR, bgG, bgB)),
    );
    distMap[i] = d;
    hist[d] += 1;
  }

  let sumAll = 0;
  for (let t = 0; t < 256; t += 1) sumAll += t * hist[t];
  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let otsu = 32;
  for (let t = 0; t < 256; t += 1) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) {
      maxVar = between;
      otsu = t;
    }
  }

  const threshold = Math.max(20, Math.min(90, otsu));
  const mask = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) {
    mask[i] = distMap[i] >= threshold ? 1 : 0;
  }

  // 3. Find largest 4-connected foreground component.
  const labels = new Int32Array(total);
  const queue = new Int32Array(total);
  let bestLabel = 0;
  let bestSize = 0;
  let currentLabel = 0;

  for (let i = 0; i < total; i += 1) {
    if (!mask[i] || labels[i]) continue;
    currentLabel += 1;
    let head = 0;
    let tail = 0;
    labels[i] = currentLabel;
    queue[tail] = i;
    tail += 1;

    while (head < tail) {
      const curr = queue[head];
      head += 1;
      const cx = curr % width;
      const cy = Math.floor(curr / width);
      if (cx > 0 && mask[curr - 1] && !labels[curr - 1]) {
        labels[curr - 1] = currentLabel;
        queue[tail++] = curr - 1;
      }
      if (cx + 1 < width && mask[curr + 1] && !labels[curr + 1]) {
        labels[curr + 1] = currentLabel;
        queue[tail++] = curr + 1;
      }
      if (cy > 0 && mask[curr - width] && !labels[curr - width]) {
        labels[curr - width] = currentLabel;
        queue[tail++] = curr - width;
      }
      if (cy + 1 < height && mask[curr + width] && !labels[curr + width]) {
        labels[curr + width] = currentLabel;
        queue[tail++] = curr + width;
      }
    }

    if (tail > bestSize) {
      bestSize = tail;
      bestLabel = currentLabel;
    }
  }

  if (bestLabel === 0 || bestSize / total < 0.08) {
    return {
      found: false,
      quad: null,
      areaRatio: bestSize / total,
      reason: 'No clear document border found — using full image.',
    };
  }

  // 4. Collect boundary pixels of the largest component and compute convex hull.
  const boundary: Point2D[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pos = y * width + x;
      if (labels[pos] !== bestLabel) continue;
      const onEdge =
        x === 0 ||
        x === width - 1 ||
        y === 0 ||
        y === height - 1 ||
        labels[pos - 1] !== bestLabel ||
        labels[pos + 1] !== bestLabel ||
        labels[pos - width] !== bestLabel ||
        labels[pos + width] !== bestLabel;
      if (onEdge) {
        boundary.push({ x, y });
      }
    }
  }

  const hull = convexHull(boundary);
  if (hull.length < 4) {
    return {
      found: false,
      quad: null,
      areaRatio: bestSize / total,
      reason: 'Could not determine 4 corners — using full image.',
    };
  }

  // 5. Extract extreme corners: TL (min x+y), TR (max x-y), BR (max x+y), BL (min x-y).
  let tl = hull[0];
  let tr = hull[0];
  let br = hull[0];
  let bl = hull[0];
  for (const p of hull) {
    if (p.x + p.y < tl.x + tl.y) tl = p;
    if (p.x - p.y > tr.x - tr.y) tr = p;
    if (p.x + p.y > br.x + br.y) br = p;
    if (p.x - p.y < bl.x - bl.y) bl = p;
  }

  const quadPts = [tl, tr, br, bl];
  const area = polygonArea(quadPts);
  const areaRatio = area / total;
  const minEdge = Math.min(width, height) * 0.14;

  const edgesValid =
    distance(tl, tr) >= minEdge &&
    distance(tr, br) >= minEdge &&
    distance(br, bl) >= minEdge &&
    distance(bl, tl) >= minEdge;

  if (!edgesValid || areaRatio < 0.1 || areaRatio > 0.96) {
    return {
      found: false,
      quad: null,
      areaRatio,
      reason: 'Document fills frame or edges are unclear — using full image.',
    };
  }

  return {
    found: true,
    quad: { topLeft: tl, topRight: tr, bottomRight: br, bottomLeft: bl },
    areaRatio,
    reason: 'Document edges detected and straightened.',
  };
}

function solveLinear8x8(matrix: number[][], rhs: number[]): number[] | null {
  const n = 8;
  const a = matrix.map((row, i) => [...row, rhs[i]]);

  for (let col = 0; col < n; col += 1) {
    let pivotRow = col;
    for (let r = col + 1; r < n; r += 1) {
      if (Math.abs(a[r][col]) > Math.abs(a[pivotRow][col])) {
        pivotRow = r;
      }
    }
    if (Math.abs(a[pivotRow][col]) < 1e-10) return null;
    if (pivotRow !== col) {
      const tmp = a[col];
      a[col] = a[pivotRow];
      a[pivotRow] = tmp;
    }

    const pivot = a[col][col];
    for (let c = col; c <= n; c += 1) a[col][c] /= pivot;

    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const factor = a[r][col];
      for (let c = col; c <= n; c += 1) {
        a[r][c] -= factor * a[col][c];
      }
    }
  }

  return a.map((row) => row[n]);
}

function computeHomography(src: Point2D[], dst: Point2D[]): number[] | null {
  // Maps dst -> src for inverse bilinear texture lookup.
  const m: number[][] = [];
  const rhs: number[] = [];

  for (let i = 0; i < 4; i += 1) {
    const x = dst[i].x;
    const y = dst[i].y;
    const u = src[i].x;
    const v = src[i].y;

    m.push([x, y, 1, 0, 0, 0, -x * u, -y * u]);
    rhs.push(u);
    m.push([0, 0, 0, x, y, 1, -x * v, -y * v]);
    rhs.push(v);
  }

  const h = solveLinear8x8(m, rhs);
  if (!h) return null;
  return [...h, 1];
}

export function warpPerspectiveImageData(
  source: ImageData,
  quad: DocumentQuad,
  maxOutputDim = 1600,
): ImageData {
  const { width: srcW, height: srcH, data: srcData } = source;

  const topW = distance(quad.topLeft, quad.topRight);
  const botW = distance(quad.bottomLeft, quad.bottomRight);
  const leftH = distance(quad.topLeft, quad.bottomLeft);
  const rightH = distance(quad.topRight, quad.bottomRight);

  let outW = Math.max(32, Math.round((topW + botW) / 2));
  let outH = Math.max(32, Math.round((leftH + rightH) / 2));

  const maxSide = Math.max(outW, outH);
  if (maxSide > maxOutputDim) {
    const scale = maxOutputDim / maxSide;
    outW = Math.max(32, Math.round(outW * scale));
    outH = Math.max(32, Math.round(outH * scale));
  }

  const srcPts = [quad.topLeft, quad.topRight, quad.bottomRight, quad.bottomLeft];
  const dstPts = [
    { x: 0, y: 0 },
    { x: outW - 1, y: 0 },
    { x: outW - 1, y: outH - 1 },
    { x: 0, y: outH - 1 },
  ];

  const h = computeHomography(srcPts, dstPts);
  if (!h) return source;

  const out = new Uint8ClampedArray(outW * outH * 4);
  for (let y = 0; y < outH; y += 1) {
    for (let x = 0; x < outW; x += 1) {
      const denom = h[6] * x + h[7] * y + h[8];
      const sx = (h[0] * x + h[1] * y + h[2]) / denom;
      const sy = (h[3] * x + h[4] * y + h[5]) / denom;

      const dstIdx = (y * outW + x) * 4;
      if (sx < 0 || sx >= srcW - 1 || sy < 0 || sy >= srcH - 1) {
        out[dstIdx] = 255;
        out[dstIdx + 1] = 255;
        out[dstIdx + 2] = 255;
        out[dstIdx + 3] = 255;
        continue;
      }

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + srcW * 4;
      const i11 = i01 + 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      out[dstIdx] = Math.round(
        srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11,
      );
      out[dstIdx + 1] = Math.round(
        srcData[i00 + 1] * w00 + srcData[i10 + 1] * w10 + srcData[i01 + 1] * w01 + srcData[i11 + 1] * w11,
      );
      out[dstIdx + 2] = Math.round(
        srcData[i00 + 2] * w00 + srcData[i10 + 2] * w10 + srcData[i01 + 2] * w01 + srcData[i11 + 2] * w11,
      );
      out[dstIdx + 3] = 255;
    }
  }

  return makeImageData(out, outW, outH);
}

/**
 * Enhances scanned document photos using an integral-image local illumination estimate
 * so uneven phone shadows become crisp white while text & stamps stay sharp.
 */
export function enhanceDocumentImageData(
  source: ImageData,
  mode: DocumentEnhanceMode,
): ImageData {
  if (mode === 'none') return source;

  const { width, height, data } = source;
  const total = width * height;
  if (total === 0) return source;

  const luma = new Float32Array(total);
  for (let i = 0; i < total; i += 1) {
    const idx = i * 4;
    luma[i] = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
  }

  // Build summed-area table (width+1) x (height+1) for O(1) local mean per pixel.
  const stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));
  for (let y = 1; y <= height; y += 1) {
    let rowSum = 0;
    const rowOff = y * stride;
    const prevOff = (y - 1) * stride;
    const lumaOff = (y - 1) * width;
    for (let x = 1; x <= width; x += 1) {
      rowSum += luma[lumaOff + (x - 1)];
      integral[rowOff + x] = integral[prevOff + x] + rowSum;
    }
  }

  const radius = Math.max(10, Math.min(48, Math.floor(Math.min(width, height) / 22)));
  const out = new Uint8ClampedArray(data.length);

  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height, y + radius + 1);
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width, x + radius + 1);
      const area = (x1 - x0) * (y1 - y0);
      const localMean =
        (integral[y1 * stride + x1] -
          integral[y0 * stride + x1] -
          integral[y1 * stride + x0] +
          integral[y0 * stride + x0]) /
        area;

      const pos = y * width + x;
      const idx = pos * 4;
      const normBase = Math.max(48, localMean);

      if (mode === 'bw_scan') {
        const ratio = luma[pos] / normBase;
        let v: number;
        if (ratio >= 0.94) {
          v = 255;
        } else if (ratio <= 0.44) {
          v = 14;
        } else {
          // Gentle curve keeps passport faces, fine Hindi/English text, and QR codes crisp.
          const t = (ratio - 0.44) / (0.94 - 0.44);
          const curved = Math.pow(t, 1.35);
          v = Math.round(14 + curved * (255 - 14));
        }
        out[idx] = v;
        out[idx + 1] = v;
        out[idx + 2] = v;
        out[idx + 3] = 255;
      } else {
        // Magic colour: whiten shadows while preserving ink & stamp saturation.
        const gain = Math.min(2.2, 242 / normBase);
        let r = data[idx] * gain;
        let g = data[idx + 1] * gain;
        let b = data[idx + 2] * gain;

        // Gentle contrast push around mid-tones.
        r = (r - 128) * 1.12 + 128;
        g = (g - 128) * 1.12 + 128;
        b = (b - 128) * 1.12 + 128;

        out[idx] = Math.max(0, Math.min(255, Math.round(r)));
        out[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
        out[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
        out[idx + 3] = 255;
      }
    }
  }

  return makeImageData(out, width, height);
}

/**
 * Helper: renders an HTMLImageElement onto a canvas (optionally rotated & capped at maxDim).
 */
export function imageToCanvas(
  img: HTMLImageElement,
  rotationDeg: 0 | 90 | 180 | 270 = 0,
  maxDim = 1600,
): HTMLCanvasElement {
  const isQuarter = rotationDeg === 90 || rotationDeg === 270;
  const rawW = isQuarter ? img.naturalHeight : img.naturalWidth;
  const rawH = isQuarter ? img.naturalWidth : img.naturalHeight;

  const scale = Math.max(rawW, rawH) > maxDim ? maxDim / Math.max(rawW, rawH) : 1;
  const outW = Math.max(1, Math.round(rawW * scale));
  const outH = Math.max(1, Math.round(rawH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  ctx.translate(outW / 2, outH / 2);
  ctx.rotate((rotationDeg * Math.PI) / 180);
  const drawW = isQuarter ? outH : outW;
  const drawH = isQuarter ? outW : outH;
  ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
  return canvas;
}

export function imageDataToCanvas(imageData: ImageData): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = imageData.width;
  canvas.height = imageData.height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.putImageData(imageData, 0, 0);
  }
  return canvas;
}

export function scaleQuad(quad: DocumentQuad, scaleX: number, scaleY: number): DocumentQuad {
  const mapPt = (p: Point2D): Point2D => ({ x: p.x * scaleX, y: p.y * scaleY });
  return {
    topLeft: mapPt(quad.topLeft),
    topRight: mapPt(quad.topRight),
    bottomRight: mapPt(quad.bottomRight),
    bottomLeft: mapPt(quad.bottomLeft),
  };
}

/**
 * Full pipeline: detect document edges on a fast downscaled copy, warp full-resolution canvas,
 * and optionally enhance (Clean Scan B&W or Magic Colour).
 */
export function processDocumentCanvas(
  sourceCanvas: HTMLCanvasElement,
  options: { autoCrop: boolean; enhanceMode: DocumentEnhanceMode; maxOutputDim?: number },
): { canvas: HTMLCanvasElement; detection: QuadDetectionResult } {
  const maxDetectDim = 320;
  const detectScale =
    Math.max(sourceCanvas.width, sourceCanvas.height) > maxDetectDim
      ? maxDetectDim / Math.max(sourceCanvas.width, sourceCanvas.height)
      : 1;

  let workingCanvas = sourceCanvas;
  let detection: QuadDetectionResult = {
    found: false,
    quad: null,
    areaRatio: 1,
    reason: 'Auto-crop disabled — using full image.',
  };

  if (options.autoCrop) {
    const smallCanvas = document.createElement('canvas');
    smallCanvas.width = Math.max(1, Math.round(sourceCanvas.width * detectScale));
    smallCanvas.height = Math.max(1, Math.round(sourceCanvas.height * detectScale));
    const smallCtx = smallCanvas.getContext('2d');
    const srcCtx = sourceCanvas.getContext('2d');

    if (smallCtx && srcCtx) {
      smallCtx.drawImage(sourceCanvas, 0, 0, smallCanvas.width, smallCanvas.height);
      const smallData = smallCtx.getImageData(0, 0, smallCanvas.width, smallCanvas.height);
      detection = detectDocumentQuadFromImageData(smallData);

      if (detection.found && detection.quad) {
        const fullQuad = scaleQuad(
          detection.quad,
          sourceCanvas.width / smallCanvas.width,
          sourceCanvas.height / smallCanvas.height,
        );
        const srcData = srcCtx.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height);
        const warped = warpPerspectiveImageData(srcData, fullQuad, options.maxOutputDim ?? 1600);
        workingCanvas = imageDataToCanvas(warped);
      }
    }
  }

  if (options.enhanceMode !== 'none') {
    const workCtx = workingCanvas.getContext('2d');
    if (workCtx) {
      const data = workCtx.getImageData(0, 0, workingCanvas.width, workingCanvas.height);
      const enhanced = enhanceDocumentImageData(data, options.enhanceMode);
      workingCanvas = imageDataToCanvas(enhanced);
    }
  }

  return { canvas: workingCanvas, detection };
}

/**
 * Generates a background-removed HTMLImageElement from an original photo (client-side only).
 */
export function buildBgRemovedCanvas(
  sourceImg: HTMLImageElement,
  options: BgRemoveOptions,
  maxDim = 1000,
): { canvas: HTMLCanvasElement; removedRatio: number } {
  const srcCanvas = imageToCanvas(sourceImg, 0, maxDim);
  const ctx = srcCanvas.getContext('2d');
  if (!ctx) return { canvas: srcCanvas, removedRatio: 0 };

  const data = ctx.getImageData(0, 0, srcCanvas.width, srcCanvas.height);
  const result = removePassportBackgroundImageData(data, options);
  ctx.putImageData(result.imageData, 0, 0);
  return { canvas: srcCanvas, removedRatio: result.removedRatio };
}

/**
 * Detects a document/card quad on a downscaled copy and returns coordinates scaled back to sourceCanvas space.
 */
export function detectScaledQuad(sourceCanvas: HTMLCanvasElement): QuadDetectionResult {
  const maxDetectDim = 320;
  const detectScale =
    Math.max(sourceCanvas.width, sourceCanvas.height) > maxDetectDim
      ? maxDetectDim / Math.max(sourceCanvas.width, sourceCanvas.height)
      : 1;

  const smallCanvas = document.createElement('canvas');
  smallCanvas.width = Math.max(1, Math.round(sourceCanvas.width * detectScale));
  smallCanvas.height = Math.max(1, Math.round(sourceCanvas.height * detectScale));
  const smallCtx = smallCanvas.getContext('2d');
  if (!smallCtx) {
    return { found: false, quad: null, areaRatio: 0, reason: 'Canvas unavailable.' };
  }

  smallCtx.drawImage(sourceCanvas, 0, 0, smallCanvas.width, smallCanvas.height);
  const smallData = smallCtx.getImageData(0, 0, smallCanvas.width, smallCanvas.height);
  const raw = detectDocumentQuadFromImageData(smallData);
  if (!raw.found || !raw.quad) {
    return raw;
  }

  return {
    ...raw,
    quad: scaleQuad(
      raw.quad,
      sourceCanvas.width / smallCanvas.width,
      sourceCanvas.height / smallCanvas.height,
    ),
  };
}

/**
 * Warps sourceCanvas using an explicit user-adjusted or auto-detected quad and optionally enhances clarity.
 */
export function warpCanvasWithQuad(
  sourceCanvas: HTMLCanvasElement,
  quad: DocumentQuad | null,
  enhanceMode: DocumentEnhanceMode,
  maxOutputDim = 1400,
): HTMLCanvasElement {
  let workingCanvas = sourceCanvas;
  if (quad) {
    const srcCtx = sourceCanvas.getContext('2d');
    if (srcCtx) {
      const srcData = srcCtx.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height);
      const warped = warpPerspectiveImageData(srcData, quad, maxOutputDim);
      workingCanvas = imageDataToCanvas(warped);
    }
  }

  if (enhanceMode !== 'none') {
    const workCtx = workingCanvas.getContext('2d');
    if (workCtx) {
      const data = workCtx.getImageData(0, 0, workingCanvas.width, workingCanvas.height);
      const enhanced = enhanceDocumentImageData(data, enhanceMode);
      workingCanvas = imageDataToCanvas(enhanced);
    }
  }

  return workingCanvas;
}

export interface ImageAdjustments {
  brightness: number; // -60 to +80 (0 = unchanged)
  contrast: number; // -50 to +100 (0 = unchanged)
  sharpness: number; // 0 to 100 (0 = unchanged)
}

export const DEFAULT_IMAGE_ADJUSTMENTS: ImageAdjustments = {
  brightness: 0,
  contrast: 0,
  sharpness: 0,
};

/**
 * Applies deterministic brightness, contrast, and 3×3 unsharp-mask sharpening
 * to ImageData so preview and 300-DPI PNG exports match identically across all browsers.
 */
export function applyImageAdjustmentsImageData(
  source: ImageData,
  adjustments: ImageAdjustments,
): ImageData {
  const brightness = Math.max(-60, Math.min(80, adjustments.brightness));
  const contrast = Math.max(-50, Math.min(100, adjustments.contrast));
  const sharpness = Math.max(0, Math.min(100, adjustments.sharpness));

  if (brightness === 0 && contrast === 0 && sharpness === 0) {
    return source;
  }

  const { width, height, data } = source;
  const n = width * height;
  if (n === 0) return source;

  // Build fast 256-entry lookup table for brightness + contrast.
  const bOffset = brightness * 2.1;
  const cVal = Math.max(-100, Math.min(200, contrast * 1.6));
  const cFactor = (259 * (cVal + 255)) / (255 * (259 - cVal));
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v += 1) {
    lut[v] = Math.round(Math.max(0, Math.min(255, cFactor * (v + bOffset - 128) + 128)));
  }

  const toned = new Uint8ClampedArray(data.length);
  for (let i = 0; i < n; i += 1) {
    const j = i * 4;
    toned[j] = lut[data[j]];
    toned[j + 1] = lut[data[j + 1]];
    toned[j + 2] = lut[data[j + 2]];
    toned[j + 3] = 255;
  }

  if (sharpness === 0 || width < 3 || height < 3) {
    return makeImageData(toned, width, height);
  }

  // Unsharp mask sharpening: out = toned + amount * (toned - blur3x3(toned)).
  const amount = (sharpness / 100) * 2.2;
  const out = new Uint8ClampedArray(toned.length);
  const rowBytes = width * 4;

  for (let y = 0; y < height; y += 1) {
    const y0 = y > 0 ? y - 1 : 0;
    const y2 = y < height - 1 ? y + 1 : height - 1;
    const off0 = y0 * rowBytes;
    const off1 = y * rowBytes;
    const off2 = y2 * rowBytes;

    for (let x = 0; x < width; x += 1) {
      const x0 = (x > 0 ? x - 1 : 0) * 4;
      const x1 = x * 4;
      const x2 = (x < width - 1 ? x + 1 : width - 1) * 4;
      const dst = off1 + x1;

      for (let c = 0; c < 3; c += 1) {
        const blur =
          (toned[off0 + x0 + c] + toned[off0 + x1 + c] + toned[off0 + x2 + c] +
           toned[off1 + x0 + c] + toned[off1 + x1 + c] + toned[off1 + x2 + c] +
           toned[off2 + x0 + c] + toned[off2 + x1 + c] + toned[off2 + x2 + c]) / 9;
        const val = toned[dst + c];
        out[dst + c] = Math.round(Math.max(0, Math.min(255, val + amount * (val - blur))));
      }
      out[dst + 3] = 255;
    }
  }

  return makeImageData(out, width, height);
}

/**
 * Canvas helper for manual brightness, contrast, and sharpening adjustments.
 */
export function applyImageAdjustmentsCanvas(
  sourceCanvas: HTMLCanvasElement,
  adjustments: ImageAdjustments,
): HTMLCanvasElement {
  if (
    adjustments.brightness === 0 &&
    adjustments.contrast === 0 &&
    adjustments.sharpness === 0
  ) {
    return sourceCanvas;
  }

  const out = document.createElement('canvas');
  out.width = sourceCanvas.width;
  out.height = sourceCanvas.height;
  const ctx = out.getContext('2d');
  if (!ctx) return sourceCanvas;
  ctx.drawImage(sourceCanvas, 0, 0);
  const data = ctx.getImageData(0, 0, out.width, out.height);
  ctx.putImageData(applyImageAdjustmentsImageData(data, adjustments), 0, 0);
  return out;
}

