import { useEffect, useMemo, useRef, useState } from 'react';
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
}

const EMPTY_SIDE: SideState = { url: null, img: null, name: null, framing: DEFAULT_FRAMING };

export function IdCardTool({ availablePaperSizes, busy, onSheetReady }: IdCardToolProps) {
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const frontInputRef = useRef<HTMLInputElement | null>(null);
  const backInputRef = useRef<HTMLInputElement | null>(null);

  const [front, setFront] = useState<SideState>(EMPTY_SIDE);
  const [back, setBack] = useState<SideState>(EMPTY_SIDE);
  const [grayscale, setGrayscale] = useState(true);
  const [showBorder, setShowBorder] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const layout = useMemo(() => computeIdFrontBackA4(85.6, 54.0, 16.0, 300), []);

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
      front.img,
      back.img,
      front.framing,
      back.framing,
      grayscale,
      showBorder,
      0.22,
    );
  }, [layout, front, back, grayscale, showBorder]);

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
        return { url: nextUrl, img, name: file.name, framing: DEFAULT_FRAMING };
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
      front.img,
      back.img,
      front.framing,
      back.framing,
      grayscale,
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

  return (
    <div className="tool-panel">
      <p className="muted">
        Places front &amp; back of standard ID cards (85.6 × 54 mm) centered on one A4 page at 300 DPI.
      </p>

      {localError && (
        <div className="alert alert-error" role="alert">
          {localError}
        </div>
      )}

      <div className="field-grid">
        <div className="id-slot-card">
          <div className="field-label">1. Front Side</div>
          {!front.img ? (
            <label htmlFor="id-front-input" className="upload-zone upload-zone-compact">
              <input
                ref={frontInputRef}
                id="id-front-input"
                type="file"
                accept=".jpg,.jpeg,.png,image/jpeg,image/png"
                onChange={(e) => void loadSide('front', e.target.files?.[0] ?? null)}
              />
              <span className="upload-title">+ Upload Front</span>
              <span className="upload-hint">JPG / PNG</span>
            </label>
          ) : (
            <div className="id-slot-filled">
              <div className="doc-name" title={front.name ?? undefined}>
                {front.name}
              </div>
              <label className="slider-label">
                <span>Zoom ({front.framing.zoom.toFixed(1)}×)</span>
                <input
                  type="range"
                  className="range-input"
                  min={1}
                  max={2.2}
                  step={0.05}
                  value={front.framing.zoom}
                  onChange={(e) => setSideZoom('front', Number(e.target.value))}
                />
              </label>
              <div className="id-slot-actions">
                <button type="button" className="btn-link" onClick={() => rotateSide('front')}>
                  Rotate 90°
                </button>
                <button type="button" className="btn-link" onClick={() => clearSide('front')}>
                  Remove
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="id-slot-card">
          <div className="field-label">2. Back Side</div>
          {!back.img ? (
            <label htmlFor="id-back-input" className="upload-zone upload-zone-compact">
              <input
                ref={backInputRef}
                id="id-back-input"
                type="file"
                accept=".jpg,.jpeg,.png,image/jpeg,image/png"
                onChange={(e) => void loadSide('back', e.target.files?.[0] ?? null)}
              />
              <span className="upload-title">+ Upload Back</span>
              <span className="upload-hint">JPG / PNG</span>
            </label>
          ) : (
            <div className="id-slot-filled">
              <div className="doc-name" title={back.name ?? undefined}>
                {back.name}
              </div>
              <label className="slider-label">
                <span>Zoom ({back.framing.zoom.toFixed(1)}×)</span>
                <input
                  type="range"
                  className="range-input"
                  min={1}
                  max={2.2}
                  step={0.05}
                  value={back.framing.zoom}
                  onChange={(e) => setSideZoom('back', Number(e.target.value))}
                />
              </label>
              <div className="id-slot-actions">
                <button type="button" className="btn-link" onClick={() => rotateSide('back')}>
                  Rotate 90°
                </button>
                <button type="button" className="btn-link" onClick={() => clearSide('back')}>
                  Remove
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="field">
        <span className="field-label">Print Style</span>
        <div className="segmented" role="group" aria-label="ID card print style">
          <button
            id="btn-id-bw"
            type="button"
            className={`seg-btn ${grayscale ? 'selected' : ''}`}
            onClick={() => setGrayscale(true)}
          >
            B&amp;W (Photocopy)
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

      <label className="check-row">
        <input type="checkbox" checked={showBorder} onChange={(e) => setShowBorder(e.target.checked)} />
        <span>Draw subtle border around front &amp; back card boxes</span>
      </label>

      <div className="sheet-preview-wrap">
        <canvas
          ref={previewCanvasRef}
          className="sheet-preview-canvas"
          aria-label="A4 ID card front and back layout preview"
        />
        <div className="preview-caption tabular">
          A4 Sheet • 85.6 × 54 mm ISO ID-1 • {layout.sheetWidthPx} × {layout.sheetHeightPx} px (300 DPI)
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
