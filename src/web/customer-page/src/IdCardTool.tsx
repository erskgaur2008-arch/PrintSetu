import { useEffect, useMemo, useRef, useState } from 'react';
import { autoEnhanceCanvas, detectIdCardQuad } from './idCardDetector';
import {
  imageToCanvas,
  warpCanvasWithQuad,
  type DocumentEnhanceMode,
  type DocumentQuad,
} from './imageProcessing';
import { QuadCropEditor, createFullFrameQuad } from './QuadCropEditor';
import type { PrintConfig } from './types';
import {
  canvasToPngFile,
  computeIdFrontBackA4,
  drawIdCardSheet,
  loadImageElement,
  type PhotoFraming,
} from './sheetLayout';

interface IdCardToolProps {
  availablePaperSizes: string[];
  busy: boolean;
  onSheetReady: (file: File, suggestedConfig: Partial<PrintConfig>) => Promise<void>;
}

const DEFAULT_FRAMING: PhotoFraming = {
  zoom: 1,
  offsetX: 0,
  offsetY: 0,
  rotationDeg: 0,
};

interface SideState {
  url: string | null;
  img: HTMLImageElement | null;
  name: string | null;
  rotationDeg: 0 | 90 | 180 | 270;
  fineAngleDeg: number; // -15° .. +15° fine manual straightening
  quad: DocumentQuad | null;
  detectStatus: 'auto' | 'manual' | 'full';
  detectMethod: string;
  detectMessage: string;
}

const EMPTY_SIDE: SideState = {
  url: null,
  img: null,
  name: null,
  rotationDeg: 0,
  fineAngleDeg: 0,
  quad: null,
  detectStatus: 'full',
  detectMethod: '',
  detectMessage: '',
};

const CARD_SIZES = {
  standard: { label: 'Standard (85.6 × 54 mm)', widthMm: 85.6, heightMm: 54.0 },
  large: { label: 'Large Copy (96 × 60 mm)', widthMm: 96.0, heightMm: 60.0 },
} as const;

function renderCanvasWithFineAngle(
  img: HTMLImageElement,
  rotationDeg: 0 | 90 | 180 | 270,
  fineAngleDeg: number,
  maxDim = 1200,
): HTMLCanvasElement {
  const base = imageToCanvas(img, rotationDeg, maxDim);
  if (Math.abs(fineAngleDeg) < 0.1) return base;

  const out = document.createElement('canvas');
  out.width = base.width;
  out.height = base.height;
  const ctx = out.getContext('2d');
  if (!ctx) return base;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((fineAngleDeg * Math.PI) / 180);
  ctx.drawImage(base, -base.width / 2, -base.height / 2);
  return out;
}

