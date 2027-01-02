import { useEffect, useMemo, useRef, useState } from 'react';
import { computePersonMask, renderBgRemovedFromMask } from './bgRemoval';
import { buildStoredZip } from './photoFormTools';
import type { PrintConfig } from './types';
import {
  ACCEPTANCE_DISCLAIMER,
  SHEET_ORDER,
  SHEET_SPECS,
  canvasToPngFile,
  computePassportSheet,
  drawPassportSheetItems,
  loadImageElement,
  paginateMultiPhotoSlots,
  type DrawableImage,
  type PassportPhotoPreset,
  type PassportSheetItem,
  type PhotoFraming,
  type SheetSizeId,
} from './sheetLayout';

const CUSTOM_PRESET_CODE = 'custom_mm';
const MAX_PHOTOS = 12;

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

interface PhotoEntry {
  id: string;
  name: string;
  url: string;
  img: HTMLImageElement;
  copies: number;
  framing: PhotoFraming;
  cachedMask: CachedMask | null;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function PassportPhotoTool({
  presets,
  availablePaperSizes,
  busy,
  onSheetReady,
}: PassportPhotoToolProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const addMoreRef = useRef<HTMLInputElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const photosRef = useRef<PhotoEntry[]>([]);

  const [presetCode, setPresetCode] = useState<string>(presets[0]?.code ?? 'in_domestic_35x45');
  const [customWidthMm, setCustomWidthMm] = useState<number>(35);
  const [customHeightMm, setCustomHeightMm] = useState<number>(45);
  const [sheetSize, setSheetSize] = useState<SheetSizeId>('4x6');
  const [photos, setPhotos] = useState<PhotoEntry[]>([]);
  const [activePhotoId, setActivePhotoId] = useState<string | null>(null);
  const [activeSheetIdx, setActiveSheetIdx] = useState<number>(0);
  const [showCutGuides, setShowCutGuides] = useState(true);
  const [removeBg, setRemoveBg] = useState(false);
  const [bgColor, setBgColor] = useState<string>(presets[0]?.defaultBackgroundHex ?? '#FFFFFF');
  const [edgeCutoff, setEdgeCutoff] = useState<number>(0.5);
  const [fallbackTolerance, setFallbackTolerance] = useState<number>(42);
  const [segmentingId, setSegmentingId] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  photosRef.current = photos;

  // Revoke object URLs on unmount only.
  useEffect(() => {
    return () => {
      for (const p of photosRef.current) {
        URL.revokeObjectURL(p.url);
      }
    };
  }, []);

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
  const maxPerSheet = Math.max(1, fullLayout.maxPhotoCount);

  const activePhoto = useMemo(
    () => photos.find((p) => p.id === activePhotoId) ?? photos[0] ?? null,
    [photos, activePhotoId],
  );

  // Paginate all photos & copies across 1 or more sheets automatically.
  const sheetSlotIds = useMemo(
    () => paginateMultiPhotoSlots(photos.map((p) => ({ id: p.id, copies: p.copies })), maxPerSheet),
    [photos, maxPerSheet],
  );

  const totalCopies = useMemo(
    () => photos.reduce((sum, p) => sum + p.copies, 0),
    [photos],
  );

  const safeSheetIdx = Math.min(Math.max(0, activeSheetIdx), Math.max(0, sheetSlotIds.length - 1));
  const currentSheetIds = sheetSlotIds[safeSheetIdx] ?? [];

  const currentLayout = useMemo(
    () => computePassportSheet(preset, sheetSpec, 300, Math.max(1, currentSheetIds.length)),
    [preset, sheetSpec, currentSheetIds.length],
  );

  const ensureFittingSheet = (nextPreset: PassportPhotoPreset, preferredSheet: SheetSizeId) => {
    const fitsCurrent = computePassportSheet(nextPreset, SHEET_SPECS[preferredSheet], 300).maxPhotoCount > 0;
    if (fitsCurrent) return;
    const match = SHEET_ORDER.find(
      (id) => computePassportSheet(nextPreset, SHEET_SPECS[id], 300).maxPhotoCount > 0,
    );
    if (match) {
      setSheetSize(match);
    }
  };

  // Run on-device AI segmentation lazily for each photo lacking a cached mask when removeBg is enabled.
  useEffect(() => {
    if (!removeBg || segmentingId) return;
    const nextPhoto = photos.find((p) => !p.cachedMask);
    if (!nextPhoto) return;

    let cancelled = false;
    setSegmentingId(nextPhoto.id);
    setLocalError(null);

    void computePersonMask(nextPhoto.img, 1024)
      .then((res) => {
        if (cancelled) return;
        setPhotos((prev) =>
          prev.map((p) => (p.id === nextPhoto.id ? { ...p, cachedMask: res } : p)),
        );
      })
      .finally(() => {
        if (!cancelled) {
          setSegmentingId(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [removeBg, photos, segmentingId]);

  const processedMap = useMemo(() => {
    const map = new Map<string, { canvas: DrawableImage; engine?: 'ai' | 'fallback'; removedRatio?: number }>();
    for (const p of photos) {
      if (removeBg && p.cachedMask) {
        const res = renderBgRemovedFromMask(
          p.cachedMask.baseCanvas,
          p.cachedMask.personProb,
          p.cachedMask.maskWidth,
          p.cachedMask.maskHeight,
          p.img,
          { backgroundHex: bgColor, cutoff: edgeCutoff, fallbackTolerance },
        );
        map.set(p.id, { canvas: res.canvas, engine: res.engine, removedRatio: res.removedRatio });
      } else {
        map.set(p.id, { canvas: p.img });
      }
    }
    return map;
  }, [photos, removeBg, bgColor, edgeCutoff, fallbackTolerance]);

  useEffect(() => {
    if (!previewCanvasRef.current || currentSheetIds.length === 0) return;
    const photoLookup = new Map(photos.map((p) => [p.id, p]));
    const slots: PassportSheetItem[] = [];
    for (const id of currentSheetIds) {
      const p = photoLookup.get(id);
      if (!p) continue;
      const src = processedMap.get(id)?.canvas ?? p.img;
      slots.push({
        img: src,
        framing: p.framing,
        backgroundHex: removeBg ? bgColor : preset.defaultBackgroundHex,
      });
    }
    const previewScale = Math.min(0.45, Math.max(0.18, 960 / currentLayout.sheetHeightPx));
    drawPassportSheetItems(previewCanvasRef.current, currentLayout, slots, showCutGuides, previewScale);
  }, [currentSheetIds, currentLayout, photos, processedMap, removeBg, bgColor, preset.defaultBackgroundHex, showCutGuides]);

  const handleFilesAdded = async (fileList: FileList | null, replaceExisting = false) => {
    if (!fileList || fileList.length === 0) return;
    setLocalError(null);
    const files = Array.from(fileList);
    const remainingSlots = replaceExisting ? MAX_PHOTOS : MAX_PHOTOS - photos.length;
    if (remainingSlots <= 0) {
      setLocalError(`Maximum ${MAX_PHOTOS} photos at once.`);
      return;
    }

    const accepted = files.slice(0, remainingSlots);
    const validEntries: PhotoEntry[] = [];
    const defaultCopies =
      replaceExisting && accepted.length === 1
        ? Math.min(6, maxPerSheet)
        : Math.max(1, Math.min(4, Math.floor(maxPerSheet / (replaceExisting ? accepted.length : photos.length + accepted.length)) || 1));

    for (const file of accepted) {
      const lower = file.name.toLowerCase();
      if (!lower.endsWith('.jpg') && !lower.endsWith('.jpeg') && !lower.endsWith('.png') && !lower.endsWith('.webp')) {
        setLocalError('Unsupported file skipped — use JPG, PNG, or WebP.');
        continue;
      }
      if (file.size === 0 || file.size > 25 * 1024 * 1024) {
        setLocalError('Each photo must be under 25 MB.');
        continue;
      }
      const url = URL.createObjectURL(file);
      try {
        const img = await loadImageElement(url);
        validEntries.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: file.name,
          url,
          img,
          copies: defaultCopies,
          framing: DEFAULT_FRAMING,
          cachedMask: null,
        });
      } catch {
        URL.revokeObjectURL(url);
        setLocalError(`Could not decode "${file.name}".`);
      }
    }

    if (validEntries.length === 0) {
      if (inputRef.current) inputRef.current.value = '';
      if (addMoreRef.current) addMoreRef.current.value = '';
      return;
    }

    setPhotos((prev) => {
      if (replaceExisting) {
        for (const p of prev) URL.revokeObjectURL(p.url);
        return validEntries;
      }
      return [...prev, ...validEntries];
    });
    setActivePhotoId(validEntries[0].id);
    setActiveSheetIdx(0);
    if (inputRef.current) inputRef.current.value = '';
    if (addMoreRef.current) addMoreRef.current.value = '';
  };

  const removePhoto = (id: string) => {
    setPhotos((prev) => {
      const target = prev.find((p) => p.id === id);
      if (target) URL.revokeObjectURL(target.url);
      const next = prev.filter((p) => p.id !== id);
      if (activePhotoId === id) {
        setActivePhotoId(next[0]?.id ?? null);
      }
      return next;
    });
  };

  const updateActivePhoto = (updater: (p: PhotoEntry) => PhotoEntry) => {
    if (!activePhoto) return;
    setPhotos((prev) => prev.map((p) => (p.id === activePhoto.id ? updater(p) : p)));
  };

  const updatePhotoCopies = (id: string, nextCopies: number) => {
    const clamped = Math.max(1, Math.min(Math.max(1, maxPerSheet * 4), Math.floor(nextCopies)));
    setPhotos((prev) => prev.map((p) => (p.id === id ? { ...p, copies: clamped } : p)));
  };

  const distributeEvenly = () => {
    if (photos.length === 0) return;
    const perPhoto = Math.max(1, Math.floor(maxPerSheet / photos.length));
    setPhotos((prev) => prev.map((p) => ({ ...p, copies: perPhoto })));
    setActiveSheetIdx(0);
  };

  const renderSheetFile = async (sheetIdx: number): Promise<File> => {
    const ids = sheetSlotIds[sheetIdx] ?? [];
    if (ids.length === 0) {
      throw new Error('Please upload at least one photo first.');
    }
    const photoLookup = new Map(photos.map((p) => [p.id, p]));
    const slots: PassportSheetItem[] = [];
    for (const id of ids) {
      const p = photoLookup.get(id);
      if (!p) continue;
      slots.push({
        img: processedMap.get(id)?.canvas ?? p.img,
        framing: p.framing,
        backgroundHex: removeBg ? bgColor : preset.defaultBackgroundHex,
      });
    }
    const sheetLayout = computePassportSheet(preset, sheetSpec, 300, slots.length);
    const exportCanvas = document.createElement('canvas');
    drawPassportSheetItems(exportCanvas, sheetLayout, slots, showCutGuides, 1);
    const suffix = sheetSlotIds.length > 1 ? `-sheet${sheetIdx + 1}` : '';
    const fileName = `passport-${preset.code}-${sheetSize}-${slots.length}pcs${suffix}.png`;
    return canvasToPngFile(exportCanvas, fileName);
  };

  const handleDownloadActive = async () => {
    setLocalError(null);
    setGenerating(true);
    try {
      const file = await renderSheetFile(safeSheetIdx);
      downloadBlob(file, file.name);
    } catch (err: unknown) {
      setLocalError(err instanceof Error ? err.message : 'Could not export PNG sheet.');
    } finally {
      setGenerating(false);
    }
  };

  const handleDownloadAllZip = async () => {
    setLocalError(null);
    setGenerating(true);
    try {
      const entries: Array<{ name: string; data: Uint8Array }> = [];
      for (let i = 0; i < sheetSlotIds.length; i += 1) {
        const file = await renderSheetFile(i);
        entries.push({ name: file.name, data: new Uint8Array(await file.arrayBuffer()) });
      }
      const zip = buildStoredZip(entries);
      downloadBlob(zip, `passport-${preset.code}-${sheetSize}-${sheetSlotIds.length}sheets.zip`);
    } catch (err: unknown) {
      setLocalError(err instanceof Error ? err.message : 'Could not build ZIP.');
    } finally {
      setGenerating(false);
    }
  };

  const handleSendToPrint = async () => {
    setLocalError(null);
    setGenerating(true);
    try {
      const file = await renderSheetFile(safeSheetIdx);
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

  const activeProcessed = activePhoto ? processedMap.get(activePhoto.id) : null;
  const isSegmenting = Boolean(segmentingId);

  const quickCounts = Array.from(
    new Set([1, 2, 4, 6, 8, 12, maxPerSheet].filter((n) => n >= 1 && n <= maxPerSheet)),
  )
    .sort((a, b) => a - b)
    .slice(0, 6);
  if (maxPerSheet > 0 && !quickCounts.includes(maxPerSheet)) {
    quickCounts[quickCounts.length - 1] = maxPerSheet;
  }

  return (
    <div className="tool-panel">
      {localError && (
        <div className="alert alert-error" role="alert">
          {localError}
        </div>
      )}

      {photos.length === 0 ? (
        <label htmlFor="passport-photo-input" className="upload-zone">
          <input
            ref={inputRef}
            id="passport-photo-input"
            type="file"
            multiple
            accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
            onChange={(e) => void handleFilesAdded(e.target.files, true)}
          />
          <span className="upload-title">Tap to choose 1 or more photos</span>
          <span className="upload-hint">JPG, PNG, or WebP • Up to {MAX_PHOTOS} photos</span>
        </label>
      ) : (
        <>
          <div className="sheet-preview-wrap">
            <canvas
              ref={previewCanvasRef}
              className="sheet-preview-canvas"
              aria-label={`Photo print ${sheetSize} sheet preview showing ${currentSheetIds.length} photos`}
            />
            <div className="preview-caption tabular">
              {sheetSpec.label} • {currentSheetIds.length} of {maxPerSheet} on sheet
              {sheetSlotIds.length > 1 ? ` • Sheet ${safeSheetIdx + 1}/${sheetSlotIds.length}` : ''}
            </div>
            {sheetSlotIds.length > 1 && (
              <div className="chip-row" role="group" aria-label="Sheet pages">
                {sheetSlotIds.map((_, idx) => (
                  <button
                    key={idx}
                    type="button"
                    className={`mini-chip ${safeSheetIdx === idx ? 'selected' : ''}`}
                    onClick={() => setActiveSheetIdx(idx)}
                  >
                    Sheet {idx + 1}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="control-card">
            <div className="control-card-head">
              <span className="field-label" style={{ margin: 0 }}>
                Photos ({photos.length}/{MAX_PHOTOS}) • {totalCopies} total copies
              </span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {photos.length > 1 && (
                  <button type="button" className="mini-chip" onClick={distributeEvenly}>
                    Fit 1 Sheet
                  </button>
                )}
                {photos.length < MAX_PHOTOS && (
                  <label htmlFor="passport-photo-add" className="mini-chip selected" style={{ cursor: 'pointer', margin: 0 }}>
                    <input
                      ref={addMoreRef}
                      id="passport-photo-add"
                      type="file"
                      multiple
                      accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                      style={{ display: 'none' }}
                      onChange={(e) => void handleFilesAdded(e.target.files, false)}
                    />
                    + Add Photos
                  </label>
                )}
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                gap: 8,
                overflowX: 'auto',
                paddingBottom: 4,
              }}
            >
              {photos.map((p) => {
                const isSelected = activePhoto?.id === p.id;
                return (
                  <div
                    key={p.id}
                    style={{
                      position: 'relative',
                      flexShrink: 0,
                      width: 78,
                      borderRadius: 10,
                      border: isSelected ? '2px solid var(--accent, #0f5c52)' : '1px solid var(--border, #e2e8f0)',
                      background: 'var(--surface, #ffffff)',
                      padding: 4,
                      cursor: 'pointer',
                    }}
                    onClick={() => setActivePhotoId(p.id)}
                  >
                    <img
                      src={p.url}
                      alt={p.name}
                      style={{ width: '100%', height: 74, objectFit: 'cover', borderRadius: 6, display: 'block' }}
                    />
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        marginTop: 4,
                        gap: 2,
                      }}
                    >
                      <button
                        type="button"
                        aria-label={`Decrease copies for ${p.name}`}
                        className="btn-link"
                        style={{ padding: '0 4px', fontSize: 13 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          updatePhotoCopies(p.id, p.copies - 1);
                        }}
                      >
                        −
                      </button>
                      <span className="tabular" style={{ fontSize: 11, fontWeight: 700 }}>
                        ×{p.copies}
                      </span>
                      <button
                        type="button"
                        aria-label={`Increase copies for ${p.name}`}
                        className="btn-link"
                        style={{ padding: '0 4px', fontSize: 13 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          updatePhotoCopies(p.id, p.copies + 1);
                        }}
                      >
                        +
                      </button>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove ${p.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        removePhoto(p.id);
                      }}
                      style={{
                        position: 'absolute',
                        top: -6,
                        right: -6,
                        width: 20,
                        height: 20,
                        borderRadius: 999,
                        border: 'none',
                        background: '#b42318',
                        color: '#fff',
                        fontSize: 12,
                        fontWeight: 700,
                        lineHeight: 1,
                        cursor: 'pointer',
                        padding: 0,
                      }}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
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
              {isSegmenting && <span className="status-mini">Processing…</span>}
              {!isSegmenting && removeBg && activeProcessed?.engine && (
                <span className={activeProcessed.engine === 'ai' ? 'status-mini ok' : 'status-mini'}>
                  {activeProcessed.engine === 'ai'
                    ? `AI Cutout (${Math.round((activeProcessed.removedRatio ?? 0) * 100)}%)`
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

                {activePhoto?.cachedMask?.engine === 'fallback' ? (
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
                  setSheetSize(e.target.value as SheetSizeId);
                  setActiveSheetIdx(0);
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
            </div>
          )}

          {activePhoto && (
            <div className="field">
              <span className="field-label">
                Copies for {photos.length > 1 ? `"${activePhoto.name}"` : 'Sheet'} ({activePhoto.copies})
              </span>
              <div className="chip-row">
                {quickCounts.map((count) => (
                  <button
                    key={count}
                    type="button"
                    className={`mini-chip ${activePhoto.copies === count ? 'selected' : ''}`}
                    onClick={() => updatePhotoCopies(activePhoto.id, count)}
                  >
                    {count === maxPerSheet ? `Max (${count})` : count}
                  </button>
                ))}
              </div>
            </div>
          )}

          {activePhoto && (
            <div className="control-card">
              <div className="control-card-head">
                <span className="field-label">
                  Adjust Framing{photos.length > 1 ? ` — ${activePhoto.name}` : ''}
                </span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() =>
                      updateActivePhoto((p) => ({
                        ...p,
                        framing: {
                          ...p.framing,
                          rotationDeg: ((p.framing.rotationDeg + 90) % 360) as PhotoFraming['rotationDeg'],
                        },
                      }))
                    }
                  >
                    Rotate 90°
                  </button>
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => updateActivePhoto((p) => ({ ...p, framing: DEFAULT_FRAMING }))}
                  >
                    Reset
                  </button>
                </div>
              </div>

              <div className="slider-grid">
                <label className="slider-label">
                  <span>Zoom ({activePhoto.framing.zoom.toFixed(1)}×)</span>
                  <input
                    type="range"
                    className="range-input"
                    min={1}
                    max={2.5}
                    step={0.05}
                    value={activePhoto.framing.zoom}
                    onChange={(e) =>
                      updateActivePhoto((p) => ({
                        ...p,
                        framing: { ...p.framing, zoom: Number(e.target.value) },
                      }))
                    }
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
                    value={activePhoto.framing.offsetY}
                    onChange={(e) =>
                      updateActivePhoto((p) => ({
                        ...p,
                        framing: { ...p.framing, offsetY: Number(e.target.value) },
                      }))
                    }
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
                    value={activePhoto.framing.offsetX}
                    onChange={(e) =>
                      updateActivePhoto((p) => ({
                        ...p,
                        framing: { ...p.framing, offsetX: Number(e.target.value) },
                      }))
                    }
                  />
                </label>
              </div>

              <label className="check-row">
                <input
                  type="checkbox"
                  checked={showCutGuides}
                  onChange={(e) => setShowCutGuides(e.target.checked)}
                />
                <span>Show cut guide lines</span>
              </label>
            </div>
          )}

          <div className="tool-actions">
            <label htmlFor="passport-photo-replace" className="btn btn-secondary" style={{ textAlign: 'center' }}>
              <input
                id="passport-photo-replace"
                type="file"
                multiple
                accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                style={{ display: 'none' }}
                onChange={(e) => void handleFilesAdded(e.target.files, true)}
              />
              Replace Photos
            </label>
            {sheetSlotIds.length > 1 ? (
              <button
                id="btn-passport-download-zip"
                type="button"
                className="btn btn-secondary"
                disabled={generating || isSegmenting || busy}
                onClick={() => void handleDownloadAllZip()}
              >
                Download All (ZIP)
              </button>
            ) : (
              <button
                id="btn-passport-download"
                type="button"
                className="btn btn-secondary"
                disabled={generating || isSegmenting || busy}
                onClick={() => void handleDownloadActive()}
              >
                Download PNG
              </button>
            )}
          </div>

          {sheetSlotIds.length > 1 && (
            <button
              id="btn-passport-download"
              type="button"
              className="btn btn-secondary"
              disabled={generating || isSegmenting || busy}
              onClick={() => void handleDownloadActive()}
            >
              Download Sheet {safeSheetIdx + 1} PNG
            </button>
          )}

          <button
            id="btn-passport-send"
            type="button"
            className="btn btn-primary"
            disabled={generating || isSegmenting || busy}
            onClick={() => void handleSendToPrint()}
          >
            {generating || busy
              ? 'Preparing Sheet…'
              : sheetSlotIds.length > 1
                ? `Use Sheet ${safeSheetIdx + 1} & Review Quote`
                : 'Use Sheet & Review Quote'}
          </button>
        </>
      )}
    </div>
  );
}
