import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ACCEPTED_IMAGE_INPUT,
  OUTPUT_FORMATS,
  convertImageFile,
  detectSupportedCanvasOutputFormats,
  getOutputFormatSpec,
  type OutputFormatId,
  type ResizeMode,
} from './imageConverter';
import { buildStoredZip, formatFileSize } from './photoFormTools';

const MAX_FILES = 20;

const MATTE_SWATCHES = [
  { hex: '#FFFFFF', label: 'White' },
  { hex: '#000000', label: 'Black' },
  { hex: '#E5E7EB', label: 'Grey' },
  { hex: '#1D4ED8', label: 'Blue' },
];

interface ConverterEntry {
  id: string;
  file: File;
  previewUrl: string | null;
  sourceExt: string;
  originalBytes: number;
  outputBlob: Blob | null;
  outputName: string;
  outputBytes: number | null;
  outWidth: number | null;
  outHeight: number | null;
  error: string | null;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function getFileExt(name: string): string {
  const parts = name.split('.');
  return parts.length > 1 ? parts[parts.length - 1].toUpperCase() : 'IMG';
}

export function ImageConverterTool() {
  const entriesRef = useRef<ConverterEntry[]>([]);
  const supportedFormats = useMemo(() => detectSupportedCanvasOutputFormats(), []);

  const [entries, setEntries] = useState<ConverterEntry[]>([]);
  const [format, setFormat] = useState<OutputFormatId>('webp');
  const [qualityPct, setQualityPct] = useState<number>(85);
  const [matteHex, setMatteHex] = useState<string>('#FFFFFF');
  const [resizeMode, setResizeMode] = useState<ResizeMode>('original');
  const [maxWidth, setMaxWidth] = useState<number>(1600);
  const [exactWidth, setExactWidth] = useState<number>(1200);
  const [exactHeight, setExactHeight] = useState<number>(1200);
  const [keepAspect, setKeepAspect] = useState<boolean>(true);
  const [converting, setConverting] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);

  entriesRef.current = entries;

  useEffect(() => {
    return () => {
      for (const e of entriesRef.current) {
        if (e.previewUrl) URL.revokeObjectURL(e.previewUrl);
      }
    };
  }, []);

  const activeSpec = getOutputFormatSpec(format);

  const handleFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setGlobalError(null);

    const remaining = Math.max(0, MAX_FILES - entries.length);
    if (remaining === 0) {
      setGlobalError(`Maximum ${MAX_FILES} images per batch. Clear some files to add more.`);
      return;
    }

