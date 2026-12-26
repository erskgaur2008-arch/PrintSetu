import { useEffect, useMemo, useRef, useState } from 'react';
import { imageToCanvas } from './imageProcessing';
import {
  cleanSignatureImageData,
  compressCanvasToTargetKb,
  detectSignatureBoundsImageData,
  extensionForMime,
  formatFileSize,
  type OutputImageMime,
  type SignatureInkMode,
} from './photoFormTools';
import { loadImageElement } from './sheetLayout';

const SIGN_PRESETS = [
  { id: 'ssc', label: 'SSC (140×60 px, ≤20 KB)', w: 140, h: 60, kb: 20 },
  { id: 'upsc', label: 'UPSC / IBPS (300×100 px, ≤30 KB)', w: 300, h: 100, kb: 30 },
  { id: 'pan', label: 'PAN Card (400×160 px, ≤50 KB)', w: 400, h: 160, kb: 50 },
  { id: 'auto', label: 'Auto Crop (≤20 KB)', w: 0, h: 0, kb: 20 },
  { id: 'custom', label: 'Custom Size & KB', w: 200, h: 80, kb: 20 },
] as const;

export function SignatureTool() {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const padRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);

  const [mode, setMode] = useState<'upload' | 'draw'>('upload');
  const [rawImg, setRawImg] = useState<HTMLImageElement | null>(null);
  const [rawName, setRawName] = useState<string>('signature.jpg');
  const [rawBytes, setRawBytes] = useState<number>(0);
  const [rotationDeg, setRotationDeg] = useState<0 | 90 | 180 | 270>(0);
  const [padHasInk, setPadHasInk] = useState(false);

  const [cleanPaper, setCleanPaper] = useState(true);
  const [transparentBg, setTransparentBg] = useState(false);
  const [inkMode, setInkMode] = useState<SignatureInkMode>('black');
  const [sensitivity, setSensitivity] = useState(58);
  const [autoCrop, setAutoCrop] = useState(true);
  const [paddingPct, setPaddingPct] = useState(10);
  const [trimTop, setTrimTop] = useState(0);
  const [trimBottom, setTrimBottom] = useState(0);
  const [trimLeft, setTrimLeft] = useState(0);
  const [trimRight, setTrimRight] = useState(0);

  const [presetId, setPresetId] = useState<string>('ssc');
  const [customW, setCustomW] = useState<number>(200);
  const [customH, setCustomH] = useState<number>(80);
  const [targetKb, setTargetKb] = useState<number>(20);
  const [outputMime, setOutputMime] = useState<OutputImageMime>('image/jpeg');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastOutput, setLastOutput] = useState<{
    bytes: number;
    width: number;
    height: number;
    hitTarget: boolean;
  } | null>(null);

  const previewRef = useRef<HTMLCanvasElement | null>(null);

  const handleFile = async (file: File | null) => {
    if (!file) return;
    setError(null);
    setLastOutput(null);
    const url = URL.createObjectURL(file);
    try {
      const img = await loadImageElement(url);
      setRawImg(img);
      setRawName(file.name);
      setRawBytes(file.size);
      setRotationDeg(0);
      setTrimTop(0);
      setTrimBottom(0);
      setTrimLeft(0);
      setTrimRight(0);
    } catch {
      setError('Could not load signature image. Please choose a JPG, PNG, or WebP photo.');
    } finally {
      URL.revokeObjectURL(url);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  // Initialize white drawing pad canvas once when switching to Draw mode.
  useEffect(() => {
    if (mode !== 'draw' || !padRef.current) return;
    const c = padRef.current;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, c.width, c.height);
    setPadHasInk(false);
  }, [mode]);

  const getPadPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = padRef.current!;
    const rect = c.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * c.width,
      y: ((e.clientY - rect.top) / rect.height) * c.height,
    };
  };

  const handlePadDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = padRef.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    const pt = getPadPoint(e);
    ctx.strokeStyle = inkMode === 'blue' ? '#0C38A8' : '#111827';
    ctx.lineWidth = 4.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    setPadHasInk(true);
  };

  const handlePadMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || !padRef.current) return;
    const ctx = padRef.current.getContext('2d');
    if (!ctx) return;
    const pt = getPadPoint(e);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
  };

  const handlePadUp = () => {
    drawingRef.current = false;
  };

  const clearPad = () => {
    const c = padRef.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, c.width, c.height);
    setPadHasInk(false);
    setLastOutput(null);
  };

  const useDrawing = async () => {
    if (!padRef.current || !padHasInk) return;
    const dataUrl = padRef.current.toDataURL('image/png');
    const img = await loadImageElement(dataUrl);
    setRawImg(img);
    setRawName('drawn-signature.png');
    setRawBytes(Math.round((dataUrl.length * 3) / 4));
    setRotationDeg(0);
    setTrimTop(0);
    setTrimBottom(0);
    setTrimLeft(0);
    setTrimRight(0);
    setMode('upload');
  };

  const processedCanvas = useMemo(() => {
    if (!rawImg) return null;
    const rotated = imageToCanvas(rawImg, rotationDeg, 1200);
    const rCtx = rotated.getContext('2d');
    if (!rCtx) return rotated;

    // 1. Apply manual percentage edge trim first (great for removing phone borders / ruler / shadows).
    const sx = Math.floor((rotated.width * trimLeft) / 100);
    const sy = Math.floor((rotated.height * trimTop) / 100);
    const sw = Math.max(20, Math.floor(rotated.width * (1 - (trimLeft + trimRight) / 100)));
    const sh = Math.max(20, Math.floor(rotated.height * (1 - (trimTop + trimBottom) / 100)));

    const trimmed = document.createElement('canvas');
    trimmed.width = Math.min(sw, rotated.width - sx);
    trimmed.height = Math.min(sh, rotated.height - sy);
    const tCtx = trimmed.getContext('2d');
    if (!tCtx) return rotated;
    tCtx.drawImage(rotated, sx, sy, trimmed.width, trimmed.height, 0, 0, trimmed.width, trimmed.height);

    // 2. Clean paper background + enhance ink darkness.
    const tData = tCtx.getImageData(0, 0, trimmed.width, trimmed.height);
    const cleaned = cleanSignatureImageData(tData, {
      sensitivity,
      inkMode,
      cleanPaper,
      transparentBackground: transparentBg && outputMime !== 'image/jpeg',
    });

    const cleanCanvas = document.createElement('canvas');
    cleanCanvas.width = trimmed.width;
    cleanCanvas.height = trimmed.height;
    const cCtx = cleanCanvas.getContext('2d');
    if (!cCtx) return trimmed;
    cCtx.putImageData(cleaned, 0, 0);

    // 3. Auto-crop tight around the signature ink strokes with clean padding.
    if (!autoCrop) return cleanCanvas;
    const rawTrimData = tCtx.getImageData(0, 0, trimmed.width, trimmed.height);
    const bounds = detectSignatureBoundsImageData(rawTrimData, sensitivity);
    if (!bounds.found) return cleanCanvas;

    const bw = bounds.right - bounds.left;
    const bh = bounds.bottom - bounds.top;
    const padX = Math.round((bw * paddingPct) / 100);
    const padY = Math.round((bh * paddingPct) / 100);

    const out = document.createElement('canvas');
    out.width = Math.max(24, bw + padX * 2);
    out.height = Math.max(16, bh + padY * 2);
    const oCtx = out.getContext('2d');
    if (!oCtx) return cleanCanvas;
    if (!(transparentBg && outputMime !== 'image/jpeg')) {
      oCtx.fillStyle = '#FFFFFF';
      oCtx.fillRect(0, 0, out.width, out.height);
    }
    oCtx.drawImage(cleanCanvas, bounds.left, bounds.top, bw, bh, padX, padY, bw, bh);
    return out;
  }, [rawImg, rotationDeg, trimTop, trimBottom, trimLeft, trimRight, sensitivity, inkMode, cleanPaper, transparentBg, outputMime, autoCrop, paddingPct]);

  useEffect(() => {
    if (!previewRef.current || !processedCanvas) return;
    const dest = previewRef.current;
    dest.width = processedCanvas.width;
    dest.height = processedCanvas.height;
    const ctx = dest.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, dest.width, dest.height);
    ctx.drawImage(processedCanvas, 0, 0);
  }, [processedCanvas]);

  const applyPreset = (id: string) => {
    setPresetId(id);
    const p = SIGN_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setTargetKb(p.kb);
    if (p.w > 0 && p.h > 0) {
      setCustomW(p.w);
      setCustomH(p.h);
    }
  };

  const exportSignature = async () => {
    if (!processedCanvas) return;
    setBusy(true);
    setError(null);
    try {
      const preset = SIGN_PRESETS.find((x) => x.id === presetId);
      const lockExact = preset && preset.id !== 'auto';
      const fillHex = transparentBg && outputMime !== 'image/jpeg' ? 'transparent' : '#FFFFFF';
      const res = await compressCanvasToTargetKb(processedCanvas, {
        targetKb: Math.max(4, Math.min(2000, targetKb)),
        mimeType: outputMime,
        exactWidth: lockExact ? Math.max(40, Math.min(1200, customW)) : undefined,
        exactHeight: lockExact ? Math.max(20, Math.min(600, customH)) : undefined,
        fillHex,
      });

      setLastOutput({
        bytes: res.bytes,
        width: res.width,
        height: res.height,
        hitTarget: res.hitTarget,
      });

      const baseName = rawName.replace(/\.[^.]+$/, '');
      const url = URL.createObjectURL(res.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${baseName}-${res.width}x${res.height}-${targetKb}kb.${extensionForMime(outputMime)}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not export signature.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tool-panel">
      <p className="muted">
        Auto-crop a handwritten signature, remove paper shadows, deepen ink, and compress to exact KB (<strong>SSC, UPSC, IBPS, PAN</strong>) — 100% private in your browser.
      </p>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <div className="segmented" role="group" aria-label="Signature input mode">
        <button
          id="btn-sig-mode-upload"
          type="button"
          className={`seg-btn ${mode === 'upload' ? 'selected' : ''}`}
          onClick={() => setMode('upload')}
        >
          Upload Photo
        </button>
        <button
          id="btn-sig-mode-draw"
          type="button"
          className={`seg-btn ${mode === 'draw' ? 'selected' : ''}`}
          onClick={() => setMode('draw')}
        >
          Draw Signature
        </button>
      </div>

      {mode === 'draw' && (
        <div className="control-card">
          <div className="control-card-head">
            <span className="field-label" style={{ margin: 0 }}>
              Sign inside the box below
            </span>
            <button type="button" className="btn-link" onClick={clearPad}>
              Clear
            </button>
          </div>
          <canvas
            ref={padRef}
            width={640}
            height={220}
            style={{
              width: '100%',
              height: 'auto',
              border: '1px dashed var(--border)',
              borderRadius: 8,
              background: '#fff',
              touchAction: 'none',
              cursor: 'crosshair',
            }}
            onPointerDown={handlePadDown}
            onPointerMove={handlePadMove}
            onPointerUp={handlePadUp}
            onPointerCancel={handlePadUp}
          />
          <button
            id="btn-sig-use-drawing"
            type="button"
            className="btn btn-primary"
            disabled={!padHasInk}
            onClick={() => void useDrawing()}
          >
            Use Drawing &amp; Auto-Crop
          </button>
        </div>
      )}

      {mode === 'upload' && !rawImg && (
        <label htmlFor="sig-file-input" className="upload-zone">
          <input
            ref={inputRef}
            id="sig-file-input"
            type="file"
            accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
            onChange={(e) => void handleFile(e.target.files?.[0] ?? null)}
          />
          <span className="upload-title">Tap to upload signature photo</span>
          <span className="upload-hint">Auto-crops ink, cleans shadows &amp; compresses to 10–50 KB</span>
        </label>
      )}

      {mode === 'upload' && rawImg && (
        <>
          <div className="sheet-preview-wrap">
            <canvas
              ref={previewRef}
              className="sheet-preview-canvas"
              style={{
                maxHeight: 170,
                backgroundImage:
                  transparentBg && outputMime !== 'image/jpeg'
                    ? 'linear-gradient(45deg, #e5e7eb 25%, transparent 25%), linear-gradient(-45deg, #e5e7eb 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e5e7eb 75%), linear-gradient(-45deg, transparent 75%, #e5e7eb 75%)'
                    : undefined,
                backgroundSize: '16px 16px',
                backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
              }}
              aria-label="Cleaned and cropped signature preview"
            />
            <div className="preview-caption tabular">
              {processedCanvas ? `${processedCanvas.width} × ${processedCanvas.height} px` : ''} • Original{' '}
              {formatFileSize(rawBytes)}
              {lastOutput && (
                <>
                  {' '}→ Exported <strong>{formatFileSize(lastOutput.bytes)}</strong> ({lastOutput.width}×
                  {lastOutput.height} px)
                </>
              )}
            </div>
          </div>

          <div className="control-card">
            <div className="control-card-head">
              <span className="field-label" style={{ margin: 0 }}>
                Clean &amp; Crop Controls
              </span>
              <button
                type="button"
                className="mini-chip"
                onClick={() => setRotationDeg((r) => ((r + 90) % 360) as 0 | 90 | 180 | 270)}
              >
                Rotate 90°
              </button>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14 }}>
              <label className="check-row">
                <input
                  id="chk-sig-autocrop"
                  type="checkbox"
                  checked={autoCrop}
                  onChange={(e) => setAutoCrop(e.target.checked)}
                />
                <span>Auto-crop tight around ink</span>
              </label>
              <label className="check-row">
                <input
                  id="chk-sig-cleanpaper"
                  type="checkbox"
                  checked={cleanPaper}
                  onChange={(e) => setCleanPaper(e.target.checked)}
                />
                <span>Clean paper shadows</span>
              </label>
              {outputMime !== 'image/jpeg' && (
                <label className="check-row">
                  <input
                    id="chk-sig-transparent"
                    type="checkbox"
                    checked={transparentBg}
                    onChange={(e) => setTransparentBg(e.target.checked)}
                  />
                  <span>Transparent background</span>
                </label>
              )}
            </div>

            <div className="field-grid">
              <label className="field" htmlFor="select-sig-ink">
                <span className="field-label">Ink Colour</span>
                <select
                  id="select-sig-ink"
                  className="select"
                  value={inkMode}
                  onChange={(e) => setInkMode(e.target.value as SignatureInkMode)}
                >
                  <option value="black">Deep Black (Best for Forms)</option>
                  <option value="blue">Royal Blue Ball Pen</option>
                  <option value="original">Original Ink Colour</option>
                </select>
              </label>
              <label className="slider-label" htmlFor="range-sig-sens">
                <span>Ink Sensitivity ({sensitivity})</span>
                <input
                  id="range-sig-sens"
                  type="range"
                  className="range-input"
                  min={20}
                  max={92}
                  value={sensitivity}
                  onChange={(e) => setSensitivity(Number(e.target.value))}
                />
              </label>
            </div>

            {autoCrop && (
              <label className="slider-label" htmlFor="range-sig-pad">
                <span>White Border Padding ({paddingPct}%)</span>
                <input
                  id="range-sig-pad"
                  type="range"
                  className="range-input"
                  min={2}
                  max={30}
                  value={paddingPct}
                  onChange={(e) => setPaddingPct(Number(e.target.value))}
                />
              </label>
            )}

            <details>
              <summary className="btn-link" style={{ cursor: 'pointer', listStyle: 'none' }}>
                Manual Edge Trim (remove notebook edges / borders)
              </summary>
              <div className="slider-grid" style={{ marginTop: 8 }}>
                <label className="slider-label">
                  <span>Trim Top ({trimTop}%)</span>
                  <input type="range" className="range-input" min={0} max={40} value={trimTop} onChange={(e) => setTrimTop(Number(e.target.value))} />
                </label>
                <label className="slider-label">
                  <span>Trim Bottom ({trimBottom}%)</span>
                  <input type="range" className="range-input" min={0} max={40} value={trimBottom} onChange={(e) => setTrimBottom(Number(e.target.value))} />
                </label>
                <label className="slider-label">
                  <span>Trim Left ({trimLeft}%)</span>
                  <input type="range" className="range-input" min={0} max={40} value={trimLeft} onChange={(e) => setTrimLeft(Number(e.target.value))} />
                </label>
                <label className="slider-label">
                  <span>Trim Right ({trimRight}%)</span>
                  <input type="range" className="range-input" min={0} max={40} value={trimRight} onChange={(e) => setTrimRight(Number(e.target.value))} />
                </label>
              </div>
            </details>
          </div>

          <div className="control-card">
            <label className="field" htmlFor="select-sig-preset">
              <span className="field-label">Portal Preset &amp; Compression</span>
              <select
                id="select-sig-preset"
                className="select"
                value={presetId}
                onChange={(e) => applyPreset(e.target.value)}
              >
                {SIGN_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>

            <div className="field-grid">
              <label className="field" htmlFor="input-sig-kb">
                <span className="field-label">Target Max KB</span>
                <input
                  id="input-sig-kb"
                  type="number"
                  className="input"
                  min={4}
                  max={2000}
                  value={targetKb}
                  onChange={(e) => setTargetKb(Number(e.target.value))}
                />
              </label>
              <label className="field" htmlFor="select-sig-mime">
                <span className="field-label">Format</span>
                <select
                  id="select-sig-mime"
                  className="select"
                  value={outputMime}
                  onChange={(e) => setOutputMime(e.target.value as OutputImageMime)}
                >
                  <option value="image/jpeg">JPG (Most Exam Portals)</option>
                  <option value="image/png">PNG (Sharp / Transparent)</option>
                  <option value="image/webp">WebP (Smallest)</option>
                </select>
              </label>
            </div>

            {presetId !== 'auto' && (
              <div className="field-grid">
                <label className="field" htmlFor="input-sig-w">
                  <span className="field-label">Width (px)</span>
                  <input id="input-sig-w" type="number" className="input" min={40} max={1200} value={customW} onChange={(e) => setCustomW(Number(e.target.value))} />
                </label>
                <label className="field" htmlFor="input-sig-h">
                  <span className="field-label">Height (px)</span>
                  <input id="input-sig-h" type="number" className="input" min={20} max={600} value={customH} onChange={(e) => setCustomH(Number(e.target.value))} />
                </label>
              </div>
            )}
          </div>

          <div className="tool-actions">
            <label htmlFor="sig-replace-input" className="btn btn-secondary" style={{ textAlign: 'center' }}>
              <input
                id="sig-replace-input"
                type="file"
                accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                style={{ display: 'none' }}
                onChange={(e) => void handleFile(e.target.files?.[0] ?? null)}
              />
              Change Photo
            </label>
            <button
              id="btn-sig-download"
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void exportSignature()}
            >
              {busy ? 'Compressing…' : `Download (≤ ${targetKb} KB)`}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
