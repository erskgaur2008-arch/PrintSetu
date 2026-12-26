import { buildBgRemovedCanvas, imageToCanvas } from './imageProcessing';

const WASM_BASE_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm';
const SELFIE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite';

type SegmenterLike = {
  segment: (image: HTMLCanvasElement) => {
    confidenceMasks?: Array<{
      width: number;
      height: number;
      getAsFloat32Array: () => Float32Array;
      close?: () => void;
    }>;
  };
};

let segmenterPromise: Promise<SegmenterLike> | null = null;

async function getSegmenter(): Promise<SegmenterLike> {
  if (!segmenterPromise) {
    segmenterPromise = (async () => {
      const { FilesetResolver, ImageSegmenter } = await import('@mediapipe/tasks-vision');
      const vision = await FilesetResolver.forVisionTasks(WASM_BASE_URL);

      // Try GPU first for speed; gracefully fall back to CPU on older Android WebViews.
      try {
        return await ImageSegmenter.createFromOptions(vision, {
          baseOptions: { modelAssetPath: SELFIE_MODEL_URL, delegate: 'GPU' },
          runningMode: 'IMAGE',
          outputCategoryMask: false,
          outputConfidenceMasks: true,
        });
      } catch {
        return await ImageSegmenter.createFromOptions(vision, {
          baseOptions: { modelAssetPath: SELFIE_MODEL_URL, delegate: 'CPU' },
          runningMode: 'IMAGE',
          outputCategoryMask: false,
          outputConfidenceMasks: true,
        });
      }
    })();

    segmenterPromise.catch(() => {
      // Allow retrying if a transient network glitch interrupted model download.
      segmenterPromise = null;
    });
  }
  return segmenterPromise;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = Number.parseInt(full, 16);
  if (Number.isNaN(num)) return [255, 255, 255];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Pure pixel compositor blending person probability mask [0..1] onto a solid background colour
 * with smooth feathering around hair/shoulders.
 */
export function compositePersonMask(
  source: ImageData,
  personProb: Float32Array,
  maskWidth: number,
  maskHeight: number,
  backgroundHex: string,
  cutoff = 0.5,
  softness = 0.16,
): { imageData: ImageData; removedRatio: number } {
  const { width, height, data } = source;
  const out = new Uint8ClampedArray(data.length);
  const [bgR, bgG, bgB] = hexToRgb(backgroundHex);

  const e0 = Math.max(0.05, cutoff - softness);
  const e1 = Math.min(0.95, cutoff + softness);
  let removedWeighted = 0;
  const total = width * height;

  for (let y = 0; y < height; y += 1) {
    // Bilinear sample from confidence mask into full image space for crisp edges.
    const my = ((y + 0.5) * maskHeight) / height - 0.5;
    const y0 = Math.max(0, Math.min(maskHeight - 1, Math.floor(my)));
    const y1 = Math.max(0, Math.min(maskHeight - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, my - y0));

    for (let x = 0; x < width; x += 1) {
      const mx = ((x + 0.5) * maskWidth) / width - 0.5;
      const x0 = Math.max(0, Math.min(maskWidth - 1, Math.floor(mx)));
      const x1 = Math.max(0, Math.min(maskWidth - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, mx - x0));

      const p00 = personProb[y0 * maskWidth + x0];
      const p10 = personProb[y0 * maskWidth + x1];
      const p01 = personProb[y1 * maskWidth + x0];
      const p11 = personProb[y1 * maskWidth + x1];

      const pTop = p00 + (p10 - p00) * fx;
      const pBot = p01 + (p11 - p01) * fx;
      const prob = pTop + (pBot - pTop) * fy;

      const alpha = smoothstep(e0, e1, prob);
      const inv = 1 - alpha;
      removedWeighted += inv;

      const idx = (y * width + x) * 4;
      out[idx] = Math.round(data[idx] * alpha + bgR * inv);
      out[idx + 1] = Math.round(data[idx + 1] * alpha + bgG * inv);
      out[idx + 2] = Math.round(data[idx + 2] * alpha + bgB * inv);
      out[idx + 3] = 255;
    }
  }

  const resultData =
    typeof ImageData !== 'undefined'
      ? new ImageData(out, width, height)
      : ({ data: out, width, height, colorSpace: 'srgb' } as ImageData);

  return { imageData: resultData, removedRatio: total > 0 ? removedWeighted / total : 0 };
}

export interface SmartBgRemoveResult {
  canvas: HTMLCanvasElement;
  personProb: Float32Array | null;
  maskWidth: number;
  maskHeight: number;
  engine: 'ai' | 'fallback';
  removedRatio: number;
}

/**
 * Computes the on-device AI segmentation probability mask once per photo.
 * Photos NEVER leave the user's device. Falls back to local flood-fill if offline.
 */
export async function computePersonMask(
  sourceImg: HTMLImageElement,
  maxDim = 1024,
): Promise<{
  baseCanvas: HTMLCanvasElement;
  personProb: Float32Array | null;
  maskWidth: number;
  maskHeight: number;
  engine: 'ai' | 'fallback';
}> {
  const baseCanvas = imageToCanvas(sourceImg, 0, maxDim);
  try {
    const segmenter = await getSegmenter();
    const res = segmenter.segment(baseCanvas);
    const masks = res.confidenceMasks;
    if (!masks || masks.length === 0) {
      throw new Error('No segmentation mask returned.');
    }

    const first = masks[0];
    const maskWidth = first.width;
    const maskHeight = first.height;
    const raw = first.getAsFloat32Array();
    const personProb = new Float32Array(raw.length);

    if (masks.length === 1) {
      // Single-mask selfie_segmenter outputs foreground (person) probability directly.
      // Sanity check corners: if all 4 corners are > 0.85, model inverted background/person.
      const cornerAvg =
        (raw[0] +
          raw[maskWidth - 1] +
          raw[(maskHeight - 1) * maskWidth] +
          raw[maskHeight * maskWidth - 1]) /
        4;
      const centerVal = raw[Math.floor(maskHeight / 2) * maskWidth + Math.floor(maskWidth / 2)];
      const inverted = cornerAvg > 0.8 && centerVal < 0.25;
      for (let i = 0; i < raw.length; i += 1) {
        personProb[i] = inverted ? 1 - raw[i] : raw[i];
      }
    } else {
      // Multi-class model: index 0 is background probability.
      for (let i = 0; i < raw.length; i += 1) {
        personProb[i] = Math.max(0, Math.min(1, 1 - raw[i]));
      }
    }

    for (const m of masks) {
      m.close?.();
    }

    return { baseCanvas, personProb, maskWidth, maskHeight, engine: 'ai' };
  } catch {
    return { baseCanvas, personProb: null, maskWidth: 0, maskHeight: 0, engine: 'fallback' };
  }
}

export function renderBgRemovedFromMask(
  baseCanvas: HTMLCanvasElement,
  personProb: Float32Array | null,
  maskWidth: number,
  maskHeight: number,
  sourceImg: HTMLImageElement,
  options: { backgroundHex: string; cutoff: number; fallbackTolerance: number },
): SmartBgRemoveResult {
  if (!personProb || maskWidth === 0 || maskHeight === 0) {
    const fallback = buildBgRemovedCanvas(
      sourceImg,
      { tolerance: options.fallbackTolerance, backgroundHex: options.backgroundHex, feather: true },
      900,
    );
    return {
      canvas: fallback.canvas,
      personProb: null,
      maskWidth: 0,
      maskHeight: 0,
      engine: 'fallback',
      removedRatio: fallback.removedRatio,
    };
  }

  const outCanvas = document.createElement('canvas');
  outCanvas.width = baseCanvas.width;
  outCanvas.height = baseCanvas.height;
  const ctx = outCanvas.getContext('2d');
  if (!ctx) {
    return {
      canvas: baseCanvas,
      personProb,
      maskWidth,
      maskHeight,
      engine: 'ai',
      removedRatio: 0,
    };
  }

  ctx.drawImage(baseCanvas, 0, 0);
  const srcData = ctx.getImageData(0, 0, outCanvas.width, outCanvas.height);
  const composited = compositePersonMask(
    srcData,
    personProb,
    maskWidth,
    maskHeight,
    options.backgroundHex,
    options.cutoff,
    0.16,
  );
  ctx.putImageData(composited.imageData, 0, 0);

  return {
    canvas: outCanvas,
    personProb,
    maskWidth,
    maskHeight,
    engine: 'ai',
    removedRatio: composited.removedRatio,
  };
}