export function IdCardTool({ availablePaperSizes, busy, onSheetReady }: IdCardToolProps) {
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const frontInputRef = useRef<HTMLInputElement | null>(null);
  const backInputRef = useRef<HTMLInputElement | null>(null);

  const [front, setFront] = useState<SideState>(EMPTY_SIDE);
  const [back, setBack] = useState<SideState>(EMPTY_SIDE);
  const [editingSide, setEditingSide] = useState<'front' | 'back' | null>(null);
  const [grayscale, setGrayscale] = useState(true);
  const [enhanceScan, setEnhanceScan] = useState(true);
  const [cardSizeKey, setCardSizeKey] = useState<'standard' | 'large'>('standard');
  const [verticalAlign, setVerticalAlign] = useState<'top' | 'center'>('top');
  const [showBorder, setShowBorder] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const cardSize = CARD_SIZES[cardSizeKey];

  // Prints starting from Top Centre (12 mm top margin) by default; user can optionally pick Middle.
  const layout = useMemo(
    () => computeIdFrontBackA4(cardSize.widthMm, cardSize.heightMm, 14.0, 300, verticalAlign, 12.0),
    [cardSize.widthMm, cardSize.heightMm, verticalAlign],
  );

  const enhanceMode: DocumentEnhanceMode = enhanceScan
    ? grayscale
      ? 'bw_scan'
      : 'colour_boost'
    : 'none';

  const frontBase = useMemo(() => {
    if (!front.img) return null;
    const raw = renderCanvasWithFineAngle(front.img, front.rotationDeg, front.fineAngleDeg, 1200);
    return { canvas: raw, dataUrl: raw.toDataURL('image/jpeg', 0.9) };
  }, [front.img, front.rotationDeg, front.fineAngleDeg]);

  const backBase = useMemo(() => {
    if (!back.img) return null;
    const raw = renderCanvasWithFineAngle(back.img, back.rotationDeg, back.fineAngleDeg, 1200);
    return { canvas: raw, dataUrl: raw.toDataURL('image/jpeg', 0.9) };
  }, [back.img, back.rotationDeg, back.fineAngleDeg]);

  const warpedFront = useMemo(() => {
    if (!frontBase) return null;
    const leveled = enhanceScan && !grayscale ? autoEnhanceCanvas(frontBase.canvas) : frontBase.canvas;
    return warpCanvasWithQuad(leveled, front.quad, enhanceMode, 1200);
  }, [frontBase, front.quad, enhanceScan, grayscale, enhanceMode]);

  const warpedBack = useMemo(() => {
    if (!backBase) return null;
    const leveled = enhanceScan && !grayscale ? autoEnhanceCanvas(backBase.canvas) : backBase.canvas;
    return warpCanvasWithQuad(leveled, back.quad, enhanceMode, 1200);
  }, [backBase, back.quad, enhanceScan, grayscale, enhanceMode]);

  useEffect(() => {
    return () => {
      if (front.url) URL.revokeObjectURL(front.url);
    };
  }, [front.url]);

  useEffect(() => {
    return () => {
      if (back.url) URL.revokeObjectURL(back.url);
    };
  }, [back.url]);

  useEffect(() => {
    if (!previewCanvasRef.current) return;
    drawIdCardSheet(
      previewCanvasRef.current,
      layout,
      warpedFront,
      warpedBack,
      DEFAULT_FRAMING,
      DEFAULT_FRAMING,
      grayscale && !enhanceScan,
      showBorder,
      0.28,
      'cover',
    );
  }, [layout, warpedFront, warpedBack, grayscale, enhanceScan, showBorder]);

  const detectForCanvas = (canvas: HTMLCanvasElement): {
    quad: DocumentQuad | null;
    status: 'auto' | 'full';
    method: string;
    message: string;
  } => {
    // Pass 1: 3-stage detection + edge snapping on raw canvas.
    let res = detectIdCardQuad(canvas);
    // Pass 2: retry on auto-level-enhanced canvas for dark/shadowed phone photos.
    if (!res.quad) {
      const lifted = autoEnhanceCanvas(canvas);
      res = detectIdCardQuad(lifted);
    }

    if (res.quad && res.crop) {
      const deg = ((res.crop.angleRad * 180) / Math.PI).toFixed(1);
      const methodLabel =
        res.crop.method === 'rotated_blob'
          ? 'Rotated edges'
          : res.crop.method === 'bright_card'
            ? 'Card contrast'
            : 'Gradient edges';
      return {
        quad: res.quad,
        status: 'auto',
        method: methodLabel,
        message: `${methodLabel} snapped (${deg}°) — tap Adjust Corners to tweak`,
      };
    }

    return {
      quad: null,
      status: 'full',
      method: '',
      message: 'No clear edge found — tap Adjust Corners to crop',
    };
  };

  const loadSide = async (side: 'front' | 'back', file: File | null) => {
    if (!file) return;
    setLocalError(null);
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.jpg') && !lower.endsWith('.jpeg') && !lower.endsWith('.png')) {
      setLocalError('Please choose a JPG, JPEG, or PNG photo for the ID card.');
      return;
    }
    if (file.size === 0 || file.size > 25 * 1024 * 1024) {
      setLocalError('Image must be between 1 byte and 25 MB.');
      return;
    }

    const nextUrl = URL.createObjectURL(file);
    try {
      const img = await loadImageElement(nextUrl);
      // Automatically turn tall portrait card photos sideways for landscape ID layout.
      const initRot: 0 | 90 = img.naturalHeight > img.naturalWidth * 1.15 ? 90 : 0;
      const baseCanvas = imageToCanvas(img, initRot, 1200);
      const det = detectForCanvas(baseCanvas);

      const setter = side === 'front' ? setFront : setBack;
      setter((prev) => {
        if (prev.url) URL.revokeObjectURL(prev.url);
        return {
          url: nextUrl,
          img,
          name: file.name,
          rotationDeg: initRot,
          fineAngleDeg: 0,
          quad: det.quad,
          detectStatus: det.status,
          detectMethod: det.method,
          detectMessage: det.message,
        };
      });
    } catch (err: unknown) {
      URL.revokeObjectURL(nextUrl);
      setLocalError(err instanceof Error ? err.message : 'Could not decode image.');
    } finally {
      const ref = side === 'front' ? frontInputRef : backInputRef;
      if (ref.current) ref.current.value = '';
    }
  };

  const rotateSide = (side: 'front' | 'back') => {
    const state = side === 'front' ? front : back;
    if (!state.img) return;
    const nextRot = ((state.rotationDeg + 90) % 360) as 0 | 90 | 180 | 270;
    const nextCanvas = imageToCanvas(state.img, nextRot, 1200);
    const det = detectForCanvas(nextCanvas);
    const setter = side === 'front' ? setFront : setBack;
    setter((prev) => ({
      ...prev,
      rotationDeg: nextRot,
      fineAngleDeg: 0,
      quad: det.quad,
      detectStatus: det.status,
      detectMethod: det.method,
      detectMessage: det.message,
    }));
  };

  const nudgeFineAngle = (side: 'front' | 'back', delta: number) => {
    const setter = side === 'front' ? setFront : setBack;
    setter((prev) => ({
      ...prev,
      fineAngleDeg: Math.max(-15, Math.min(15, prev.fineAngleDeg + delta)),
      quad: null,
      detectStatus: 'full',
      detectMessage: 'Fine tilt applied',
    }));
  };

  const runAutoDetect = (side: 'front' | 'back') => {
    const base = side === 'front' ? frontBase : backBase;
    if (!base) return;
    const det = detectForCanvas(base.canvas);
    const setter = side === 'front' ? setFront : setBack;
    setter((prev) => ({
      ...prev,
      quad: det.quad ?? createFullFrameQuad(base.canvas.width, base.canvas.height, 0.03),
      detectStatus: det.status,
      detectMethod: det.method,
      detectMessage: det.status === 'auto' ? det.message : 'No clear border — drag dots manually',
    }));
  };

  const setFullFrame = (side: 'front' | 'back') => {
    const setter = side === 'front' ? setFront : setBack;
    setter((prev) => ({
      ...prev,
      quad: null,
      detectStatus: 'full',
      detectMethod: '',
      detectMessage: 'Using full photo',
    }));
  };

  const clearSide = (side: 'front' | 'back') => {
    if (editingSide === side) setEditingSide(null);
    const setter = side === 'front' ? setFront : setBack;
    setter((prev) => {
      if (prev.url) URL.revokeObjectURL(prev.url);
      return EMPTY_SIDE;
    });
  };

  const hasAnyImage = Boolean(front.img || back.img);

  const renderFullResolutionFile = async (): Promise<File> => {
    if (!hasAnyImage) {
      throw new Error('Please upload at least the front or back photo of your ID card.');
    }
    const exportCanvas = document.createElement('canvas');
    drawIdCardSheet(
      exportCanvas,
      layout,
      warpedFront,
      warpedBack,
      DEFAULT_FRAMING,
      DEFAULT_FRAMING,
      grayscale && !enhanceScan,
      showBorder,
      1,
      'cover',
    );
    const suffix = grayscale ? 'bw' : 'colour';
    return canvasToPngFile(exportCanvas, `id-card-front-back-a4-${suffix}.png`);
  };

  const handleDownload = async () => {
    setLocalError(null);
    setGenerating(true);
    try {
      const file = await renderFullResolutionFile();
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: unknown) {
      setLocalError(err instanceof Error ? err.message : 'Could not export A4 PNG.');
    } finally {
      setGenerating(false);
    }
  };

  const handleSendToPrint = async () => {
    setLocalError(null);
    setGenerating(true);
    try {
      const file = await renderFullResolutionFile();
      const matchedA4 = availablePaperSizes.find((s) => s.toLowerCase() === 'a4');
      await onSheetReady(file, {
        serviceCode: 'print',
        paperSize: matchedA4 ?? availablePaperSizes[0] ?? 'A4',
        colorMode: grayscale ? 'bw' : 'colour',
        orientation: 'portrait',
        duplexMode: 'simplex',
        scalingMode: 'actual',
        copies: 1,
        pageRange: 'all',
      });
    } catch (err: unknown) {
      setLocalError(err instanceof Error ? err.message : 'Could not prepare A4 sheet for printing.');
    } finally {
      setGenerating(false);
    }
  };

  const renderSlot = (
    side: 'front' | 'back',
    label: string,
    state: SideState,
    base: { canvas: HTMLCanvasElement; dataUrl: string } | null,
    inputRef: React.RefObject<HTMLInputElement | null>,
  ) => (
    <div className="id-slot-card">
      <div className="field-label">{label}</div>
      {!state.img ? (
        <label htmlFor={`id-${side}-input`} className="upload-zone upload-zone-compact">
          <input
            ref={inputRef}
            id={`id-${side}-input`}
            type="file"
            accept=".jpg,.jpeg,.png,image/jpeg,image/png"
            onChange={(e) => void loadSide(side, e.target.files?.[0] ?? null)}
          />
          <span className="upload-title">+ Upload {side === 'front' ? 'Front' : 'Back'}</span>
          <span className="upload-hint">Auto-detect + edge snap</span>
        </label>
      ) : (
        <div className="id-slot-filled">
          <div className="doc-name" title={state.name ?? undefined}>
            {state.name}
          </div>

          <span className={state.detectStatus === 'auto' || state.detectStatus === 'manual' ? 'status-mini ok' : 'status-mini'}>
            {state.detectStatus === 'manual'
              ? 'Custom corners'
              : state.detectStatus === 'auto'
                ? 'Auto-straightened'
                : 'Full photo'}
          </span>

          {state.detectMessage && <span className="estimate-note">{state.detectMessage}</span>}

          <div className="id-slot-actions" style={{ flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`mini-chip ${editingSide === side ? 'selected' : ''}`}
              disabled={!base}
              onClick={() => {
                if (!base) return;
                if (editingSide === side) {
                  setEditingSide(null);
                  return;
                }
                const setter = side === 'front' ? setFront : setBack;
                setter((prev) => ({
                  ...prev,
                  quad: prev.quad ?? createFullFrameQuad(base.canvas.width, base.canvas.height, 0.04),
                }));
                setEditingSide(side);
              }}
            >
              Adjust Corners
            </button>
          </div>

          <div className="id-slot-actions" style={{ alignItems: 'center' }}>
            <button type="button" className="mini-chip" onClick={() => nudgeFineAngle(side, -1)} aria-label="Tilt left 1 degree">
              −1°
            </button>
            <span className="preview-caption tabular">{state.fineAngleDeg}°</span>
            <button type="button" className="mini-chip" onClick={() => nudgeFineAngle(side, 1)} aria-label="Tilt right 1 degree">
              +1°
            </button>
          </div>

          <div className="id-slot-actions">
            <button type="button" className="btn-link" onClick={() => rotateSide(side)}>
              Rotate 90°
            </button>
            <button type="button" className="btn-link" onClick={() => clearSide(side)}>
              Remove
            </button>
          </div>
        </div>
      )}
    </div>
  );

  const activeEditState = editingSide === 'front' ? front : editingSide === 'back' ? back : null;
  const activeEditBase = editingSide === 'front' ? frontBase : editingSide === 'back' ? backBase : null;

  return (
    <div className="tool-panel">
      <p className="muted">
        3-stage automatic ID card detection &amp; edge snapping with fine tilt controls. Prints starting from the{' '}
        <strong>top centre</strong> of an A4 sheet.
      </p>

      {localError && (
        <div className="alert alert-error" role="alert">
          {localError}
        </div>
      )}

      <div className="field-grid">
        {renderSlot('front', '1. Front Side', front, frontBase, frontInputRef)}
        {renderSlot('back', '2. Back Side', back, backBase, backInputRef)}
      </div>

      {editingSide && activeEditState && activeEditBase && activeEditState.quad && (
        <QuadCropEditor
          imageDataUrl={activeEditBase.dataUrl}
          imageWidth={activeEditBase.canvas.width}
          imageHeight={activeEditBase.canvas.height}
          quad={activeEditState.quad}
          onChange={(nextQuad) => {
            const setter = editingSide === 'front' ? setFront : setBack;
            setter((prev) => ({
              ...prev,
              quad: nextQuad,
              detectStatus: 'manual',
              detectMessage: 'Corners adjusted manually',
            }));
          }}
          onAutoDetect={() => runAutoDetect(editingSide)}
          onFullFrame={() => {
            setFullFrame(editingSide);
            setEditingSide(null);
          }}
          onRotate={() => rotateSide(editingSide)}
          onDone={() => setEditingSide(null)}
        />
      )}

      <div className="field-grid">
        <div className="field">
          <span className="field-label">Print Style</span>
          <div className="segmented" role="group" aria-label="ID card print style">
            <button
              id="btn-id-bw"
              type="button"
              className={`seg-btn ${grayscale ? 'selected' : ''}`}
              onClick={() => setGrayscale(true)}
            >
              B&amp;W Copy
            </button>
            <button
              id="btn-id-colour"
              type="button"
              className={`seg-btn ${!grayscale ? 'selected' : ''}`}
              onClick={() => setGrayscale(false)}
            >
              Colour
            </button>
          </div>
        </div>

        <div className="field">
          <span className="field-label">A4 Position</span>
          <div className="segmented" role="group" aria-label="ID card A4 vertical position">
            <button
              id="btn-id-align-top"
              type="button"
              className={`seg-btn ${verticalAlign === 'top' ? 'selected' : ''}`}
              onClick={() => setVerticalAlign('top')}
            >
              Top Centre
            </button>
            <button
              id="btn-id-align-center"
              type="button"
              className={`seg-btn ${verticalAlign === 'center' ? 'selected' : ''}`}
              onClick={() => setVerticalAlign('center')}
            >
              Middle
            </button>
          </div>
        </div>
      </div>

      <div className="field">
        <span className="field-label">Card Print Size</span>
        <div className="segmented" role="group" aria-label="ID card print size">
          <button
            id="btn-id-size-standard"
            type="button"
            className={`seg-btn ${cardSizeKey === 'standard' ? 'selected' : ''}`}
            onClick={() => setCardSizeKey('standard')}
          >
            Standard (85.6 × 54)
          </button>
          <button
            id="btn-id-size-large"
            type="button"
            className={`seg-btn ${cardSizeKey === 'large' ? 'selected' : ''}`}
            onClick={() => setCardSizeKey('large')}
          >
            Large Copy (96 × 60)
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <label className="check-row">
          <input
            id="chk-id-enhance"
            type="checkbox"
            checked={enhanceScan}
            onChange={(e) => setEnhanceScan(e.target.checked)}
          />
          <span>Enhance clarity &amp; remove shadows (crisp Xerox look)</span>
        </label>
        <label className="check-row">
          <input type="checkbox" checked={showBorder} onChange={(e) => setShowBorder(e.target.checked)} />
          <span>Draw subtle border around front &amp; back card boxes</span>
        </label>
      </div>

      <div className="sheet-preview-wrap">
        <canvas
          ref={previewCanvasRef}
          className="sheet-preview-canvas"
          aria-label={`A4 ID card front and back layout preview (${verticalAlign === 'top' ? 'top centre' : 'middle'})`}
        />
        <div className="preview-caption tabular">
          A4 Sheet • {verticalAlign === 'top' ? 'Top Centre (12 mm margin)' : 'Middle'} • {cardSize.label} (300 DPI)
        </div>
      </div>

      <div className="tool-actions">
        <button
          id="btn-id-download"
          type="button"
          className="btn btn-secondary"
          disabled={!hasAnyImage || generating || busy}
          onClick={() => void handleDownload()}
        >
          Download A4 PNG
        </button>
        <button
          id="btn-id-send"
          type="button"
          className="btn btn-primary"
          disabled={!hasAnyImage || generating || busy}
          onClick={() => void handleSendToPrint()}
        >
          {generating || busy ? 'Preparing A4…' : 'Use A4 & Review Quote'}
        </button>
      </div>
    </div>
  );
}
