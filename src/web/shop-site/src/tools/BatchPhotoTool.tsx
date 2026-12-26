import { useEffect, useState } from 'react';
import { imageToCanvas } from './imageProcessing';
import {
  buildStoredZip,
  compressCanvasToTargetKb,
  drawNameDateStampCanvas,
  extensionForMime,
  formatFileSize,
  resizeCanvasToSpec,
  type DateStampFormat,
  type OutputImageMime,
} from './photoFormTools';
import { loadImageElement } from './sheetLayout';

interface BatchPhotoItem {
  id: string;
  originalName: string;
  originalBytes: number;
  url: string;
  img: HTMLImageElement;
  customName: string;
  customDate: string;
  previewUrl: string | null;
  outputBytes: number | null;
  outputWidth: number | null;
  outputHeight: number | null;
  outputBlob: Blob | null;
  outputFileName: string;
}

const SIZE_PRESETS = [
  { id: 'keep', label: 'Keep Original', width: 0, height: 0 },
  { id: '35x45', label: '35 × 45 mm (413 × 531 px)', width: 413, height: 531 },
  { id: 'ssc_200x230', label: 'SSC / Form (200 × 230 px)', width: 200, height: 230 },
  { id: '300x400', label: 'Standard Portrait (300 × 400 px)', width: 300, height: 400 },
  { id: '2x2in', label: '2 × 2 in / OCI (600 × 600 px)', width: 600, height: 600 },
] as const;

const KB_PRESETS = [0, 20, 50, 100, 200] as const;

