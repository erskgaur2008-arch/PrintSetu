import { useEffect, useMemo, useRef, useState } from 'react';
import { buildBgRemovedCanvas } from './imageProcessing';
import type { PrintConfig } from './types';
import {
  ACCEPTANCE_DISCLAIMER,
  SHEET_SPECS,
  canvasToPngFile,
  computePassportSheet,
  drawPassportSheet,
  loadImageElement,
  type DrawableImage,
  type PassportPhotoPreset,
  type PhotoFraming,
} from './sheetLayout';

interface PassportPhotoToolProps {
  presets: PassportPhotoPreset[];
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

const BG_SWATCHES = [
  { hex: '#FFFFFF', label: 'White' },
  { hex: '#1D4ED8', label: 'Blue' },
  { hex: '#DBEAFE', label: 'Sky Blue' },
  { hex: '#E5E7EB', label: 'Light Grey' },
];

export function PassportPhotoTool({
  presets,
  availablePaperSizes,
  busy,
  onSheetReady,
}: PassportPhotoToolProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [presetCode, setPresetCode] = useState<string>(presets[0]?.code ?? 'in_domestic_35x45');
  const [sheetSize, setSheetSize] = useState<'4x6' | 'A4'>('4x6');
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [loadedImg, setLoadedImg] = useState<HTMLImageElement | null>(null);
  const [framing, setFraming] = useState<PhotoFraming>(DEFAULT_FRAMING);
  const [showCutGuides, setShowCutGuides] = useState(true);
  const [copies, setCopies] = useState<number>(6);
  const [removeBg, setRemoveBg] = useState(false);
  const [bgColor, setBgColor] = useState<string>(presets[0]?.defaultBackgroundHex ?? '#FFFFFF');
  const [bgTolerance, setBgTolerance] = useState<number>(40);
  const [generating, setGenerating] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const preset = useMemo(
    () => presets.find((p) => p.code === presetCode) ?? presets[0],
    [presets, presetCode],
  );

  const sheetSpec = SHEET_SPECS[sheetSize];
  const fullLayout = useMemo(
    () => computePassportSheet(preset, sheetSpec, 300),
    [preset, sheetSpec],
  );

  const effectiveCopies = Math.min(Math.max(1, copies), Math.max(1, fullLayout.maxPhotoCount));

  const layout = useMemo(
    () => computePassportSheet(preset, sheetSpec, 300, effectiveCopies),
    [preset, sheetSpec, effectiveCopies],
  );

  // Compute background-removed canvas locally when toggled on.
  const bgResult = useMemo(() => {
    if (!loadedImg || !removeBg) {
      return null;
    }
    return buildBgRemovedCanvas(
      loadedImg,
      { tolerance: bgTolerance, backgroundHex: bgColor, feather: true },
      900,
    );
  }, [loadedImg, removeBg, bgTolerance, bgColor]);

  const activeSource: DrawableImage | null = bgResult ? bgResult.canvas : loadedImg;

  useEffect(() => {
    return () => {
      if (photoUrl) URL.revokeObjectURL(photoUrl);
    };
  }, [photoUrl]);

  useEffect(() => {
    if (!previewCanvasRef.current || !activeSource) return;
    const previewScale = sheetSize === 'A4' ? 0.24 : 0.42;
    drawPassportSheet(
      previewCanvasRef.current,
      layout,
      activeSource,
      framing,
      removeBg ? bgColor : preset.defaultBackgroundHex,
      showCutGuides,
      previewScale,
    );
  }, [activeSource, layout, framing, removeBg, bgColor, preset.defaultBackgroundHex, showCutGuides, sheetSize]);

  const handleFileChange = async (file: File | null) => {
    if (!file) return;
    setLocalError(null);
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.jpg') && !lower.endsWith('.jpeg') && !lower.endsWith('.png')) {
      setLocalError('Please choose a JPG, JPEG, or PNG photo.');
      return;
    }
    if (file.size === 0 || file.size > 25 * 1024 * 1024) {
      setLocalError('Photo must be between 1 byte and 25 MB.');
      return;
    }

    const nextUrl = URL.createObjectURL(file);
    try {
      const img = await loadImageElement(nextUrl);
      setPhotoUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return nextUrl;
      });
      setLoadedImg(img);
      setFraming(DEFAULT_FRAMING);
    } catch (err: unknown) {
      URL.revokeObjectURL(nextUrl);
      setLocalError(err instanceof Error ? err.message : 'Could not load image.');
    } finally {
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const renderFullResolutionFile = async (): Promise<File> => {
    if (!loadedImg) {
      throw new Error('Please upload a portrait photo first.');
    }
    const source: DrawableImage = removeBg
      ? buildBgRemovedCanvas(
          loadedImg,
          { tolerance: bgTolerance, backgroundHex: bgColor, feather: true },
          1400,
        ).canvas
      : loadedImg;

    const exportCanvas = document.createElement('canvas');
    drawPassportSheet(
      exportCanvas,
      layout,
      source,
      framing,
      removeBg ? bgColor : preset.defaultBackgroundHex,
      showCutGuides,
      1,
    );
    const fileName = `passport-${preset.code}-${sheetSize}-${effectiveCopies}pcs.png`;
    return canvasToPngFile(exportCanvas, fileName);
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
      setLocalError(err instanceof Error ? err.message : 'Could not export PNG sheet.');
    } finally {
      setGenerating(false);
    }
  };

  const handleSendToPrint = async () => {
    setLocalError(null);
    setGenerating(true);
    try {
      const file = await renderFullResolutionFile();
      const matchedPaper = availablePaperSizes.find((s) => s.toLowerCase() === sheetSize.toLowerCase());
      await onSheetReady(file, {
        serviceCode: 'print',
        paperSize: matchedPaper ?? availablePaperSizes[0] ?? 'A4',
        colorMode: 'colour',
        orientation: 'portrait',
        duplexMode: 'simplex',
        scalingMode: 'actual',
        copies: 1,
        pageRange: 'all',
      });
    } catch (err: unknown) {
      setLocalError(err instanceof Error ? err.message : 'Could not prepare sheet for printing.');
    } finally {
      setGenerating(false);
    }
  };

  const quickCounts = Array.from(
    new Set([4, 6, 8, 12, fullLayout.maxPhotoCount].filter((n) => n <= fullLayout.maxPhotoCount)),
  ).sort((a, b) => a - b);

  return (
    <div className="tool-panel">
      <p className="muted">
        Upload one clear photo and arrange print-ready 300-DPI copies automatically. No login required.
      </p>

      {localError && (
        <div className="alert alert-error" role="alert">
          {localError}
        </div>
      )}

      {!loadedImg ? (
        <label htmlFor="passport-photo-input" className="upload-zone">
          <input
            ref={inputRef}
            id="passport-photo-input"
            type="file"
            accept=".jpg,.jpeg,.png,image/jpeg,image/png"
            onChange={(e) => void handleFileChange(e.target.files?.[0] ?? null)}
          />
          <span className="upload-title">Tap to choose portrait photo</span>
          <span className="upload-hint">JPG, JPEG, or PNG • Plain wall works best for background remover</span>
        </label>
      ) : (
        <>
          <div className="sheet-preview-wrap">
            <canvas
              ref={previewCanvasRef}
              className="sheet-preview-canvas"
              aria-label={`Passport photo ${sheetSize} sheet preview showing ${effectiveCopies} photos`}
            />
            <div className="preview-caption tabular">
              {sheetSpec.label} • {effectiveCopies} of {fullLayout.maxPhotoCount} photos • {layout.sheetWidthPx} ×{' '}
              {layout.sheetHeightPx} px (300 DPI)
            </div>
          </div>

          <div className="control-card">
            <div className="control-card-head">
              <label className="check-row" style={{ fontWeight: 700, color: 'var(--ink)' }}>
                <input
                  id="chk-passport-bg-remove"
                  type="checkbox"
                  checked={removeBg}
                  onChange={(e) => setRemoveBg(e.target.checked)}
                />
                <span>Remove &amp; Replace Background</span>
              </label>
              {removeBg && bgResult && (
                <span className="status-mini tabular">
                  {Math.round(bgResult.removedRatio * 100)}% cleared
                </span>
              )}
            </div>

            {removeBg && (
              <>
                <div className="swatch-row" role="group" aria-label="Replacement background colour">
                  {BG_SWATCHES.map((swatch) => (
                    <button
                      key={swatch.hex}
                      type="button"
                      className={`swatch-btn ${bgColor.toLowerCase() === swatch.hex.toLowerCase() ? 'selected' : ''}`}
                      onClick={() => setBgColor(swatch.hex)}
                      title={swatch.label}
                    >
                      <span
                        className="swatch-dot"
                        style={{ backgroundColor: swatch.hex }}
                        aria-hidden="true"
                      />
                      <span>{swatch.label}</span>
                    </button>
                  ))}
                </div>

                <label className="slider-label">
                  <span>Sensitivity ({bgTolerance})</span>
                  <input
                    id="range-bg-tolerance"
                    type="range"
                    className="range-input"
                    min={15}
                    max={80}
                    step={1}
                    value={bgTolerance}
                    onChange={(e) => setBgTolerance(Number(e.target.value))}
                  />
                </label>

                <span className="estimate-note">
                  Processed locally in your browser. Works best on plain or lightly textured walls.
                </span>
              </>
            )}
          </div>

          <div className="field-grid">
            <div className="field">
              <label className="field-label" htmlFor="select-passport-preset">
                Photo Size Preset
              </label>
              <select
                id="select-passport-preset"
                className="select"
                value={presetCode}
                onChange={(e) => {
                  const nextCode = e.target.value;
                  setPresetCode(nextCode);
                  const nextPreset = presets.find((p) => p.code === nextCode);
                  if (nextPreset) {
                    setBgColor(nextPreset.defaultBackgroundHex);
                  }
                }}
              >
                {presets.map((p) => (
                  <option key={p.code} value={p.code}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label className="field-label" htmlFor="select-passport-sheet">
                Sheet Paper Size
              </label>
              <select
                id="select-passport-sheet"
                className="select"
                value={sheetSize}
                onChange={(e) => {
                  const next = e.target.value as '4x6' | 'A4';
                  setSheetSize(next);
                  const nextMax = computePassportSheet(preset, SHEET_SPECS[next], 300).maxPhotoCount;
                  setCopies((prev) => Math.min(prev, nextMax));
                }}
              >
                <option value="4x6">4 × 6 in Photo Sheet</option>
                <option value="A4">A4 Sheet (210 × 297 mm)</option>
              </select>
            </div>
          </div>

          <div className="field">
            <span className="field-label">Photos on Sheet ({effectiveCopies})</span>
            <div className="chip-row">
              {quickCounts.map((count) => (
                <button
                  key={count}
                  type="button"
                  className={`mini-chip ${effectiveCopies === count ? 'selected' : ''}`}
                  onClick={() => setCopies(count)}
                >
                  {count === fullLayout.maxPhotoCount ? `Max (${count})` : count}
                </button>
              ))}
            </div>
            <input
              type="range"
              className="range-input"
              min={1}
              max={Math.max(1, fullLayout.maxPhotoCount)}
              value={effectiveCopies}
              aria-label="Number of photos on sheet"
              onChange={(e) => setCopies(Number(e.target.value))}
            />
          </div>

          <div className="control-card">
            <div className="control-card-head">
              <span className="field-label">Adjust Framing</span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn-link"
                  onClick={() =>
                    setFraming((p) => ({
                      ...p,
                      rotationDeg: ((p.rotationDeg + 90) % 360) as PhotoFraming['rotationDeg'],
                    }))
                  }
                >
                  Rotate 90°
                </button>
                <button type="button" className="btn-link" onClick={() => setFraming(DEFAULT_FRAMING)}>
                  Reset
                </button>
              </div>
            </div>

            <div className="slider-grid">
              <label className="slider-label">
                <span>Zoom ({framing.zoom.toFixed(1)}×)</span>
                <input
                  type="range"
                  className="range-input"
                  min={1}
                  max={2.5}
                  step={0.05}
                  value={framing.zoom}
                  onChange={(e) => setFraming((p) => ({ ...p, zoom: Number(e.target.value) }))}
                />
              </label>
              <label className="slider-label">
                <span>Vertical</span>
                <input
                  type="range"
                  className="range-input"
                  min={-1}
                  max={1}
                  step={0.05}
                  value={framing.offsetY}
                  onChange={(e) => setFraming((p) => ({ ...p, offsetY: Number(e.target.value) }))}
                />
              </label>
              <label className="slider-label">
                <span>Horizontal</span>
                <input
                  type="range"
                  className="range-input"
                  min={-1}
                  max={1}
                  step={0.05}
                  value={framing.offsetX}
                  onChange={(e) => setFraming((p) => ({ ...p, offsetX: Number(e.target.value) }))}
                />
              </label>
            </div>

            <label className="check-row">
              <input
                type="checkbox"
                checked={showCutGuides}
                onChange={(e) => setShowCutGuides(e.target.checked)}
              />
              <span>Show thin cut guide lines around each photo</span>
            </label>
          </div>

          <div className="alert alert-warning" style={{ fontSize: 12 }}>
            {preset.disclaimer || ACCEPTANCE_DISCLAIMER}
          </div>

          <div className="tool-actions">
            <label htmlFor="passport-photo-replace" className="btn btn-secondary" style={{ textAlign: 'center' }}>
              <input
                id="passport-photo-replace"
                type="file"
                accept=".jpg,.jpeg,.png,image/jpeg,image/png"
                style={{ display: 'none' }}
                onChange={(e) => void handleFileChange(e.target.files?.[0] ?? null)}
              />
              Change Photo
            </label>
            <button
              id="btn-passport-download"
              type="button"
              className="btn btn-secondary"
              disabled={generating || busy}
              onClick={() => void handleDownload()}
            >
              Download PNG
            </button>
          </div>

          <button
            id="btn-passport-send"
            type="button"
            className="btn btn-primary"
            disabled={generating || busy}
            onClick={() => void handleSendToPrint()}
          >
            {generating || busy ? 'Preparing 300-DPI Sheet…' : 'Use Sheet & Review Quote'}
          </button>
        </>
      )}
    </div>
  );
}