    const picked = Array.from(fileList).slice(0, remaining);
    const next: ConverterEntry[] = picked.map((file, idx) => ({
      id: `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
      file,
      previewUrl: URL.createObjectURL(file),
      sourceExt: getFileExt(file.name),
      originalBytes: file.size,
      outputBlob: null,
      outputName: '',
      outputBytes: null,
      outWidth: null,
      outHeight: null,
      error: null,
    }));

    setEntries((prev) => [...prev, ...next]);
    if (fileList.length > remaining) {
      setGlobalError(`Added first ${remaining} images (max ${MAX_FILES} per batch).`);
    }
  };

  const removeEntry = (id: string) => {
    setEntries((prev) => {
      const target = prev.find((x) => x.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((x) => x.id !== id);
    });
  };

  const clearAll = () => {
    for (const e of entries) {
      if (e.previewUrl) URL.revokeObjectURL(e.previewUrl);
    }
    setEntries([]);
    setGlobalError(null);
  };

  const convertAll = async () => {
    if (entries.length === 0) return;
    setConverting(true);
    setGlobalError(null);

    const updated: ConverterEntry[] = [];
    for (const entry of entries) {
      try {
        const res = await convertImageFile(entry.file, {
          format,
          quality: qualityPct / 100,
          matteHex,
          resize:
            resizeMode === 'max_width'
              ? { mode: 'max_width', width: Math.max(16, maxWidth || 1600) }
              : resizeMode === 'exact'
                ? {
                    mode: 'exact',
                    width: Math.max(16, exactWidth || 1200),
                    height: Math.max(16, exactHeight || 1200),
                    keepAspect,
                  }
                : { mode: 'original' },
        });
        updated.push({
          ...entry,
          outputBlob: res.blob,
          outputName: res.outputName,
          outputBytes: res.outputBytes,
          outWidth: res.width,
          outHeight: res.height,
          error: null,
        });
      } catch (err: unknown) {
        updated.push({
          ...entry,
          outputBlob: null,
          outputBytes: null,
          outWidth: null,
          outHeight: null,
          error: err instanceof Error ? err.message : 'Conversion failed.',
        });
      }
    }

    setEntries(updated);
    setConverting(false);
  };

  const readyEntries = entries.filter((e) => e.outputBlob !== null);

  const downloadAllZip = async () => {
    if (readyEntries.length === 0) return;
    const zipItems: Array<{ name: string; data: Uint8Array }> = [];
    for (const entry of readyEntries) {
      const buf = new Uint8Array(await entry.outputBlob!.arrayBuffer());
      zipItems.push({ name: entry.outputName, data: buf });
    }
    const zipBlob = buildStoredZip(zipItems);
    downloadBlob(zipBlob, `converted-${activeSpec.extension}-${readyEntries.length}-files.zip`);
  };

  return (
    <div className="tool-panel">
      {globalError && (
        <div className="alert alert-error" role="alert">
          {globalError}
        </div>
      )}

      <label htmlFor="converter-file-input" className="upload-zone upload-zone-compact">
        <input
          id="converter-file-input"
          type="file"
          multiple
          accept={ACCEPTED_IMAGE_INPUT}
          onChange={(e) => {
            handleFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <span className="upload-title">
          {entries.length === 0 ? 'Tap to choose images' : '+ Add more images'}
        </span>
        <span className="upload-hint">JPG, PNG, WebP, GIF, BMP, AVIF, SVG, ICO, TIFF, HEIC • Max {MAX_FILES} files</span>
      </label>

      <div className="control-card">
        <div className="field">
          <span className="field-label">Convert To Format</span>
          <div className="chip-row" role="group" aria-label="Output format">
            {OUTPUT_FORMATS.map((spec) => {
              const supported = spec.alwaysSupported || supportedFormats[spec.id];
              return (
                <button
                  key={spec.id}
                  id={`btn-fmt-${spec.id}`}
                  type="button"
                  disabled={!supported}
                  title={supported ? spec.label : `${spec.shortLabel} encoding unavailable in this browser`}
                  className={`mini-chip ${format === spec.id ? 'selected' : ''}`}
                  onClick={() => setFormat(spec.id)}
                >
                  {spec.shortLabel}
                </button>
              );
            })}
          </div>
        </div>

        <label className="field" htmlFor="select-convert-format">
          <span className="field-label">Format Details</span>
          <select
            id="select-convert-format"
            className="select"
            value={format}
            onChange={(e) => setFormat(e.target.value as OutputFormatId)}
          >
            {OUTPUT_FORMATS.map((spec) => {
              const supported = spec.alwaysSupported || supportedFormats[spec.id];
              return (
                <option key={spec.id} value={spec.id} disabled={!supported}>
                  {spec.label}
                  {supported ? '' : ' (Not supported by this browser)'}
                </option>
              );
            })}
          </select>
        </label>

        {activeSpec.lossy && (
          <label className="field" htmlFor="range-convert-quality">
            <span className="field-label">
              Quality: <strong className="tabular">{qualityPct}%</strong>
            </span>
            <input
              id="range-convert-quality"
              type="range"
              min={15}
              max={100}
              step={1}
              value={qualityPct}
              onChange={(e) => setQualityPct(Number(e.target.value))}
            />
          </label>
        )}

        {activeSpec.usesMatte && (
          <div className="field">
            <span className="field-label">Background Fill (for transparent images)</span>
            <div className="chip-row" style={{ alignItems: 'center' }}>
              {MATTE_SWATCHES.map((sw) => (
                <button
                  key={sw.hex}
                  type="button"
                  className={`mini-chip ${matteHex.toUpperCase() === sw.hex ? 'selected' : ''}`}
                  onClick={() => setMatteHex(sw.hex)}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      width: 11,
                      height: 11,
                      borderRadius: 999,
                      background: sw.hex,
                      border: '1px solid rgba(0,0,0,0.2)',
                    }}
                  />
                  {sw.label}
                </button>
              ))}
              <input
                type="color"
                aria-label="Custom background fill colour"
                value={matteHex}
                onChange={(e) => setMatteHex(e.target.value)}
                style={{ width: 32, height: 28, padding: 0, border: '1px solid #d1d5db', borderRadius: 6 }}
              />
            </div>
          </div>
        )}

        <div className="field-grid">
          <label className="field" htmlFor="select-convert-resize">
            <span className="field-label">Resize</span>
            <select
              id="select-convert-resize"
              className="select"
              value={resizeMode}
              onChange={(e) => setResizeMode(e.target.value as ResizeMode)}
            >
              <option value="original">Original Size</option>
              <option value="max_width">Max Width (px)</option>
              <option value="exact">Exact W × H (px)</option>
            </select>
          </label>

          {resizeMode === 'max_width' && (
            <label className="field" htmlFor="input-convert-maxw">
              <span className="field-label">Max Width (px)</span>
              <input
                id="input-convert-maxw"
                type="number"
                className="input"
                min={16}
                max={8000}
                value={maxWidth}
                onChange={(e) => setMaxWidth(Number(e.target.value))}
              />
            </label>
          )}
        </div>

        {resizeMode === 'exact' && (
          <div className="field-grid">
            <label className="field" htmlFor="input-convert-w">
              <span className="field-label">Width (px)</span>
              <input
                id="input-convert-w"
                type="number"
                className="input"
                min={16}
                max={8000}
                value={exactWidth}
                onChange={(e) => setExactWidth(Number(e.target.value))}
              />
            </label>
            <label className="field" htmlFor="input-convert-h">
              <span className="field-label">Height (px)</span>
              <input
                id="input-convert-h"
                type="number"
                className="input"
                min={16}
                max={8000}
                value={exactHeight}
                onChange={(e) => setExactHeight(Number(e.target.value))}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={keepAspect}
                onChange={(e) => setKeepAspect(e.target.checked)}
              />
              Keep aspect ratio (fit inside box)
            </label>
          </div>
        )}
      </div>

      {entries.length > 0 && (
        <>
          <div className="tool-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={converting}
              onClick={clearAll}
            >
              Clear All ({entries.length})
            </button>
            <button
              id="btn-convert-run"
              type="button"
              className="btn btn-primary"
              disabled={converting}
              onClick={() => void convertAll()}
            >
              {converting
                ? 'Converting…'
                : `Convert ${entries.length} ${entries.length === 1 ? 'File' : 'Files'} to ${activeSpec.shortLabel}`}
            </button>
          </div>

          {readyEntries.length > 1 && (
            <button
              id="btn-convert-zip"
              type="button"
              className="btn btn-secondary"
              onClick={() => void downloadAllZip()}
            >
              Download All as ZIP ({readyEntries.length} {activeSpec.shortLabel} files)
            </button>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {entries.map((entry) => {
              const deltaPct =
                entry.outputBytes !== null && entry.originalBytes > 0
                  ? Math.round((1 - entry.outputBytes / entry.originalBytes) * 100)
                  : null;
              return (
                <div key={entry.id} className="control-card" style={{ gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    {entry.previewUrl && (
                      <img
                        src={entry.previewUrl}
                        alt=""
                        style={{
                          width: 44,
                          height: 44,
                          objectFit: 'cover',
                          borderRadius: 8,
                          border: '1px solid #e5e7eb',
                          flexShrink: 0,
                          background: '#f9fafb',
                        }}
                      />
                    )}
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <div className="doc-name" title={entry.file.name}>
                          {entry.file.name}
                        </div>
                        <span className={`status-mini ${entry.outputBlob ? 'ok' : ''}`}>
                          {entry.error
                            ? 'Error'
                            : entry.outputBlob
                              ? `${entry.sourceExt} → ${activeSpec.shortLabel}`
                              : entry.sourceExt}
                        </span>
                      </div>
                      <div className="estimate-note tabular">
                        {formatFileSize(entry.originalBytes)}
                        {entry.outputBytes !== null && (
                          <>
                            {' '}→ <strong>{formatFileSize(entry.outputBytes)}</strong>
                            {deltaPct !== null && (
                              <> {deltaPct > 0 ? `(-${deltaPct}%)` : deltaPct < 0 ? `(+${Math.abs(deltaPct)}%)` : '(0%)'}</>
                            )}
                            {entry.outWidth && entry.outHeight ? ` • ${entry.outWidth}×${entry.outHeight} px` : ''}
                          </>
                        )}
                      </div>
                      {entry.error && (
                        <div style={{ fontSize: 12, color: '#b91c1c', marginTop: 2 }}>{entry.error}</div>
                      )}
                    </div>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <button type="button" className="btn-link" onClick={() => removeEntry(entry.id)}>
                      Remove
                    </button>
                    {entry.outputBlob && (
                      <button
                        type="button"
                        className="mini-chip selected"
                        onClick={() => downloadBlob(entry.outputBlob!, entry.outputName)}
                      >
                        Download .{activeSpec.extension}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