function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function BatchPhotoTool() {
  const [items, setItems] = useState<BatchPhotoItem[]>([]);
  const [sharedName, setSharedName] = useState('');
  const [sharedDate, setSharedDate] = useState<string>(todayIso);
  const [dateLabel, setDateLabel] = useState<'DOP:' | 'Date:' | ''>('DOP:');
  const [dateFormat, setDateFormat] = useState<DateStampFormat>('dd-mm-yyyy');
  const [uppercaseName, setUppercaseName] = useState(true);
  const [stripMode, setStripMode] = useState<'extend' | 'overlay'>('extend');
  const [dividerLine, setDividerLine] = useState(true);
  const [sizePresetId, setSizePresetId] = useState<string>('keep');
  const [outputMime, setOutputMime] = useState<OutputImageMime>('image/jpeg');
  const [targetKb, setTargetKb] = useState<number>(50);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      items.forEach((it) => {
        URL.revokeObjectURL(it.url);
        if (it.previewUrl) URL.revokeObjectURL(it.previewUrl);
      });
    };
    // Cleanup only on unmount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setError(null);
    setStatus(null);
    const files = Array.from(fileList).slice(0, 20);
    const added: BatchPhotoItem[] = [];

    for (const file of files) {
      const lower = file.name.toLowerCase();
      if (!lower.endsWith('.jpg') && !lower.endsWith('.jpeg') && !lower.endsWith('.png') && !lower.endsWith('.webp')) {
        setError('Only JPG, JPEG, PNG, or WebP photos are supported.');
        continue;
      }
      if (file.size === 0 || file.size > 25 * 1024 * 1024) {
        setError(`Skipped ${file.name} (must be under 25 MB).`);
        continue;
      }
      const url = URL.createObjectURL(file);
      try {
        const img = await loadImageElement(url);
        added.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          originalName: file.name,
          originalBytes: file.size,
          url,
          img,
          customName: '',
          customDate: '',
          previewUrl: null,
          outputBytes: null,
          outputWidth: null,
          outputHeight: null,
          outputBlob: null,
          outputFileName: file.name,
        });
      } catch {
        URL.revokeObjectURL(url);
        setError(`Could not decode ${file.name}.`);
      }
    }

    if (added.length > 0) {
      setItems((prev) => [...prev, ...added].slice(0, 20));
    }
  };

  const removeItem = (id: string) => {
    setItems((prev) => {
      const hit = prev.find((i) => i.id === id);
      if (hit) {
        URL.revokeObjectURL(hit.url);
        if (hit.previewUrl) URL.revokeObjectURL(hit.previewUrl);
      }
      return prev.filter((i) => i.id !== id);
    });
  };

  const clearAll = () => {
    items.forEach((it) => {
      URL.revokeObjectURL(it.url);
      if (it.previewUrl) URL.revokeObjectURL(it.previewUrl);
    });
    setItems([]);
    setStatus(null);
    setError(null);
  };

  const processBatch = async () => {
    if (items.length === 0) return;
    setProcessing(true);
    setError(null);
    setStatus(null);

    const spec = SIZE_PRESETS.find((s) => s.id === sizePresetId) ?? SIZE_PRESETS[0];
    const ext = extensionForMime(outputMime);

    try {
      const updated: BatchPhotoItem[] = [];
      for (const item of items) {
        const baseCanvas = imageToCanvas(item.img, 0, 1600);
        const sizedCanvas =
          spec.width > 0 && spec.height > 0
            ? resizeCanvasToSpec(baseCanvas, {
                exactWidth: spec.width,
                exactHeight: spec.height,
                fitMode: 'cover',
                fillHex: '#FFFFFF',
              })
            : baseCanvas;

        const nameToUse = item.customName.trim() || sharedName.trim();
        const dateToUse = item.customDate.trim() || sharedDate.trim();
        const stampedCanvas = drawNameDateStampCanvas(sizedCanvas, {
          name: nameToUse,
          dateIso: dateToUse,
          dateLabel,
          dateFormat,
          uppercaseName,
          stripMode,
          dividerLine,
        });

        const baseName = item.originalName.replace(/\.[^.]+$/, '');
        const outName = `${baseName}-stamped.${ext}`;

        let blob: Blob;
        let outW = stampedCanvas.width;
        let outH = stampedCanvas.height;

        if (targetKb > 0) {
          const compressed = await compressCanvasToTargetKb(stampedCanvas, {
            targetKb,
            mimeType: outputMime,
            fillHex: '#FFFFFF',
          });
          blob = compressed.blob;
          outW = compressed.width;
          outH = compressed.height;
        } else {
          const rawBlob = await new Promise<Blob>((resolve, reject) => {
            stampedCanvas.toBlob(
              (b) => (b ? resolve(b) : reject(new Error('Export failed.'))),
              outputMime,
              outputMime === 'image/png' ? undefined : 0.92,
            );
          });
          blob = rawBlob;
        }

        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        updated.push({
          ...item,
          previewUrl: URL.createObjectURL(blob),
          outputBytes: blob.size,
          outputWidth: outW,
          outputHeight: outH,
          outputBlob: blob,
          outputFileName: outName,
        });
      }

      setItems(updated);
      setStatus(`Processed ${updated.length} photo${updated.length > 1 ? 's' : ''} — ready to download.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Batch processing failed.');
    } finally {
      setProcessing(false);
    }
  };

  const downloadBlob = (blob: Blob, fileName: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadAllZip = async () => {
    const ready = items.filter((i) => i.outputBlob);
    if (ready.length === 0) return;
    const entries = await Promise.all(
      ready.map(async (i) => ({
        name: i.outputFileName,
        data: new Uint8Array(await i.outputBlob!.arrayBuffer()),
      })),
    );
    const zipBlob = buildStoredZip(entries);
    downloadBlob(zipBlob, `printsetu-batch-photos-${ready.length}.zip`);
  };

  const readyCount = items.filter((i) => i.outputBlob).length;

  return (
    <div className="tool-panel">
      <p className="muted">
        Add <strong>Name &amp; Date of Click (DOP)</strong> to one or multiple exam/form photos at once, resize, and optionally compress to target KB — 100% private in your browser.
      </p>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {status && (
        <div className="alert alert-ok" role="status">
          {status}
        </div>
      )}

      <label htmlFor="batch-photo-input" className="upload-zone upload-zone-compact">
        <input
          id="batch-photo-input"
          type="file"
          multiple
          accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
          onChange={(e) => {
            void handleFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <span className="upload-title">
          {items.length === 0 ? 'Tap to select 1–20 photos' : '+ Add more photos'}
        </span>
        <span className="upload-hint">JPG, PNG, or WebP • Bulk stamp Name &amp; Date of Photo</span>
      </label>

      <div className="control-card">
        <div className="control-card-head">
          <span className="field-label" style={{ margin: 0 }}>
            Default Name &amp; Date (applies to all photos)
          </span>
        </div>

        <div className="field-grid">
          <label className="field" htmlFor="input-batch-name">
            <span className="field-label">Full Name</span>
            <input
              id="input-batch-name"
              type="text"
              className="input"
              placeholder="e.g. RAHUL KUMAR"
              value={sharedName}
              onChange={(e) => setSharedName(e.target.value)}
            />
          </label>
          <label className="field" htmlFor="input-batch-date">
            <span className="field-label">Date of Click</span>
            <input
              id="input-batch-date"
              type="date"
              className="input"
              value={sharedDate}
              onChange={(e) => setSharedDate(e.target.value)}
            />
          </label>
        </div>

        <div className="field-grid">
          <label className="field" htmlFor="select-batch-date-label">
            <span className="field-label">Date Prefix</span>
            <select
              id="select-batch-date-label"
              className="select"
              value={dateLabel}
              onChange={(e) => setDateLabel(e.target.value as 'DOP:' | 'Date:' | '')}
            >
              <option value="DOP:">DOP: (Date of Photo)</option>
              <option value="Date:">Date:</option>
              <option value="">No prefix</option>
            </select>
          </label>
          <label className="field" htmlFor="select-batch-date-format">
            <span className="field-label">Date Format</span>
            <select
              id="select-batch-date-format"
              className="select"
              value={dateFormat}
              onChange={(e) => setDateFormat(e.target.value as DateStampFormat)}
            >
              <option value="dd-mm-yyyy">DD-MM-YYYY</option>
              <option value="dd/mm/yyyy">DD/MM/YYYY</option>
              <option value="dd-mmm-yyyy">DD MMM YYYY</option>
              <option value="yyyy-mm-dd">YYYY-MM-DD</option>
            </select>
          </label>
        </div>

        <div className="field-grid">
          <div className="field">
            <span className="field-label">Name Strip Style</span>
            <div className="segmented" role="group" aria-label="Name strip position">
              <button
                type="button"
                className={`seg-btn ${stripMode === 'extend' ? 'selected' : ''}`}
                onClick={() => setStripMode('extend')}
              >
                Below Photo
              </button>
              <button
                type="button"
                className={`seg-btn ${stripMode === 'overlay' ? 'selected' : ''}`}
                onClick={() => setStripMode('overlay')}
              >
                Overlay Bottom
              </button>
            </div>
          </div>

          <label className="field" htmlFor="select-batch-size">
            <span className="field-label">Output Dimensions</span>
            <select
              id="select-batch-size"
              className="select"
              value={sizePresetId}
              onChange={(e) => setSizePresetId(e.target.value)}
            >
              {SIZE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="field-grid">
          <label className="field" htmlFor="select-batch-mime">
            <span className="field-label">Output Format</span>
            <select
              id="select-batch-mime"
              className="select"
              value={outputMime}
              onChange={(e) => setOutputMime(e.target.value as OutputImageMime)}
            >
              <option value="image/jpeg">JPG (Smallest / Exam Forms)</option>
              <option value="image/webp">WebP (Ultra-small)</option>
              <option value="image/png">PNG (Lossless)</option>
            </select>
          </label>

          <label className="field" htmlFor="input-batch-kb">
            <span className="field-label">Target Max KB (0 = No Limit)</span>
            <input
              id="input-batch-kb"
              type="number"
              className="input"
              min={0}
              max={5000}
              value={targetKb}
              onChange={(e) => setTargetKb(Math.max(0, Number(e.target.value)))}
            />
          </label>
        </div>

        <div className="chip-row">
          {KB_PRESETS.map((kb) => (
            <button
              key={kb}
              type="button"
              className={`mini-chip ${targetKb === kb ? 'selected' : ''}`}
              onClick={() => setTargetKb(kb)}
            >
              {kb === 0 ? 'No Limit' : `≤ ${kb} KB`}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14 }}>
          <label className="check-row">
            <input
              type="checkbox"
              checked={uppercaseName}
              onChange={(e) => setUppercaseName(e.target.checked)}
            />
            <span>Uppercase name</span>
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={dividerLine}
              onChange={(e) => setDividerLine(e.target.checked)}
            />
            <span>Thin divider line above text</span>
          </label>
        </div>
      </div>

      {items.length > 0 && (
        <>
          <div className="tool-actions">
            <button
              id="btn-batch-clear"
              type="button"
              className="btn btn-secondary"
              disabled={processing}
              onClick={clearAll}
            >
              Clear All ({items.length})
            </button>
            <button
              id="btn-batch-apply"
              type="button"
              className="btn btn-primary"
              disabled={processing}
              onClick={() => void processBatch()}
            >
              {processing ? 'Processing…' : `Apply to All (${items.length})`}
            </button>
          </div>

          {readyCount > 1 && (
            <button
              id="btn-batch-zip"
              type="button"
              className="btn btn-secondary"
              onClick={() => void downloadAllZip()}
            >
              Download All as ZIP ({readyCount} photos)
            </button>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {items.map((item) => (
              <div key={item.id} className="control-card" style={{ gap: 8 }}>
                <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                  <img
                    src={item.previewUrl ?? item.url}
                    alt={item.originalName}
                    style={{
                      width: 68,
                      height: 84,
                      objectFit: 'contain',
                      background: '#fff',
                      borderRadius: 6,
                      border: '1px solid var(--border)',
                      flexShrink: 0,
                    }}
                  />
                  <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div className="doc-name" title={item.originalName}>
                      {item.originalName}
                    </div>
                    <div className="estimate-note tabular">
                      {formatFileSize(item.originalBytes)}
                      {item.outputBytes !== null && (
                        <>
                          {' '}→ <strong>{formatFileSize(item.outputBytes)}</strong> ({item.outputWidth}×{item.outputHeight} px)
                        </>
                      )}
                    </div>
                    <div className="field-grid">
                      <input
                        type="text"
                        className="input"
                        placeholder="Override name (optional)"
                        value={item.customName}
                        onChange={(e) =>
                          setItems((prev) =>
                            prev.map((x) => (x.id === item.id ? { ...x, customName: e.target.value } : x)),
                          )
                        }
                      />
                      <input
                        type="date"
                        className="input"
                        aria-label={`Override date for ${item.originalName}`}
                        value={item.customDate}
                        onChange={(e) =>
                          setItems((prev) =>
                            prev.map((x) => (x.id === item.id ? { ...x, customDate: e.target.value } : x)),
                          )
                        }
                      />
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <button type="button" className="btn-link" onClick={() => removeItem(item.id)}>
                    Remove
                  </button>
                  {item.outputBlob && (
                    <button
                      type="button"
                      className="mini-chip selected"
                      onClick={() => downloadBlob(item.outputBlob!, item.outputFileName)}
                    >
                      Download
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
