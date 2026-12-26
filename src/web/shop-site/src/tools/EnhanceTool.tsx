import { useEffect, useMemo, useRef, useState } from 'react';
import { autoEnhanceCanvas } from './idCardDetector';
import {
  enhanceDocumentImageData,
  imageDataToCanvas,
  imageToCanvas,
  processDocumentCanvas,
} from './imageProcessing';
import { canvasToPngFile, loadImageElement } from './sheetLayout';

type EnhancePreset = 'auto_level' | 'bw_scan' | 'colour_boost' | 'xerox_gray' | 'original';

export function EnhanceTool() {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [fileName, setFileName] = useState<string>('enhanced-image.png');
  const [url, setUrl] = useState<string | null>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [preset, setPreset] = useState<EnhancePreset>('auto_level');
  const [autoCrop, setAutoCrop] = useState(false);
  const [rotationDeg, setRotationDeg] = useState<0 | 90 | 180 | 270>(0);
  const [brightness, setBrightness] = useState(100);
  const [contrast, setContrast] = useState(100);
  const [showOriginal, setShowOriginal] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [url]);

  const handleFile = async (file: File | null) => {
    if (!file) return;
    setError(null);
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.jpg') && !lower.endsWith('.jpeg') && !lower.endsWith('.png')) {
      setError('Please choose a JPG, JPEG, or PNG image.');
      return;
    }
    const nextUrl = URL.createObjectURL(file);
    try {
      const loaded = await loadImageElement(nextUrl);
      setUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return nextUrl;
      });
      setImg(loaded);
      setFileName(file.name);
      setRotationDeg(0);
      setBrightness(100);
      setContrast(100);
      setShowOriginal(false);
    } catch {
      URL.revokeObjectURL(nextUrl);
      setError('Could not read image file.');
    } finally {
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const processedCanvas = useMemo(() => {
    if (!img) return null;
    const base = imageToCanvas(img, rotationDeg, 1600);
    if (showOriginal) return base;

    let working = base;
    if (autoCrop) {
      working = processDocumentCanvas(working, {
        autoCrop: true,
        enhanceMode: 'none',
        maxOutputDim: 1600,
      }).canvas;
    }

    if (preset === 'auto_level') {
      working = autoEnhanceCanvas(working);
    } else if (preset === 'bw_scan' || preset === 'colour_boost') {
      const ctx = working.getContext('2d');
      if (ctx) {
        const data = ctx.getImageData(0, 0, working.width, working.height);
        working = imageDataToCanvas(enhanceDocumentImageData(data, preset));
      }
    }

    if (brightness !== 100 || contrast !== 100 || preset === 'xerox_gray') {
      const out = document.createElement('canvas');
      out.width = working.width;
      out.height = working.height;
      const ctx = out.getContext('2d');
      if (ctx) {
        const filters = [`brightness(${brightness}%)`, `contrast(${preset === 'xerox_gray' ? contrast * 1.18 : contrast}%)`];
        if (preset === 'xerox_gray') filters.push('grayscale(100%)');
        ctx.filter = filters.join(' ');
        ctx.drawImage(working, 0, 0);
        working = out;
      }
    }

    return working;
  }, [img, rotationDeg, showOriginal, autoCrop, preset, brightness, contrast]);

  useEffect(() => {
    if (!canvasRef.current || !processedCanvas) return;
    const maxPreview = 560;
    const scale =
      Math.max(processedCanvas.width, processedCanvas.height) > maxPreview
        ? maxPreview / Math.max(processedCanvas.width, processedCanvas.height)
        : 1;
    canvasRef.current.width = Math.max(1, Math.round(processedCanvas.width * scale));
    canvasRef.current.height = Math.max(1, Math.round(processedCanvas.height * scale));
    const ctx = canvasRef.current.getContext('2d');
    if (ctx) {
      ctx.drawImage(processedCanvas, 0, 0, canvasRef.current.width, canvasRef.current.height);
    }
  }, [processedCanvas]);

  const handleDownload = async () => {
    if (!processedCanvas) return;
    const stem = fileName.replace(/\.[^.]+$/, '') || 'enhanced';
    const file = await canvasToPngFile(processedCanvas, `${stem}-${preset}.png`);
    const dlUrl = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = dlUrl;
    a.download = file.name;
    a.click();
    URL.revokeObjectURL(dlUrl);
  };

  return (
    <div className="tool-panel">
      <p className="muted">
        Brighten dark photos, remove shadows from documents, sharpen Xerox copies, or compare before &amp; after
        privately inside your browser.
      </p>

      {error && (
        <div className="alert alert-err" role="alert">
          {error}
        </div>
      )}

      {!img ? (
        <label htmlFor="enhance-tool-input" className="upload-zone">
          <input
            ref={inputRef}
            id="enhance-tool-input"
            type="file"
            accept=".jpg,.jpeg,.png,image/jpeg,image/png"
            onChange={(e) => void handleFile(e.target.files?.[0] ?? null)}
          />
          <span className="upload-title">Choose Photo or Document Image</span>
          <span className="upload-hint">Auto-Level, Clean Scan B&amp;W, Magic Colour, Brightness &amp; Contrast</span>
        </label>
      ) : (
        <>
          <div className="sheet-preview-wrap">
            <canvas ref={canvasRef} className="sheet-preview-canvas" aria-label="Enhanced image preview" />
            <div className="preview-caption tabular">
              {showOriginal ? 'Showing Original' : `Preset: ${preset.replace('_', ' ')}`} •{' '}
              {processedCanvas?.width ?? 0} × {processedCanvas?.height ?? 0} px
            </div>
          </div>

          <div className="chip-row">
            {(
              [
                ['auto_level', 'Auto-Level'],
                ['bw_scan', 'Clean Scan (B&W)'],
                ['colour_boost', 'Magic Colour'],
                ['xerox_gray', 'Grayscale Xerox'],
                ['original', 'Original'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`mini-chip ${preset === key ? 'selected' : ''}`}
                onClick={() => {
                  setPreset(key);
                  setShowOriginal(false);
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="control-card">
            <div className="editor-grid">
              <label className="slider-label">
                <span>Brightness ({brightness}%)</span>
                <input
                  type="range"
                  className="range-input"
                  min={60}
                  max={160}
                  value={brightness}
                  onChange={(e) => setBrightness(Number(e.target.value))}
                />
              </label>
              <label className="slider-label">
                <span>Contrast ({contrast}%)</span>
                <input
                  type="range"
                  className="range-input"
                  min={60}
                  max={180}
                  value={contrast}
                  onChange={(e) => setContrast(Number(e.target.value))}
                />
              </label>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
              <label className="check-row">
                <input type="checkbox" checked={autoCrop} onChange={(e) => setAutoCrop(e.target.checked)} />
                <span>Auto-crop document edges</span>
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="mini-chip" onClick={() => setShowOriginal((v) => !v)}>
                  {showOriginal ? 'Show Enhanced' : 'Compare Original'}
                </button>
                <button
                  type="button"
                  className="mini-chip"
                  onClick={() => setRotationDeg((r) => ((r + 90) % 360) as 0 | 90 | 180 | 270)}
                >
                  Rotate 90°
                </button>
              </div>
            </div>
          </div>

          <div className="tool-actions">
            <label htmlFor="enhance-replace" className="btn btn-secondary" style={{ textAlign: 'center' }}>
              <input
                id="enhance-replace"
                type="file"
                accept=".jpg,.jpeg,.png,image/jpeg,image/png"
                style={{ display: 'none' }}
                onChange={(e) => void handleFile(e.target.files?.[0] ?? null)}
              />
              Change Image
            </label>
            <button type="button" className="btn btn-primary" onClick={() => void handleDownload()}>
              Download Enhanced PNG
            </button>
          </div>
        </>
      )}
    </div>
  );
}
