import { useEffect, useMemo, useRef, useState } from 'react';
import {
  imageToCanvas,
  processDocumentCanvas,
  type DocumentEnhanceMode,
} from './imageProcessing';
import { canvasToPngFile, loadImageElement } from './sheetLayout';

export interface DocumentScanOptions {
  autoCrop: boolean;
  enhanceMode: DocumentEnhanceMode;
  rotationDeg: 0 | 90 | 180 | 270;
}

interface DocumentScanPanelProps {
  imageUrl: string;
  fileName: string;
  options: DocumentScanOptions;
  onChange: (next: DocumentScanOptions) => void;
  onProcessedCanvasReady: (canvas: HTMLCanvasElement | null, isModified: boolean) => void;
}

export function DocumentScanPanel({
  imageUrl,
  fileName,
  options,
  onChange,
  onProcessedCanvasReady,
}: DocumentScanPanelProps) {
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [loadedImg, setLoadedImg] = useState<HTMLImageElement | null>(null);

  useEffect(() => {
    let active = true;
    void loadImageElement(imageUrl)
      .then((img) => {
        if (active) setLoadedImg(img);
      })
      .catch(() => {
        if (active) setLoadedImg(null);
      });
    return () => {
      active = false;
    };
  }, [imageUrl]);

  const isModified =
    options.autoCrop || options.enhanceMode !== 'none' || options.rotationDeg !== 0;

  const processed = useMemo(() => {
    if (!loadedImg || !isModified) return null;
    const base = imageToCanvas(loadedImg, options.rotationDeg, 1600);
    return processDocumentCanvas(base, {
      autoCrop: options.autoCrop,
      enhanceMode: options.enhanceMode,
      maxOutputDim: 1600,
    });
  }, [loadedImg, isModified, options.autoCrop, options.enhanceMode, options.rotationDeg]);

  useEffect(() => {
    onProcessedCanvasReady(processed?.canvas ?? null, isModified);
  }, [processed, isModified, onProcessedCanvasReady]);

  useEffect(() => {
    if (!previewCanvasRef.current || !processed?.canvas) return;
    const src = processed.canvas;
    const maxPreview = 420;
    const scale = Math.max(src.width, src.height) > maxPreview ? maxPreview / Math.max(src.width, src.height) : 1;
    previewCanvasRef.current.width = Math.max(1, Math.round(src.width * scale));
    previewCanvasRef.current.height = Math.max(1, Math.round(src.height * scale));
    const ctx = previewCanvasRef.current.getContext('2d');
    if (ctx) {
      ctx.drawImage(src, 0, 0, previewCanvasRef.current.width, previewCanvasRef.current.height);
    }
  }, [processed]);

  const handleDownloadEnhanced = async () => {
    if (!processed?.canvas) return;
    const baseName = fileName.replace(/\.[^.]+$/, '') || 'document';
    const file = await canvasToPngFile(processed.canvas, `${baseName}-enhanced.png`);
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="control-card">
      <div className="control-card-head">
        <span className="field-label">Document Scan Tools</span>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className="btn-link"
            onClick={() =>
              onChange({
                ...options,
                rotationDeg: ((options.rotationDeg + 90) % 360) as DocumentScanOptions['rotationDeg'],
              })
            }
          >
            Rotate 90°
          </button>
          {isModified && (
            <button
              type="button"
              className="btn-link"
              onClick={() => onChange({ autoCrop: false, enhanceMode: 'none', rotationDeg: 0 })}
            >
              Reset
            </button>
          )}
        </div>
      </div>

      <label className="check-row">
        <input
          id="chk-doc-autocrop"
          type="checkbox"
          checked={options.autoCrop}
          onChange={(e) => onChange({ ...options, autoCrop: e.target.checked })}
        />
        <span>Auto-crop &amp; straighten document edges</span>
      </label>

      {options.autoCrop && processed && (
        <span className={processed.detection.found ? 'status-mini ok' : 'status-mini'}>
          {processed.detection.reason}
        </span>
      )}

      <div className="field">
        <span className="field-label" style={{ fontSize: 12 }}>
          Enhance Readability
        </span>
        <div className="chip-row" role="group" aria-label="Document enhancement mode">
          {(
            [
              ['none', 'Original'],
              ['bw_scan', 'Clean Scan (B&W)'],
              ['colour_boost', 'Magic Colour'],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              id={`btn-doc-enhance-${mode}`}
              type="button"
              className={`mini-chip ${options.enhanceMode === mode ? 'selected' : ''}`}
              onClick={() => onChange({ ...options, enhanceMode: mode })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {isModified && processed && (
        <div className="sheet-preview-wrap" style={{ padding: 8 }}>
          <canvas
            ref={previewCanvasRef}
            className="sheet-preview-canvas"
            style={{ maxHeight: 220 }}
            aria-label="Enhanced and cropped document preview"
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
            <span className="preview-caption tabular">
              {processed.canvas.width} × {processed.canvas.height} px
            </span>
            <button type="button" className="btn-link" onClick={() => void handleDownloadEnhanced()}>
              Download PNG
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
