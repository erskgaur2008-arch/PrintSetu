import { useEffect, useMemo, useRef, useState } from 'react';
import {
  imageToCanvas,
  processDocumentCanvas,
  type DocumentEnhanceMode,
} from './imageProcessing';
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
  framing: PhotoFraming;
  autoCrop: boolean;
}

const EMPTY_SIDE: SideState = {
  url: null,
  img: null,
  name: null,
  framing: DEFAULT_FRAMING,
  autoCrop: true,
};

export function IdCardTool({ availablePaperSizes, busy, onSheetReady }: IdCardToolProps) {
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const frontInputRef = useRef<HTMLInputElement | null>(null);
  const backInputRef = useRef<HTMLInputElement | null>(null);

  const [front, setFront] = useState<SideState>(EMPTY_SIDE);
  const [back, setBack] = useState<SideState>(EMPTY_SIDE);
  const [grayscale, setGrayscale] = useState(true);
  const [enhanceScan, setEnhanceScan] = useState(true);
  const [verticalAlign, setVerticalAlign] = useState<'top' | 'center'>('top');
  const [showBorder, setShowBorder] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  // Starts from Top Centre (12 mm top margin) by default; user can optionally switch to Vertical Centre.
  const layout = useMemo(
    () => computeIdFrontBackA4(85.6, 54.0, 16.0, 300, verticalAlign, 12.0),
    [verticalAlign],
  );

  const enhanceMode: DocumentEnhanceMode = enhanceScan
    ? grayscale
      ? 'bw_scan'
      : 'colour_boost'
    : 'none';

  const processedFront = useMemo(() => {
    if (!front.img) return null;
    const base = imageToCanvas(front.img, front.framing.rotationDeg, 1200);
    return processDocumentCanvas(base, {
      autoCrop: front.autoCrop,
      enhanceMode,
      maxOutputDim: 1200,
    });
  }, [front.img, front.framing.rotationDeg, front.autoCrop, enhanceMode]);

  const processedBack = useMemo(() => {
    if (!back.img) return null;
    const base = imageToCanvas(back.img, back.framing.rotationDeg, 1200);
    return processDocumentCanvas(base, {
      autoCrop: back.autoCrop,
      enhanceMode,
      maxOutputDim: 1200,
    });
  }, [back.img, back.framing.rotationDeg, back.autoCrop, enhanceMode]);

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
    // Rotation is already applied inside processedFront/Back canvases.
    const frontDrawFraming: PhotoFraming = { ...front.framing, rotationDeg: 0 };
    const backDrawFraming: PhotoFraming = { ...back.framing, rotationDeg: 0 };
    drawIdCardSheet(
      previewCanvasRef.current,
      layout,
      processedFront?.canvas ?? null,
      processedBack?.canvas ?? null,
      frontDrawFraming,
      backDrawFraming,
      grayscale && !enhanceScan,
      showBorder,
      0.22,
    );
  }, [layout, processedFront, processedBack, front.framing, back.framing, grayscale, enhanceScan, showBorder]);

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
      const setter = side === 'front' ? setFront : setBack;
      setter((prev) => {
        if (prev.url) URL.revokeObjectURL(prev.url);
        return { url: nextUrl, img, name: file.name, framing: DEFAULT_FRAMING, autoCrop: true };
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
    const setter = side === 'front' ? setFront : setBack;
    setter((prev) => ({
      ...prev,
      framing: {
        ...prev.framing,
        rotationDeg: ((prev.framing.rotationDeg + 90) % 360) as PhotoFraming['rotationDeg'],
      },
    }));
  };

  const toggleAutoCrop = (side: 'front' | 'back') => {
    const setter = side === 'front' ? setFront : setBack;
    setter((prev) => ({ ...prev, autoCrop: !prev.autoCrop }));
  };

  const setSideZoom = (side: 'front' | 'back', zoom: number) => {
    const setter = side === 'front' ? setFront : setBack;
    setter((prev) => ({
      ...prev,
      framing: { ...prev.framing, zoom },
    }));
  };

  const clearSide = (side: 'front' | 'back') => {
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
      processedFront?.canvas ?? null,
      processedBack?.canvas ?? null,
      { ...front.framing, rotationDeg: 0 },
      { ...back.framing, rotationDeg: 0 },
      grayscale && !enhanceScan,
      showBorder,
      1,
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
    processed: ReturnType<typeof processDocumentCanvas> | null,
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
          <span className="upload-hint">Auto-crops card edges</span>
        </label>
      ) : (
        <div className="id-slot-filled">
          <div className="doc-name" title={state.name ?? undefined}>
            {state.name}
          </div>

          <label className="check-row" style={{ fontSize: 11 }}>
            <input
              type="checkbox"
              checked={state.autoCrop}
              onChange={() => toggleAutoCrop(side)}
            />
            <span>Auto-crop card edges</span>
          </label>

          {processed && state.autoCrop && (
            <span className={processed.detection.found ? 'status-mini ok' : 'status-mini'}>
              {processed.detection.found ? 'Edges straightened' : 'Full photo used'}
            </span>
          )}

          <label className="slider-label">
            <span>Zoom ({state.framing.zoom.toFixed(1)}×)</span>
            <input
              type="range"
              className="range-input"
              min={1}
              max={2.2}
              step={0.05}
              value={state.framing.zoom}
              onChange={(e) => setSideZoom(side, Number(e.target.value))}
            />
          </label>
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

  return (
    <div className="tool-panel">
      <p className="muted">
        Auto-detects card edges, straightens tilted photos, and prints Front + Back (85.6 × 54 mm) starting from the{' '}
        <strong>top centre</strong> of an A4 sheet.
      </p>

      {localError && (
        <div className="alert alert-error" role="alert">
          {localError}
        </div>
      )}

      <div className="field-grid">
        {renderSlot('front', '1. Front Side', front, processedFront, frontInputRef)}
        {renderSlot('back', '2. Back Side', back, processedBack, backInputRef)}
      </div>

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

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <label className="check-row">
          <input
            id="chk-id-enhance"
            type="checkbox"
            checked={enhanceScan}
            onChange={(e) => setEnhanceScan(e.target.checked)}
          />
          <span>Enhance clarity &amp; remove shadows (scanner look)</span>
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
          A4 Sheet • {verticalAlign === 'top' ? 'Top Centre (12 mm top margin)' : 'Vertical Centre'} • 85.6 × 54 mm ISO ID-1 (300 DPI)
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
