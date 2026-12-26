import { useEffect, useMemo, useRef, useState } from 'react';
import { autoEnhanceCanvas, detectIdCardQuad, type CardOrientation } from './idCardDetector';
import {
  imageToCanvas,
  warpCanvasWithQuad,
  type DocumentEnhanceMode,
  type DocumentQuad,
} from './imageProcessing';
import { QuadCropEditor, createAspectFrameQuad } from './QuadCropEditor';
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
  quad: null,
  detectStatus: 'full',
  detectMethod: '',
  detectMessage: '',
};

const CARD_SIZES = {
  standard: { shortMm: 54.0, longMm: 85.6, labelPrefix: 'Standard' },
  large: { shortMm: 60.0, longMm: 96.0, labelPrefix: 'Large Copy' },
} as const;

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
  const [cardOrientation, setCardOrientation] = useState<'landscape' | 'portrait'>('landscape');
  const [verticalAlign, setVerticalAlign] = useState<'top' | 'center'>('top');
  const [showBorder, setShowBorder] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const sizeSpec = CARD_SIZES[cardSizeKey];
  const cardWidthMm = cardOrientation === 'portrait' ? sizeSpec.shortMm : sizeSpec.longMm;
  const cardHeightMm = cardOrientation === 'portrait' ? sizeSpec.longMm : sizeSpec.shortMm;
  const cardSizeLabel = `${sizeSpec.labelPrefix} (${cardWidthMm} × ${cardHeightMm} mm)`;

  // Prints starting from Top Centre (12 mm top margin) by default; portrait cards sit side-by-side.
  const layout = useMemo(
    () => computeIdFrontBackA4(cardWidthMm, cardHeightMm, 14.0, 300, verticalAlign, 12.0),
    [cardWidthMm, cardHeightMm, verticalAlign],
  );

  const enhanceMode: DocumentEnhanceMode = enhanceScan
    ? grayscale
      ? 'bw_scan'
      : 'colour_boost'
    : 'none';

  const frontBase = useMemo(() => {
    if (!front.img) return null;
    const raw = imageToCanvas(front.img, front.rotationDeg, 1200);
    return { canvas: raw, dataUrl: raw.toDataURL('image/jpeg', 0.9) };
  }, [front.img, front.rotationDeg]);

  const backBase = useMemo(() => {
    if (!back.img) return null;
    const raw = imageToCanvas(back.img, back.rotationDeg, 1200);
    return { canvas: raw, dataUrl: raw.toDataURL('image/jpeg', 0.9) };
  }, [back.img, back.rotationDeg]);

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

  const formatDetectResult = (res: ReturnType<typeof detectIdCardQuad>): {
    quad: DocumentQuad | null;
    status: 'auto' | 'full';
    method: string;
    message: string;
    detectedOrientation: 'landscape' | 'portrait' | null;
  } => {
    if (res.quad && res.crop) {
      const detectedOrientation: 'landscape' | 'portrait' | null =
        res.crop.height > res.crop.width * 1.1
          ? 'portrait'
          : res.crop.width > res.crop.height * 1.1
            ? 'landscape'
            : null;
      const orientText =
        detectedOrientation === 'portrait'
          ? ' (Portrait)'
          : detectedOrientation === 'landscape'
            ? ' (Landscape)'
            : '';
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
        message: `Auto-cropped${orientText} — tap Adjust Corners to tweak`,
        detectedOrientation,
      };
    }

    return {
      quad: null,
      status: 'full',
      method: '',
      message: 'No clear edge found — tap Adjust Corners to crop',
      detectedOrientation: null,
    };
  };

  const detectForCanvas = (
    canvas: HTMLCanvasElement,
    orientation: CardOrientation = 'auto',
  ): {
    quad: DocumentQuad | null;
    status: 'auto' | 'full';
    method: string;
    message: string;
    detectedOrientation: 'landscape' | 'portrait' | null;
  } => {
    // Pass 1: 3-stage detection + edge snapping on raw canvas.
    const raw = detectIdCardQuad(canvas, orientation);
    if (raw.quad && raw.crop && raw.crop.confidence >= 0.88) {
      return formatDetectResult(raw);
    }

    // Pass 2: compare against auto-level-enhanced canvas for dark/shadowed phone photos.
    const lifted = autoEnhanceCanvas(canvas);
    const enh = detectIdCardQuad(lifted, orientation);
    if (!raw.quad) return formatDetectResult(enh);
    if (!enh.quad) return formatDetectResult(raw);
    const rawConf = raw.crop?.confidence ?? 0;
    const enhConf = enh.crop?.confidence ?? 0;
    return formatDetectResult(enhConf > rawConf ? enh : raw);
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
      // Detect at 0° with orientation='auto' so both landscape AND portrait cards stay upright;
      // tilted cards (-45° to +45°) are straightened automatically by the detector.
      const initRot: 0 | 90 = 0;
      const baseCanvas = imageToCanvas(img, initRot, 1200);
      const det = detectForCanvas(baseCanvas, 'auto');
      if (det.detectedOrientation) {
        setCardOrientation(det.detectedOrientation);
      }

      const setter = side === 'front' ? setFront : setBack;
      setter((prev) => {
        if (prev.url) URL.revokeObjectURL(prev.url);
        return {
          url: nextUrl,
          img,
          name: file.name,
          rotationDeg: initRot,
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
    const det = detectForCanvas(nextCanvas, 'auto');
    if (det.detectedOrientation) {
      setCardOrientation(det.detectedOrientation);
    }
    const setter = side === 'front' ? setFront : setBack;
    setter((prev) => ({
      ...prev,
      rotationDeg: nextRot,
      quad: det.quad,
      detectStatus: det.status,
      detectMethod: det.method,
      detectMessage: det.message,
    }));
  };

  const runAutoDetect = (side: 'front' | 'back', orientation: CardOrientation = cardOrientation) => {
    const base = side === 'front' ? frontBase : backBase;
    if (!base) return;
    const det = detectForCanvas(base.canvas, orientation);
    const setter = side === 'front' ? setFront : setBack;
    setter((prev) => ({
      ...prev,
      quad: det.quad ?? createAspectFrameQuad(base.canvas.width, base.canvas.height, cardOrientation),
      detectStatus: det.status,
      detectMethod: det.method,
      detectMessage: det.status === 'auto' ? det.message : 'No clear border — drag dots manually',
    }));
  };

  const handleOrientationChange = (nextOrientation: 'landscape' | 'portrait') => {
    setCardOrientation(nextOrientation);
    // Re-detect uploaded sides that haven't been manually tweaked so crop boxes match the chosen orientation.
    if (frontBase && front.detectStatus !== 'manual') {
      const det = detectForCanvas(frontBase.canvas, nextOrientation);
      setFront((prev) => ({
        ...prev,
        quad: det.quad ?? createAspectFrameQuad(frontBase.canvas.width, frontBase.canvas.height, nextOrientation),
        detectStatus: det.status,
        detectMethod: det.method,
        detectMessage:
          det.status === 'auto'
            ? det.message
            : `Centered ${nextOrientation} frame — tap Adjust Corners to tweak`,
      }));
    }
    if (backBase && back.detectStatus !== 'manual') {
      const det = detectForCanvas(backBase.canvas, nextOrientation);
      setBack((prev) => ({
        ...prev,
        quad: det.quad ?? createAspectFrameQuad(backBase.canvas.width, backBase.canvas.height, nextOrientation),
        detectStatus: det.status,
        detectMethod: det.method,
        detectMessage:
          det.status === 'auto'
            ? det.message
            : `Centered ${nextOrientation} frame — tap Adjust Corners to tweak`,
      }));
    }
  };

  const snapEditorFrame = (side: 'front' | 'back', nextOrientation: 'landscape' | 'portrait') => {
    const base = side === 'front' ? frontBase : backBase;
    if (!base) return;
    setCardOrientation(nextOrientation);
    const frame = createAspectFrameQuad(base.canvas.width, base.canvas.height, nextOrientation);
    const setter = side === 'front' ? setFront : setBack;
    setter((prev) => ({
      ...prev,
      quad: frame,
      detectStatus: 'manual',
      detectMessage: `${nextOrientation === 'portrait' ? 'Portrait' : 'Landscape'} frame — drag corners to fit`,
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
                  quad:
                    prev.quad ??
                    createAspectFrameQuad(base.canvas.width, base.canvas.height, cardOrientation),
                }));
                setEditingSide(side);
              }}
            >
              Adjust Corners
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
        Automatically crops, rotates, and straightens card photos. Prints starting from the{' '}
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
          orientation={cardOrientation}
          onChange={(nextQuad) => {
            const setter = editingSide === 'front' ? setFront : setBack;
            setter((prev) => ({
              ...prev,
              quad: nextQuad,
              detectStatus: 'manual',
              detectMessage: 'Corners adjusted manually',
            }));
          }}
          onSelectOrientation={(nextOrient) => snapEditorFrame(editingSide, nextOrient)}
          onAutoDetect={() => runAutoDetect(editingSide, cardOrientation)}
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

      <div className="field-grid">
        <div className="field">
          <span className="field-label">Card Orientation</span>
          <div className="segmented" role="group" aria-label="ID card orientation">
            <button
              id="btn-id-orient-landscape"
              type="button"
              className={`seg-btn ${cardOrientation === 'landscape' ? 'selected' : ''}`}
              onClick={() => handleOrientationChange('landscape')}
            >
              Landscape
            </button>
            <button
              id="btn-id-orient-portrait"
              type="button"
              className={`seg-btn ${cardOrientation === 'portrait' ? 'selected' : ''}`}
              onClick={() => handleOrientationChange('portrait')}
            >
              Portrait
            </button>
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
              {cardOrientation === 'portrait' ? '54 × 85.6 mm' : '85.6 × 54 mm'}
            </button>
            <button
              id="btn-id-size-large"
              type="button"
              className={`seg-btn ${cardSizeKey === 'large' ? 'selected' : ''}`}
              onClick={() => setCardSizeKey('large')}
            >
              {cardOrientation === 'portrait' ? '60 × 96 mm' : '96 × 60 mm'}
            </button>
          </div>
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
          aria-label={`A4 ID card front and back layout preview (${cardOrientation}, ${verticalAlign === 'top' ? 'top centre' : 'middle'})`}
        />
        <div className="preview-caption tabular">
          A4 Sheet • {cardOrientation === 'portrait' ? 'Portrait Side-by-Side' : 'Landscape Stacked'} •{' '}
          {verticalAlign === 'top' ? 'Top Centre (12 mm margin)' : 'Middle'} • {cardSizeLabel} (300 DPI)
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
