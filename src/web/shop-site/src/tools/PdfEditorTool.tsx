import { useRef, useState } from 'react';
import {
  buildEditedPdf,
  downloadBytes,
  inspectPdfPageCount,
  parseExtractRange,
  type PdfWatermarkOptions,
} from './pdfEngine';

interface SourcePdf {
  name: string;
  bytes: Uint8Array;
  pageCount: number;
}

interface PageEntry {
  id: string;
  docIndex: number;
  sourceIndex: number;
  sourceName: string;
  rotationDeg: number;
}

export function PdfEditorTool() {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const mergeRef = useRef<HTMLInputElement | null>(null);

  const [sources, setSources] = useState<SourcePdf[]>([]);
  const [pages, setPages] = useState<PageEntry[]>([]);
  const [extractInput, setExtractInput] = useState('');
  const [useWatermark, setUseWatermark] = useState(false);
  const [wmText, setWmText] = useState('SELF ATTESTED');
  const [wmPos, setWmPos] = useState<PdfWatermarkOptions['position']>('diagonal');
  const [wmColor, setWmColor] = useState('#0F5C52');
  const [wmOpacity, setWmOpacity] = useState(0.25);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const addPdfFile = async (file: File | null, append: boolean) => {
    if (!file) return;
    setMessage(null);
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      setMessage({ kind: 'err', text: 'Please select a valid PDF file.' });
      return;
    }
    setBusy(true);
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const count = await inspectPdfPageCount(bytes);
      const docIndex = append ? sources.length : 0;
      const newSource: SourcePdf = { name: file.name, bytes, pageCount: count };
      const newEntries: PageEntry[] = Array.from({ length: count }, (_, i) => ({
        id: `${docIndex}-${i}-${crypto.randomUUID()}`,
        docIndex,
        sourceIndex: i,
        sourceName: file.name,
        rotationDeg: 0,
      }));

      if (append) {
        setSources((prev) => [...prev, newSource]);
        setPages((prev) => [...prev, ...newEntries]);
      } else {
        setSources([newSource]);
        setPages(newEntries);
      }
      setMessage({ kind: 'ok', text: `Loaded "${file.name}" (${count} ${count === 1 ? 'page' : 'pages'}).` });
    } catch {
      setMessage({
        kind: 'err',
        text: 'Could not open PDF (password-protected or corrupted PDFs are not supported here).',
      });
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
      if (mergeRef.current) mergeRef.current.value = '';
    }
  };

  const movePage = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= pages.length) return;
    setPages((prev) => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const rotatePage = (index: number) => {
    setPages((prev) =>
      prev.map((p, i) => (i === index ? { ...p, rotationDeg: (p.rotationDeg + 90) % 360 } : p)),
    );
  };

  const deletePage = (index: number) => {
    setPages((prev) => prev.filter((_, i) => i !== index));
  };

  const applyExtractRange = () => {
    if (pages.length === 0) return;
    const keep = parseExtractRange(extractInput, pages.length);
    if (keep.length === 0) {
      setMessage({ kind: 'err', text: `Enter a valid page range between 1 and ${pages.length} (e.g. 1-3, 5).` });
      return;
    }
    setPages((prev) => keep.map((idx) => prev[idx]));
    setExtractInput('');
    setMessage({ kind: 'ok', text: `Kept ${keep.length} selected ${keep.length === 1 ? 'page' : 'pages'}.` });
  };

  const handleExport = async () => {
    if (pages.length === 0) return;
    setBusy(true);
    setMessage(null);
    try {
      const watermark =
        useWatermark && wmText.trim()
          ? { text: wmText.trim(), opacity: wmOpacity, fontSize: 34, position: wmPos, colorHex: wmColor }
          : null;
      const bytes = await buildEditedPdf(
        sources.map((s) => s.bytes),
        pages.map((p) => ({
          docIndex: p.docIndex,
          sourceIndex: p.sourceIndex,
          rotationDeg: p.rotationDeg,
        })),
        watermark,
      );
      const baseName = sources[0]?.name.replace(/\.pdf$/i, '') || 'document';
      downloadBytes(bytes, `${baseName}-edited.pdf`, 'application/pdf');
      setMessage({ kind: 'ok', text: `Exported edited PDF (${pages.length} pages).` });
    } catch (err: unknown) {
      setMessage({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to export edited PDF.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tool-panel">
      <p className="muted">
        Reorder, rotate, delete, merge, split, or stamp watermarks on PDFs directly in your browser (MIT{' '}
        <code>pdf-lib</code> — files never leave this computer).
      </p>

      {message && (
        <div className={`alert ${message.kind === 'ok' ? 'alert-ok' : 'alert-err'}`} role="status">
          {message.text}
        </div>
      )}

      {pages.length === 0 ? (
        <label htmlFor="pdf-editor-open" className="upload-zone">
          <input
            ref={inputRef}
            id="pdf-editor-open"
            type="file"
            accept=".pdf,application/pdf"
            onChange={(e) => void addPdfFile(e.target.files?.[0] ?? null, false)}
          />
          <span className="upload-title">Choose a PDF to Edit</span>
          <span className="upload-hint">Reorder, rotate, merge, extract range, or add stamp/watermark</span>
        </label>
      ) : (
        <>
          <div className="tool-actions" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
            <label htmlFor="pdf-editor-merge" className="btn btn-secondary" style={{ textAlign: 'center' }}>
              <input
                ref={mergeRef}
                id="pdf-editor-merge"
                type="file"
                accept=".pdf,application/pdf"
                style={{ display: 'none' }}
                onChange={(e) => void addPdfFile(e.target.files?.[0] ?? null, true)}
              />
              + Merge Another PDF
            </label>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setPages((prev) => prev.map((p) => ({ ...p, rotationDeg: (p.rotationDeg + 90) % 360 })))}
            >
              Rotate All +90°
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setSources([]);
                setPages([]);
                setMessage(null);
              }}
            >
              Clear All
            </button>
          </div>

          <div className="control-card">
            <div className="field-label">Extract / Keep Page Range</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                className="input"
                style={{ flex: 1, minWidth: 160 }}
                placeholder={`e.g. 1-3, 5 (max ${pages.length})`}
                value={extractInput}
                onChange={(e) => setExtractInput(e.target.value)}
              />
              <button type="button" className="btn btn-secondary" onClick={applyExtractRange}>
                Keep Selected
              </button>
            </div>
          </div>

          <div className="pdf-page-list" aria-label="PDF pages">
            {pages.map((p, idx) => (
              <div className="pdf-page-row" key={p.id}>
                <div className="pdf-page-badge tabular">P{idx + 1}</div>
                <div className="doc-meta">
                  <div className="doc-name" title={p.sourceName}>
                    {p.sourceName} — Page {p.sourceIndex + 1}
                  </div>
                  <div className="doc-sub tabular">
                    Rotation: {p.rotationDeg}°
                  </div>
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
                  <button type="button" className="mini-chip" onClick={() => rotatePage(idx)}>
                    ↻ 90°
                  </button>
                  <button type="button" className="mini-chip" onClick={() => deletePage(idx)}>
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="control-card">
            <label className="check-row" style={{ fontWeight: 700, color: 'var(--ink)' }}>
              <input
                type="checkbox"
                checked={useWatermark}
                onChange={(e) => setUseWatermark(e.target.checked)}
              />
              <span>Add Stamp / Watermark Text</span>
            </label>

            {useWatermark && (
              <div className="editor-grid">
                <div className="field">
                  <label htmlFor="wm-text">Stamp Text</label>
                  <input id="wm-text" value={wmText} onChange={(e) => setWmText(e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="wm-pos">Position</label>
                  <select
                    id="wm-pos"
                    className="select"
                    value={wmPos}
                    onChange={(e) => setWmPos(e.target.value as PdfWatermarkOptions['position'])}
                  >
                    <option value="diagonal">Center Diagonal</option>
                    <option value="top">Top Header</option>
                    <option value="bottom">Bottom Footer</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="wm-color">Colour</label>
                  <select
                    id="wm-color"
                    className="select"
                    value={wmColor}
                    onChange={(e) => setWmColor(e.target.value)}
                  >
                    <option value="#0F5C52">Teal</option>
                    <option value="#B42318">Red Stamp</option>
                    <option value="#17191D">Dark Grey</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="wm-opacity">Opacity ({Math.round(wmOpacity * 100)}%)</label>
                  <input
                    id="wm-opacity"
                    type="range"
                    className="range-input"
                    min={0.1}
                    max={0.65}
                    step={0.05}
                    value={wmOpacity}
                    onChange={(e) => setWmOpacity(Number(e.target.value))}
                  />
                </div>
              </div>
            )}
          </div>

          <button
            id="btn-pdf-export"
            type="button"
            className="btn btn-primary"
            disabled={busy || pages.length === 0}
            onClick={() => void handleExport()}
          >
            {busy ? 'Generating PDF…' : `Download Edited PDF (${pages.length} ${pages.length === 1 ? 'page' : 'pages'})`}
          </button>
        </>
      )}
    </div>
  );
}
