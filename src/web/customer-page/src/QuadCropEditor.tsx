import { useRef, useState } from 'react';
import type { DocumentQuad, Point2D } from './imageProcessing';

type CornerKey = keyof DocumentQuad;

const CORNERS: Array<{ key: CornerKey; label: string }> = [
  { key: 'topLeft', label: 'Top-left corner' },
  { key: 'topRight', label: 'Top-right corner' },
  { key: 'bottomRight', label: 'Bottom-right corner' },
  { key: 'bottomLeft', label: 'Bottom-left corner' },
];

export function createFullFrameQuad(width: number, height: number, insetRatio = 0.03): DocumentQuad {
  const dx = width * insetRatio;
  const dy = height * insetRatio;
  return {
    topLeft: { x: dx, y: dy },
    topRight: { x: width - dx, y: dy },
    bottomRight: { x: width - dx, y: height - dy },
    bottomLeft: { x: dx, y: height - dy },
  };
}

const ID1_ASPECT = 85.6 / 54.0;

export function createAspectFrameQuad(
  width: number,
  height: number,
  orientation: 'landscape' | 'portrait',
  coverage = 0.72,
): DocumentQuad {
  const ratio = orientation === 'landscape' ? ID1_ASPECT : 1 / ID1_ASPECT;
  const maxW = width * coverage;
  const maxH = height * coverage;
  let frameW = maxW;
  let frameH = frameW / ratio;
  if (frameH > maxH) {
    frameH = maxH;
    frameW = frameH * ratio;
  }
  const left = (width - frameW) / 2;
  const top = (height - frameH) / 2;
  return {
    topLeft: { x: left, y: top },
    topRight: { x: left + frameW, y: top },
    bottomRight: { x: left + frameW, y: top + frameH },
    bottomLeft: { x: left, y: top + frameH },
  };
}

interface QuadCropEditorProps {
  imageDataUrl: string;
  imageWidth: number;
  imageHeight: number;
  quad: DocumentQuad;
  orientation?: 'landscape' | 'portrait';
  onChange: (next: DocumentQuad) => void;
  onAutoDetect: () => void;
  onFullFrame: () => void;
  onSelectOrientation?: (orientation: 'landscape' | 'portrait') => void;
  onRotate: () => void;
  onDone: () => void;
}

export function QuadCropEditor({
  imageDataUrl,
  imageWidth,
  imageHeight,
  quad,
  orientation,
  onChange,
  onAutoDetect,
  onFullFrame,
  onSelectOrientation,
  onRotate,
  onDone,
}: QuadCropEditorProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState<CornerKey | null>(null);

  const clientToImagePoint = (clientX: number, clientY: number): Point2D | null => {
    const stage = stageRef.current;
    if (!stage) return null;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return { x: nx * imageWidth, y: ny * imageHeight };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    const pt = clientToImagePoint(e.clientX, e.clientY);
    if (!pt) return;
    onChange({ ...quad, [dragging]: pt });
  };

  const endDrag = () => {
    setDragging(null);
  };

  const toPercentX = (x: number) => `${(x / imageWidth) * 100}%`;
  const toPercentY = (y: number) => `${(y / imageHeight) * 100}%`;

  const polyPoints = `${quad.topLeft.x},${quad.topLeft.y} ${quad.topRight.x},${quad.topRight.y} ${quad.bottomRight.x},${quad.bottomRight.y} ${quad.bottomLeft.x},${quad.bottomLeft.y}`;

  return (
    <div className="crop-editor">
      <div className="crop-editor-hint">
        Drag the 4 teal dots to match the exact card corners, or pick Landscape / Portrait frame.
      </div>

      <div
        ref={stageRef}
        className="crop-stage"
        style={{ aspectRatio: `${imageWidth} / ${imageHeight}` }}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onPointerLeave={endDrag}
      >
        <img src={imageDataUrl} alt="Adjust card corners" className="crop-stage-img" draggable={false} />

        <svg
          className="crop-stage-svg"
          viewBox={`0 0 ${imageWidth} ${imageHeight}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <polygon
            points={polyPoints}
            fill="rgba(15, 92, 82, 0.14)"
            stroke="#0F5C52"
            strokeWidth={Math.max(3, imageWidth * 0.008)}
          />
        </svg>

        {CORNERS.map(({ key, label }) => {
          const p = quad[key];
          return (
            <button
              key={key}
              type="button"
              className={`crop-handle ${dragging === key ? 'dragging' : ''}`}
              aria-label={label}
              style={{ left: toPercentX(p.x), top: toPercentY(p.y) }}
              onPointerDown={(e) => {
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                setDragging(key);
              }}
            />
          );
        })}
      </div>

      <div className="crop-toolbar">
        {onSelectOrientation && (
          <>
            <button
              type="button"
              className={`mini-chip ${orientation === 'landscape' ? 'selected' : ''}`}
              onClick={() => onSelectOrientation('landscape')}
            >
              Landscape Frame
            </button>
            <button
              type="button"
              className={`mini-chip ${orientation === 'portrait' ? 'selected' : ''}`}
              onClick={() => onSelectOrientation('portrait')}
            >
              Portrait Frame
            </button>
          </>
        )}
        <button type="button" className="mini-chip" onClick={onAutoDetect}>
          Auto Detect
        </button>
        <button type="button" className="mini-chip" onClick={onFullFrame}>
          Full Photo
        </button>
        <button type="button" className="mini-chip" onClick={onRotate}>
          Rotate 90°
        </button>
        <button type="button" className="mini-chip selected" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}
