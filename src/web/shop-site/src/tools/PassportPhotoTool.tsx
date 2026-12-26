import { useEffect, useMemo, useRef, useState } from 'react';
import { computePersonMask, renderBgRemovedFromMask } from './bgRemoval';
import type { PrintConfig } from './types';
import {
  ACCEPTANCE_DISCLAIMER,
  SHEET_ORDER,
  SHEET_SPECS,
  canvasToPngFile,
  computePassportSheet,
  drawPassportSheet,
  loadImageElement,
  type DrawableImage,
  type PassportPhotoPreset,
  type PhotoFraming,
  type SheetSizeId,
} from './sheetLayout';

const CUSTOM_PRESET_CODE = 'custom_mm';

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

interface CachedMask {
  baseCanvas: HTMLCanvasElement;
  personProb: Float32Array | null;
  maskWidth: number;
  maskHeight: number;
  engine: 'ai' | 'fallback';
}

export function PassportPhotoTool({
  presets,
  availablePaperSizes,
  busy,
  onSheetReady,
}: PassportPhotoToolProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [presetCode, setPresetCode] = useState<string>(presets[0]?.code ?? 'in_domestic_35x45');
  const [customWidthMm, setCustomWidthMm] = useState<number>(35);
  const [customHeightMm, setCustomHeightMm] = useState<number>(45);
  const [sheetSize, setSheetSize] = useState<SheetSizeId>('4x6');
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [loadedImg, setLoadedImg] = useState<HTMLImageElement | null>(null);
  const [framing, setFraming] = useState<PhotoFraming>(DEFAULT_FRAMING);
  const [showCutGuides, setShowCutGuides] = useState(true);
  const [copies, setCopies] = useState<number>(6);
  const [removeBg, setRemoveBg] = useState(false);
  const [bgColor, setBgColor] = useState<string>(presets[0]?.defaultBackgroundHex ?? '#FFFFFF');
  const [edgeCutoff, setEdgeCutoff] = useState<number>(0.5);
  const [fallbackTolerance, setFallbackTolerance] = useState<number>(42);
  const [cachedMask, setCachedMask] = useState<CachedMask | null>(null);
  const [segmenting, setSegmenting] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const clampedCustomW = Math.max(15, Math.min(280, Number.isFinite(customWidthMm) ? customWidthMm : 35));
  const clampedCustomH = Math.max(15, Math.min(400, Number.isFinite(customHeightMm) ? customHeightMm : 45));

  const preset = useMemo<PassportPhotoPreset>(() => {
    if (presetCode === CUSTOM_PRESET_CODE) {
      return {
        code: CUSTOM_PRESET_CODE,
        label: `Custom (${clampedCustomW} × ${clampedCustomH} mm)`,
        widthMm: clampedCustomW,
        heightMm: clampedCustomH,
        defaultBackgroundHex: bgColor,
        disclaimer: ACCEPTANCE_DISCLAIMER,
      };
    }
    return presets.find((p) => p.code === presetCode) ?? presets[0];
  }, [presets, presetCode, clampedCustomW, clampedCustomH, bgColor]);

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

  const ensureFittingSheet = (nextPreset: PassportPhotoPreset, preferredSheet: SheetSizeId) => {
    const fitsCurrent = computePassportSheet(nextPreset, SHEET_SPECS[preferredSheet], 300).maxPhotoCount > 0;
    if (fitsCurrent) return;
    const match = SHEET_ORDER.find(
      (id) => computePassportSheet(nextPreset, SHEET_SPECS[id], 300).maxPhotoCount > 0,
    );
    if (match) {
      setSheetSize(match);
      const nextMax = computePassportSheet(nextPreset, SHEET_SPECS[match], 300).maxPhotoCount;
      setCopies((prev) => Math.min(prev, Math.max(1, nextMax)));
    }
  };

  // Run on-device AI segmentation once per photo when user turns on Background Remover.
  useEffect(() => {
    if (!loadedImg || !removeBg || cachedMask) return;
    let cancelled = false;
    setSegmenting(true);
    setLocalError(null);

    void computePersonMask(loadedImg, 1024)
      .then((res) => {
        if (!cancelled) {
          setCachedMask(res);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setSegmenting(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [loadedImg, removeBg, cachedMask]);

  const bgResult = useMemo(() => {
    if (!loadedImg || !removeBg || !cachedMask) return null;
    return renderBgRemovedFromMask(
      cachedMask.baseCanvas,
      cachedMask.personProb,
      cachedMask.maskWidth,
      cachedMask.maskHeight,
      loadedImg,
      { backgroundHex: bgColor, cutoff: edgeCutoff, fallbackTolerance },
    );
  }, [loadedImg, removeBg, cachedMask, bgColor, edgeCutoff, fallbackTolerance]);

  const activeSource: DrawableImage | null = removeBg && bgResult ? bgResult.canvas : loadedImg;

  useEffect(() => {
    return () => {
      if (photoUrl) URL.revokeObjectURL(photoUrl);
    };
  }, [photoUrl]);

  useEffect(() => {
    if (!previewCanvasRef.current || !activeSource) return;
    const previewScale = Math.min(0.45, Math.max(0.18, 960 / layout.sheetHeightPx));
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
      setCachedMask(null);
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
    const source: DrawableImage = removeBg && bgResult ? bgResult.canvas : loadedImg;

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
    new Set(
      [1, 2, 4, 6, 8, 12, fullLayout.maxPhotoCount].filter(
        (n) => n >= 1 && n <= fullLayout.maxPhotoCount,
      ),
    ),
  )
    .sort((a, b) => a - b)
    .slice(0, 6);
  if (fullLayout.maxPhotoCount > 0 && !quickCounts.includes(fullLayout.maxPhotoCount)) {
    quickCounts[quickCounts.length - 1] = fullLayout.maxPhotoCount;
  }

  return (
    <div className="tool-panel">
      <p className="muted">
        Upload one clear photo and arrange print-ready 300-DPI copies automatically — passport, stamp, PAN, joint, wallet, 4R–8R, or custom size.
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
          <span className="upload-title">Tap to choose photo</span>
          <span className="upload-hint">JPG, JPEG, or PNG • AI cutout runs privately on your phone</span>
        </label>
      ) : (
        <>
          <div className="sheet-preview-wrap">
            <canvas
              ref={previewCanvasRef}
              className="sheet-preview-canvas"
              aria-label={`Photo print ${sheetSize} sheet preview showing ${effectiveCopies} photos`}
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
              {segmenting && <span className="status-mini">Loading AI…</span>}
              {!segmenting && removeBg && bgResult && (
                <span className={bgResult.engine === 'ai' ? 'status-mini ok' : 'status-mini'}>
                  {bgResult.engine === 'ai'
                    ? `AI Cutout (${Math.round(bgResult.removedRatio * 100)}%)`
                    : 'Offline Fallback'}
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

                {cachedMask?.engine === 'fallback' ? (
                  <label className="slider-label">
                    <span>Wall Sensitivity ({fallbackTolerance})</span>
                    <input
                      id="range-bg-tolerance"
                      type="range"
                      className="range-input"
                      min={15}
                      max={85}
                      step={1}
                      value={fallbackTolerance}
                      onChange={(e) => setFallbackTolerance(Number(e.target.value))}
                    />
                  </label>
                ) : (
                  <label className="slider-label">
                    <span>Edge Cutoff ({Math.round(edgeCutoff * 100)}%)</span>
                    <input
                      id="range-bg-cutoff"
                      type="range"
                      className="range-input"
                      min={0.2}
                      max={0.82}
                      step={0.02}
                      value={edgeCutoff}
                      onChange={(e) => setEdgeCutoff(Number(e.target.value))}
                    />
                  </label>
                )}

                <span className="estimate-note">
                  {segmenting
                    ? 'Downloading tiny on-device selfie model (~250 KB) — your photo never leaves your phone.'
                    : cachedMask?.engine === 'fallback'
                      ? 'AI model unreachable offline. Using plain-wall fallback — adjust sensitivity as needed.'
                      : 'On-device AI person cutout active. Your photo never leaves your phone.'}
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
                  if (nextCode === CUSTOM_PRESET_CODE) {
                    const customPreset: PassportPhotoPreset = {
                      code: CUSTOM_PRESET_CODE,
                      label: `Custom (${clampedCustomW} × ${clampedCustomH} mm)`,
                      widthMm: clampedCustomW,
                      heightMm: clampedCustomH,
                      defaultBackgroundHex: bgColor,
                      disclaimer: ACCEPTANCE_DISCLAIMER,
                    };
                    ensureFittingSheet(customPreset, sheetSize);
                    return;
                  }
                  const nextPreset = presets.find((p) => p.code === nextCode);
                  if (nextPreset) {
                    setBgColor(nextPreset.defaultBackgroundHex);
                    ensureFittingSheet(nextPreset, sheetSize);
                  }
                }}
              >
                {presets.map((p) => (
                  <option key={p.code} value={p.code}>
                    {p.label}
                  </option>
                ))}
                <option value={CUSTOM_PRESET_CODE}>Custom Size (W × H mm)…</option>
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
                  const next = e.target.value as SheetSizeId;
                  setSheetSize(next);
                  const nextMax = computePassportSheet(preset, SHEET_SPECS[next], 300).maxPhotoCount;
                  setCopies((prev) => Math.min(prev, Math.max(1, nextMax)));
                }}
              >
                {SHEET_ORDER.map((id) => {
                  const spec = SHEET_SPECS[id];
                  const fitCount = computePassportSheet(preset, spec, 300).maxPhotoCount;
                  return (
                    <option key={id} value={id} disabled={fitCount === 0}>
                      {spec.label} {fitCount > 0 ? `(up to ${fitCount})` : '(too small)'}
                    </option>
                  );
                })}
              </select>
            </div>
          </div>

          {presetCode === CUSTOM_PRESET_CODE && (
            <div className="control-card">
              <div className="control-card-head">
                <span className="field-label" style={{ margin: 0 }}>
                  Custom Photo Dimensions (mm)
                </span>
                <button
                  id="btn-photo-swap-dims"
                  type="button"
                  className="mini-chip"
                  onClick={() => {
                    const prevW = customWidthMm;
                    const prevH = customHeightMm;
                    setCustomWidthMm(prevH);
                    setCustomHeightMm(prevW);
                    ensureFittingSheet(
                      {
                        ...preset,
                        widthMm: Math.max(15, Math.min(280, prevH)),
                        heightMm: Math.max(15, Math.min(400, prevW)),
                      },
                      sheetSize,
                    );
                  }}
                >
                  Swap W ↔ H
                </button>
              </div>
              <div className="field-grid">
                <label className="field" htmlFor="input-photo-custom-w">
                  <span className="field-label">Width (mm)</span>
                  <input
                    id="input-photo-custom-w"
                    type="number"
                    className="input"
                    min={15}
                    max={280}
                    step={0.5}
                    value={customWidthMm}
                    onChange={(e) => {
                      const nextW = Number(e.target.value);
                      setCustomWidthMm(nextW);
                      if (Number.isFinite(nextW) && nextW >= 15) {
                        ensureFittingSheet(
                          { ...preset, widthMm: Math.min(280, nextW) },
                          sheetSize,
                        );
                      }
                    }}
                  />
                </label>
                <label className="field" htmlFor="input-photo-custom-h">
                  <span className="field-label">Height (mm)</span>
                  <input
                    id="input-photo-custom-h"
                    type="number"
                    className="input"
                    min={15}
                    max={400}
                    step={0.5}
                    value={customHeightMm}
                    onChange={(e) => {
                      const nextH = Number(e.target.value);
                      setCustomHeightMm(nextH);
                      if (Number.isFinite(nextH) && nextH >= 15) {
                        ensureFittingSheet(
                          { ...preset, heightMm: Math.min(400, nextH) },
                          sheetSize,
                        );
                      }
                    }}
                  />
                </label>
              </div>
              <span className="estimate-note">
                Supports 15–280 mm wide × 15–400 mm tall (e.g. 32 × 42, 40 × 50, 100 × 150 mm).
              </span>
            </div>
          )}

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
              disabled={generating || segmenting || busy}
              onClick={() => void handleDownload()}
            >
              Download PNG
            </button>
          </div>

          <button
            id="btn-passport-send"
            type="button"
            className="btn btn-primary"
            disabled={generating || segmenting || busy}
            onClick={() => void handleSendToPrint()}
          >
            {generating || busy ? 'Preparing 300-DPI Sheet…' : 'Use Sheet & Review Quote'}
          </button>
        </>
      )}
    </div>
  );
}
