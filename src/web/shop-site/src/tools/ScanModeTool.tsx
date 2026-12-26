import { useRef, useState } from 'react';
import {
  imageToCanvas,
  processDocumentCanvas,
  type DocumentEnhanceMode,
} from './imageProcessing';
import { buildScanPdfFromImages, downloadBytes } from './pdfEngine';
import { loadImageElement } from './sheetLayout';

interface ScannedPage {
  id: string;
  name: string;
  img: HTMLImageElement;
  objectUrl: string;
  rotationDeg: 0 | 90 | 180 | 270;
  autoCrop: boolean;
  enhanceMode: DocumentEnhanceMode;
  previewDataUrl: string;
  edgesFound: boolean;
}

function renderScanPageCanvas(
  img: HTMLImageElement,
  rotationDeg: 0 | 90 | 180 | 270,
  autoCrop: boolean,
  enhanceMode: DocumentEnhanceMode,
): { canvas: HTMLCanvasElement; found: boolean } {
  const base = imageToCanvas(img, rotationDeg, 1400);
  const res = processDocumentCanvas(base, { autoCrop, enhanceMode, maxOutputDim: 1400 });
  return { canvas: res.canvas, found: res.detection.found };
}

export function ScanModeTool() {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [pages, setPages] = useState<ScannedPage[]>([]);
  const [defaultEnhance, setDefaultEnhance] = useState<DocumentEnhanceMode>('bw_scan');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const addFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    setMessage(null);
    const added: ScannedPage[] = [];

    try {
      for (const file of Array.from(files)) {
        const lower = file.name.toLowerCase();
        if (!lower.endsWith('.jpg') && !lower.endsWith('.jpeg') && !lower.endsWith('.png')) {
          continue;
        }
        const url = URL.createObjectURL(file);
        try {
          const img = await loadImageElement(url);
          const rendered = renderScanPageCanvas(img, 0, true, defaultEnhance);
          added.push({
            id: crypto.randomUUID(),
            name: file.name,
            img,
            objectUrl: url,
            rotationDeg: 0,
            autoCrop: true,
            enhanceMode: defaultEnhance,
            previewDataUrl: rendered.canvas.toDataURL('image/jpeg', 0.85),
            edgesFound: rendered.found,
          });
        } catch {
          URL.revokeObjectURL(url);
        }
      }

      if (added.length > 0) {
        setPages((prev) => [...prev, ...added]);
        setMessage({ kind: 'ok', text: `Added ${added.length} scanned ${added.length === 1 ? 'page' : 'pages'}.` });
      } else {
        setMessage({ kind: 'err', text: 'Please select JPG or PNG photos.' });
      }
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const updatePage = (id: string, mutate: (p: ScannedPage) => Partial<ScannedPage>) => {
    setPages((prev) =>
      prev.map((p) => {
        if (p.id !== id) return p;
        const patch = mutate(p);
        const nextRot = patch.rotationDeg ?? p.rotationDeg;
        const nextCrop = patch.autoCrop ?? p.autoCrop;
        const nextEnh = patch.enhanceMode ?? p.enhanceMode;
        const rendered = renderScanPageCanvas(p.img, nextRot, nextCrop, nextEnh);
        return {
          ...p,
          ...patch,
          previewDataUrl: rendered.canvas.toDataURL('image/jpeg', 0.85),
          edgesFound: rendered.found,
        };
      }),
    );
  };

  const movePage = (idx: number, delta: number) => {
    const target = idx + delta;
    if (target < 0 || target >= pages.length) return;
    setPages((prev) => {
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const removePage = (id: string) => {
    setPages((prev) => {
      const target = prev.find((p) => p.id === id);
      if (target) URL.revokeObjectURL(target.objectUrl);
      return prev.filter((p) => p.id !== id);
    });
  };

  const handleExportPdf = async () => {
    if (pages.length === 0) return;
    setBusy(true);
    setMessage(null);
    try {
      const inputs = [];
      for (const p of pages) {
        const rendered = renderScanPageCanvas(p.img, p.rotationDeg, p.autoCrop, p.enhanceMode);
        const blob = await new Promise<Blob>((resolve, reject) => {
          rendered.canvas.toBlob(
            (b) => (b ? resolve(b) : reject(new Error('Could not encode scanned page.'))),
            'image/jpeg',
            0.9,
          );
        });
        inputs.push({ bytes: new Uint8Array(await blob.arrayBuffer()), mimeType: 'image/jpeg' as const });
      }
      const pdfBytes = await buildScanPdfFromImages(inputs, 18);
      downloadBytes(pdfBytes, `printsetu-scan-${pages.length}pages.pdf`, 'application/pdf');
      setMessage({ kind: 'ok', text: `Exported multi-page A4 scan PDF (${pages.length} pages).` });
    } catch (err: unknown) {
      setMessage({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to export scan PDF.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tool-panel">
      <p className="muted">
        Capture with your camera or upload multiple document photos. Each page is auto-cropped, straightened,
        enhanced, and combined into a single print-ready A4 PDF.
      </p>

      {message && (
        <div className={`alert ${message.kind === 'ok' ? 'alert-ok' : 'alert-err'}`} role="status">
          {message.text}
        </div>
      )}

      <div className="field">
        <span className="field-label">Default Scan Filter</span>
        <div className="chip-row">
          {(
            [
              ['bw_scan', 'Clean Scan (B&W)'],
              ['colour_boost', 'Magic Colour'],
              ['none', 'Original'],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              className={`mini-chip ${defaultEnhance === mode ? 'selected' : ''}`}
              onClick={() => setDefaultEnhance(mode)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <label htmlFor="scan-mode-input" className="upload-zone">
        <input
          ref={inputRef}
          id="scan-mode-input"
          type="file"
          multiple
          accept=".jpg,.jpeg,.png,image/jpeg,image/png"
          capture="environment"
          onChange={(e) => void addFiles(e.target.files)}
        />
        <span className="upload-title">+ Capture or Add Document Pages</span>
        <span className="upload-hint">Select one or more JPG/PNG photos • Processed locally on your device</span>
      </label>

      {pages.length > 0 && (
        <>
          <div className="scan-grid">
            {pages.map((p, idx) => (
              <div className="scan-card" key={p.id}>
                <img src={p.previewDataUrl} alt={`Scanned page ${idx + 1}`} className="scan-thumb" />
                <div className="scan-meta">
                  <strong>Page {idx + 1}</strong>
                  <span className={p.edgesFound && p.autoCrop ? 'status-mini ok' : 'status-mini'}>
                    {p.autoCrop ? (p.edgesFound ? 'Edges cropped' : 'Full frame') : 'Crop off'}
                  </span>
                </div>
                <div className="chip-row">
                  <button
                    type="button"
                    className={`mini-chip ${p.autoCrop ? 'selected' : ''}`}
                    onClick={() => updatePage(p.id, (cur) => ({ autoCrop: !cur.autoCrop }))}
                  >
                    Auto-Crop
                  </button>
                  <button
                    type="button"
                    className="mini-chip"
                    onClick={() =>
                      updatePage(p.id, (cur) => ({
                        enhanceMode:
                          cur.enhanceMode === 'bw_scan'
                            ? 'colour_boost'
                            : cur.enhanceMode === 'colour_boost'
                              ? 'none'
                              : 'bw_scan',
                      }))
                    }
                  >
                    {p.enhanceMode === 'bw_scan' ? 'B&W' : p.enhanceMode === 'colour_boost' ? 'Colour' : 'Orig'}
                  </button>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button type="button" className="mini-chip" onClick={() => movePage(idx, -1)} disabled={idx === 0}>
                    ↑
                  </button>
                  <button
                    type="button"
                    className="mini-chip"
                    onClick={() => movePage(idx, 1)}
                    disabled={idx === pages.length - 1}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="mini-chip"
                    onClick={() =>
                      updatePage(p.id, (cur) => ({
                        rotationDeg: ((cur.rotationDeg + 90) % 360) as ScannedPage['rotationDeg'],
                      }))
                    }
                  >
                    ↻ 90°
                  </button>
                  <button type="button" className="mini-chip" onClick={() => removePage(p.id)}>
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>

          <button
            id="btn-scan-export"
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void handleExportPdf()}
          >
            {busy ? 'Building Scan PDF…' : `Export A4 Scan PDF (${pages.length} ${pages.length === 1 ? 'page' : 'pages'})`}
          </button>
        </>
      )}
    </div>
  );
}
