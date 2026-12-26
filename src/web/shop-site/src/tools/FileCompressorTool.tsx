import { useState } from 'react';
import { imageToCanvas } from './imageProcessing';
import {
  buildStoredZip,
  compressCanvasToTargetKb,
  compressPdfEmbeddedJpegs,
  extensionForMime,
  formatFileSize,
  type OutputImageMime,
} from './photoFormTools';
import { loadImageElement } from './sheetLayout';

interface CompressedEntry {
  id: string;
  file: File;
  kind: 'image' | 'pdf';
  originalBytes: number;
  compressedBytes: number | null;
  outWidth: number | null;
  outHeight: number | null;
  hitTarget: boolean | null;
  note: string;
  outputBlob: Blob | null;
  outputName: string;
}

const TARGET_PRESETS_KB = [10, 20, 50, 100, 200, 300, 500, 1024] as const;

async function reencodeJpegBytes(
  jpegBytes: Uint8Array,
  targetQuality: number,
  maxDim: number,
): Promise<Uint8Array> {
  const copy = new Uint8Array(jpegBytes.length);
  copy.set(jpegBytes);
  const blob = new Blob([copy], { type: 'image/jpeg' });
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImageElement(url);
    const canvas = imageToCanvas(img, 0, maxDim);
    const outBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('JPEG encode failed'))),
        'image/jpeg',
        targetQuality,
      );
    });
    return new Uint8Array(await outBlob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function FileCompressorTool() {
  const [entries, setEntries] = useState<CompressedEntry[]>([]);
  const [targetKb, setTargetKb] = useState<number>(50);
  const [outputFormat, setOutputFormat] = useState<'auto' | OutputImageMime>('auto');
  const [maxDimension, setMaxDimension] = useState<number>(0); // 0 = auto/original
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setError(null);
    const files = Array.from(fileList).slice(0, 20);
    const next: CompressedEntry[] = [];

    for (const file of files) {
      const lower = file.name.toLowerCase();
      const isPdf = file.type === 'application/pdf' || lower.endsWith('.pdf');
      const isImg =
        file.type.startsWith('image/') ||
        lower.endsWith('.jpg') ||
        lower.endsWith('.jpeg') ||
        lower.endsWith('.png') ||
        lower.endsWith('.webp') ||
        lower.endsWith('.bmp');

      if (!isPdf && !isImg) {
        setError(`Unsupported file type skipped: ${file.name}. Use JPG, PNG, WebP, BMP, or PDF.`);
        continue;
      }
      if (file.size === 0 || file.size > 50 * 1024 * 1024) {
        setError(`Skipped ${file.name} (must be 1 byte – 50 MB).`);
        continue;
      }

      next.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        kind: isPdf ? 'pdf' : 'image',
        originalBytes: file.size,
        compressedBytes: null,
        outWidth: null,
        outHeight: null,
        hitTarget: null,
        note: isPdf ? 'PDF ready — compresses embedded scanned images' : 'Image ready',
        outputBlob: null,
        outputName: file.name,
      });
    }

    if (next.length > 0) {
      setEntries((prev) => [...prev, ...next].slice(0, 20));
    }
  };

  const compressAll = async () => {
    if (entries.length === 0) return;
    setProcessing(true);
    setError(null);
    const safeTargetKb = Math.max(5, Math.min(10240, Number.isFinite(targetKb) ? targetKb : 50));

    try {
      const updated: CompressedEntry[] = [];
      for (const entry of entries) {
        if (entry.kind === 'image') {
          const url = URL.createObjectURL(entry.file);
          try {
            const img = await loadImageElement(url);
            const baseCanvas = imageToCanvas(img, 0, maxDimension > 0 ? maxDimension : 2400);
            const lower = entry.file.name.toLowerCase();
            let mime: OutputImageMime = 'image/jpeg';
            if (outputFormat !== 'auto') {
              mime = outputFormat;
            } else if (lower.endsWith('.webp')) {
              mime = 'image/webp';
            } else if (lower.endsWith('.png')) {
              mime = 'image/png';
            }

            let result = await compressCanvasToTargetKb(baseCanvas, {
              targetKb: safeTargetKb,
              mimeType: mime,
              maxWidth: maxDimension > 0 ? maxDimension : undefined,
              maxHeight: maxDimension > 0 ? maxDimension : undefined,
              fillHex: mime === 'image/jpeg' ? '#FFFFFF' : undefined,
            });

            // If user left format on Auto and PNG still exceeds target KB, switch to JPG suggestion fallback.
            let note = result.hitTarget
              ? `Compressed cleanly to ≤ ${safeTargetKb} KB (${Math.round(result.quality * 100)}% quality)`
              : `Reached smallest practical size (${formatFileSize(result.bytes)})`;
            if (outputFormat === 'auto' && mime === 'image/png' && !result.hitTarget) {
              const jpgAttempt = await compressCanvasToTargetKb(baseCanvas, {
                targetKb: safeTargetKb,
                mimeType: 'image/jpeg',
                maxWidth: maxDimension > 0 ? maxDimension : undefined,
                maxHeight: maxDimension > 0 ? maxDimension : undefined,
                fillHex: '#FFFFFF',
              });
              if (jpgAttempt.bytes < result.bytes) {
                result = jpgAttempt;
                mime = 'image/jpeg';
                note = `Auto-converted PNG → JPG to hit ${formatFileSize(result.bytes)}`;
              }
            }

            const baseName = entry.file.name.replace(/\.[^.]+$/, '');
            updated.push({
              ...entry,
              compressedBytes: result.bytes,
              outWidth: result.width,
              outHeight: result.height,
              hitTarget: result.hitTarget,
              note,
              outputBlob: result.blob,
              outputName: `${baseName}-${safeTargetKb}kb.${extensionForMime(mime)}`,
            });
          } finally {
            URL.revokeObjectURL(url);
          }
        } else {
          // PDF compression: try progressive quality tiers on embedded JPEG scan streams.
          const rawBytes = new Uint8Array(await entry.file.arrayBuffer());
          const targetBytes = safeTargetKb * 1024;
          const tiers: Array<{ q: number; dim: number }> = [
            { q: 0.72, dim: 1800 },
            { q: 0.55, dim: 1500 },
            { q: 0.4, dim: 1200 },
            { q: 0.28, dim: 960 },
          ];
          let bestBytes: Uint8Array = rawBytes;
          let bestNote = 'PDF already compact.';
          let anyOptimized = false;

          for (const tier of tiers) {
            const attempt = await compressPdfEmbeddedJpegs(rawBytes, (j) =>
              reencodeJpegBytes(j, tier.q, tier.dim),
            );
            if (attempt.optimized && attempt.bytes.length < bestBytes.length) {
              bestBytes = attempt.bytes;
              bestNote = attempt.note;
              anyOptimized = true;
            } else if (!attempt.optimized && !anyOptimized) {
              bestNote = attempt.note;
              break;
            }
            if (bestBytes.length <= targetBytes) break;
          }

          const outCopy = new Uint8Array(bestBytes.length);
          outCopy.set(bestBytes);
          const outBlob = new Blob([outCopy], { type: 'application/pdf' });
          const baseName = entry.file.name.replace(/\.pdf$/i, '');
          updated.push({
            ...entry,
            compressedBytes: outBlob.size,
            outWidth: null,
            outHeight: null,
            hitTarget: outBlob.size <= targetBytes,
            note: bestNote,
            outputBlob: outBlob,
            outputName: `${baseName}-compressed.pdf`,
          });
        }
      }
      setEntries(updated);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Compression failed.');
    } finally {
      setProcessing(false);
    }
  };

  const downloadBlob = (blob: Blob, name: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadAllZip = async () => {
    const ready = entries.filter((e) => e.outputBlob);
    if (ready.length === 0) return;
    const files = await Promise.all(
      ready.map(async (e) => ({
        name: e.outputName,
        data: new Uint8Array(await e.outputBlob!.arrayBuffer()),
      })),
    );
    downloadBlob(buildStoredZip(files), `printsetu-compressed-${ready.length}.zip`);
  };

  const readyCount = entries.filter((e) => e.outputBlob).length;

  return (
    <div className="tool-panel">
      <p className="muted">
        Compress <strong>JPG, JPEG, PNG, WebP, BMP, and scanned PDFs</strong> to your exact target KB locally — ideal for government forms, exam portals, and email attachments.
      </p>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <label htmlFor="compressor-file-input" className="upload-zone upload-zone-compact">
        <input
          id="compressor-file-input"
          type="file"
          multiple
          accept=".jpg,.jpeg,.png,.webp,.bmp,.pdf,image/jpeg,image/png,image/webp,image/bmp,application/pdf"
          onChange={(e) => {
            handleFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <span className="upload-title">
          {entries.length === 0 ? 'Tap to choose files (JPG / PNG / WebP / PDF)' : '+ Add more files'}
        </span>
        <span className="upload-hint">Up to 20 files at once • 100% private in-browser</span>
      </label>

      <div className="control-card">
        <div className="field-grid">
          <label className="field" htmlFor="input-compress-kb">
            <span className="field-label">Target Size (KB)</span>
            <input
              id="input-compress-kb"
              type="number"
              className="input"
              min={5}
              max={10240}
              value={targetKb}
              onChange={(e) => setTargetKb(Number(e.target.value))}
            />
          </label>
          <label className="field" htmlFor="select-compress-format">
            <span className="field-label">Image Output Format</span>
            <select
              id="select-compress-format"
              className="select"
              value={outputFormat}
              onChange={(e) => setOutputFormat(e.target.value as 'auto' | OutputImageMime)}
            >
              <option value="auto">Auto (Smart JPG for PNG if needed)</option>
              <option value="image/jpeg">JPG (Most Compatible)</option>
              <option value="image/webp">WebP (Smallest Size)</option>
              <option value="image/png">PNG (Lossless)</option>
            </select>
          </label>
        </div>

        <div className="chip-row">
          {TARGET_PRESETS_KB.map((kb) => (
            <button
              key={kb}
              type="button"
              className={`mini-chip ${targetKb === kb ? 'selected' : ''}`}
              onClick={() => setTargetKb(kb)}
            >
              {kb >= 1024 ? '1 MB' : `${kb} KB`}
            </button>
          ))}
        </div>

        <label className="field" htmlFor="select-compress-maxdim">
          <span className="field-label">Max Image Dimension (optional)</span>
          <select
            id="select-compress-maxdim"
            className="select"
            value={maxDimension}
            onChange={(e) => setMaxDimension(Number(e.target.value))}
          >
            <option value={0}>Automatic (keep sharp &amp; shrink only if needed)</option>
            <option value={1600}>1600 px (HD Documents)</option>
            <option value={1200}>1200 px (Clear Upload)</option>
            <option value={800}>800 px (Compact)</option>
            <option value={600}>600 px (Small Photo)</option>
          </select>
        </label>
      </div>

      {entries.length > 0 && (
        <>
          <div className="tool-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={processing}
              onClick={() => {
                setEntries([]);
                setError(null);
              }}
            >
              Clear All ({entries.length})
            </button>
            <button
              id="btn-compress-run"
              type="button"
              className="btn btn-primary"
              disabled={processing}
              onClick={() => void compressAll()}
            >
              {processing ? 'Compressing…' : `Compress to ≤ ${targetKb} KB`}
            </button>
          </div>

          {readyCount > 1 && (
            <button
              id="btn-compress-zip"
              type="button"
              className="btn btn-secondary"
              onClick={() => void downloadAllZip()}
            >
              Download All as ZIP ({readyCount} files)
            </button>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {entries.map((entry) => {
              const savedPct =
                entry.compressedBytes !== null && entry.originalBytes > 0
                  ? Math.round((1 - entry.compressedBytes / entry.originalBytes) * 100)
                  : null;
              return (
                <div key={entry.id} className="control-card" style={{ gap: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <div className="doc-name" title={entry.file.name}>
                      {entry.file.name}
                    </div>
                    <span className={`status-mini ${entry.hitTarget ? 'ok' : ''}`}>
                      {entry.compressedBytes === null
                        ? entry.kind.toUpperCase()
                        : entry.hitTarget
                          ? savedPct !== null && savedPct > 0
                            ? `Saved ${savedPct}%`
                            : 'Target Met'
                          : 'Min Size'}
                    </span>
                  </div>
                  <div className="estimate-note tabular">
                    {formatFileSize(entry.originalBytes)}
                    {entry.compressedBytes !== null && (
                      <>
                        {' '}→ <strong>{formatFileSize(entry.compressedBytes)}</strong>
                        {entry.outWidth && entry.outHeight ? ` (${entry.outWidth}×${entry.outHeight} px)` : ''}
                      </>
                    )}
                  </div>
                  <div className="estimate-note">{entry.note}</div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <button
                      type="button"
                      className="btn-link"
                      onClick={() => setEntries((prev) => prev.filter((x) => x.id !== entry.id))}
                    >
                      Remove
                    </button>
                    {entry.outputBlob && (
                      <button
                        type="button"
                        className="mini-chip selected"
                        onClick={() => downloadBlob(entry.outputBlob!, entry.outputName)}
                      >
                        Download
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
