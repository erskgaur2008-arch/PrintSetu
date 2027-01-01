import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildDefaultAadhaarResult,
  buildDefaultEPanResult,
  buildDefaultEVoterResult,
  cropCanvasToDataUrl,
  detectIdCardsFromPdfRgba,
  PdfPasswordRequiredError,
  renderPdfFirstPageToCanvas,
  renderPdfPageToCanvas,
  type PdfDocumentMode,
} from './aadhaarPdfCrop';
import { autoEnhanceCanvas, detectIdCardQuad, type CardOrientation } from './idCardDetector';
import {
  DEFAULT_IMAGE_ADJUSTMENTS,
  applyImageAdjustmentsCanvas,
  imageToCanvas,
  warpCanvasWithQuad,
  type DocumentQuad,
  type ImageAdjustments,
} from './imageProcessing';
import { QuadCropEditor, createAspectFrameQuad } from './QuadCropEditor';
import type { PrintConfig } from './types';
import {
  canvasToPngFile,
  computeIdFrontBackA4,
  drawIdCardSheet,
  loadImageElement,
  type PhotoFraming,
} from './sheetLayout';

function toGrayscaleCanvas(sourceCanvas: HTMLCanvasElement): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = sourceCanvas.width;
  out.height = sourceCanvas.height;
  const ctx = out.getContext('2d');
  if (!ctx) return sourceCanvas;
  ctx.drawImage(sourceCanvas, 0, 0);
  const img = ctx.getImageData(0, 0, out.width, out.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const g = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
    d[i] = g;
    d[i + 1] = g;
    d[i + 2] = g;
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

const CRISP_XEROX_PRESET: ImageAdjustments = {
  brightness: 15,
  contrast: 20,
  sharpness: 40,
};

interface IdCardToolProps {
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

interface SideState {
  url: string | null;
  img: HTMLImageElement | null;
  name: string | null;
  rotationDeg: 0 | 90 | 180 | 270;
  quad: DocumentQuad | null;
  detectStatus: 'auto' | 'manual' | 'full';
  detectMethod: string;
  detectMessage: string;
}

const EMPTY_SIDE: SideState = {
  url: null,
  img: null,
  name: null,
  rotationDeg: 0,
  quad: null,
  detectStatus: 'full',
  detectMethod: '',
  detectMessage: '',
};

const CARD_SIZES = {
  standard: { shortMm: 54.0, longMm: 85.6, labelPrefix: 'Standard' },
  large: { shortMm: 60.0, longMm: 96.0, labelPrefix: 'Large Copy' },
} as const;

export function IdCardTool({ availablePaperSizes, busy, onSheetReady }: IdCardToolProps) {
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const frontInputRef = useRef<HTMLInputElement | null>(null);
  const backInputRef = useRef<HTMLInputElement | null>(null);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);

  const [front, setFront] = useState<SideState>(EMPTY_SIDE);
  const [back, setBack] = useState<SideState>(EMPTY_SIDE);
  const [editingSide, setEditingSide] = useState<'front' | 'back' | null>(null);
  const [grayscale, setGrayscale] = useState(true);
  const [enhanceScan, setEnhanceScan] = useState(true);
  const [whiteBgScan, setWhiteBgScan] = useState(false);
  const [adjustments, setAdjustments] = useState<ImageAdjustments>(DEFAULT_IMAGE_ADJUSTMENTS);
  const [cardSizeKey, setCardSizeKey] = useState<'standard' | 'large'>('standard');
  const [cardOrientation, setCardOrientation] = useState<'landscape' | 'portrait'>('landscape');
  const [verticalAlign, setVerticalAlign] = useState<'top' | 'center'>('top');
  const [showBorder, setShowBorder] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pendingPdf, setPendingPdf] = useState<File | null>(null);
  const [pdfPassword, setPdfPassword] = useState('');
  const [pdfStatus, setPdfStatus] = useState<string | null>(null);
  const [pdfDocMode, setPdfDocMode] = useState<PdfDocumentMode>('auto');

  const sizeSpec = CARD_SIZES[cardSizeKey];
  const cardWidthMm = cardOrientation === 'portrait' ? sizeSpec.shortMm : sizeSpec.longMm;
  const cardHeightMm = cardOrientation === 'portrait' ? sizeSpec.longMm : sizeSpec.shortMm;
  const cardSizeLabel = `${sizeSpec.labelPrefix} (${cardWidthMm} × ${cardHeightMm} mm)`;

  // Prints starting from Top Centre (12 mm top margin) by default; portrait cards sit side-by-side.
  const layout = useMemo(
    () => computeIdFrontBackA4(cardWidthMm, cardHeightMm, 14.0, 300, verticalAlign, 12.0),
    [cardWidthMm, cardHeightMm, verticalAlign],
  );

  const frontBase = useMemo(() => {
    if (!front.img) return null;
    const raw = imageToCanvas(front.img, front.rotationDeg, 1200);
    return { canvas: raw, dataUrl: raw.toDataURL('image/jpeg', 0.9) };
  }, [front.img, front.rotationDeg]);

  const backBase = useMemo(() => {
    if (!back.img) return null;
    const raw = imageToCanvas(back.img, back.rotationDeg, 1200);
    return { canvas: raw, dataUrl: raw.toDataURL('image/jpeg', 0.9) };
  }, [back.img, back.rotationDeg]);

  // Crop FIRST so background mats/tables never skew the card's auto-brightness histogram.
  const processCroppedSide = (baseCanvas: HTMLCanvasElement, quad: DocumentQuad | null): HTMLCanvasElement => {
    const useThreshold = whiteBgScan && grayscale;
    const cropped = warpCanvasWithQuad(baseCanvas, quad, useThreshold ? 'bw_scan' : 'none', 1200);
    if (useThreshold) return cropped;
    const leveled = enhanceScan ? autoEnhanceCanvas(cropped) : cropped;
    return grayscale ? toGrayscaleCanvas(leveled) : leveled;
  };

  const croppedFront = useMemo(
    () => (frontBase ? processCroppedSide(frontBase.canvas, front.quad) : null),
    [frontBase, front.quad, enhanceScan, whiteBgScan, grayscale],
  );

  const croppedBack = useMemo(
    () => (backBase ? processCroppedSide(backBase.canvas, back.quad) : null),
    [backBase, back.quad, enhanceScan, whiteBgScan, grayscale],
  );

  // Fast O(n) pass memoized separately so dragging Brightness / Contrast / Sharpness feels instant.
  const warpedFront = useMemo(
    () => (croppedFront ? applyImageAdjustmentsCanvas(croppedFront, adjustments) : null),
    [croppedFront, adjustments],
  );

  const warpedBack = useMemo(
    () => (croppedBack ? applyImageAdjustmentsCanvas(croppedBack, adjustments) : null),
    [croppedBack, adjustments],
  );

  useEffect(() => {
    return () => {
      if (front.url) URL.revokeObjectURL(front.url);
    };
  }, [front.url]);

  useEffect(() => {
    return () => {
      if (back.url) URL.revokeObjectURL(back.url);
    };
  }, [back.url]);

  useEffect(() => {
    if (!previewCanvasRef.current) return;
    drawIdCardSheet(
      previewCanvasRef.current,
      layout,
      warpedFront,
      warpedBack,
      DEFAULT_FRAMING,
      DEFAULT_FRAMING,
      false,
      showBorder,
      0.28,
      'cover',
    );
  }, [layout, warpedFront, warpedBack, showBorder]);

  const formatDetectResult = (res: ReturnType<typeof detectIdCardQuad>): {
    quad: DocumentQuad | null;
    status: 'auto' | 'full';
    method: string;
    message: string;
    detectedOrientation: 'landscape' | 'portrait' | null;
  } => {
    if (res.quad && res.crop) {
      const detectedOrientation: 'landscape' | 'portrait' | null =
        res.crop.height > res.crop.width * 1.1
          ? 'portrait'
          : res.crop.width > res.crop.height * 1.1
            ? 'landscape'
            : null;
      const orientText =
        detectedOrientation === 'portrait'
          ? ' (Portrait)'
          : detectedOrientation === 'landscape'
            ? ' (Landscape)'
            : '';
      const methodLabel =
        res.crop.method === 'rotated_blob'
          ? 'Rotated edges'
          : res.crop.method === 'bright_card'
            ? 'Card contrast'
            : 'Gradient edges';
      return {
        quad: res.quad,
        status: 'auto',
        method: methodLabel,
        message: `Auto-cropped${orientText} — tap Adjust Corners to tweak`,
        detectedOrientation,
      };
    }

    return {
      quad: null,
      status: 'full',
      method: '',
      message: 'No clear edge found — tap Adjust Corners to crop',
      detectedOrientation: null,
    };
  };

  const detectForCanvas = (
    canvas: HTMLCanvasElement,
    orientation: CardOrientation = 'auto',
  ): {
    quad: DocumentQuad | null;
    status: 'auto' | 'full';
    method: string;
    message: string;
    detectedOrientation: 'landscape' | 'portrait' | null;
  } => {
    // Pass 1: 3-stage detection + edge snapping on raw canvas.
    const raw = detectIdCardQuad(canvas, orientation);
    if (raw.quad && raw.crop && raw.crop.confidence >= 0.88) {
      return formatDetectResult(raw);
    }

    // Pass 2: compare against auto-level-enhanced canvas for dark/shadowed phone photos.
    const lifted = autoEnhanceCanvas(canvas);
    const enh = detectIdCardQuad(lifted, orientation);
    if (!raw.quad) return formatDetectResult(enh);
    if (!enh.quad) return formatDetectResult(raw);
    const rawConf = raw.crop?.confidence ?? 0;
    const enhConf = enh.crop?.confidence ?? 0;
    return formatDetectResult(enhConf > rawConf ? enh : raw);
  };

  const loadSide = async (side: 'front' | 'back', file: File | null) => {
    if (!file) return;
    setLocalError(null);
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.jpg') && !lower.endsWith('.jpeg') && !lower.endsWith('.png')) {
      setLocalError('Please choose a JPG, JPEG, or PNG photo for the ID card.');
      return;
    }
    if (file.size === 0 || file.size > 25 * 1024 * 1024) {
      setLocalError('Image must be between 1 byte and 25 MB.');
      return;
    }

    const nextUrl = URL.createObjectURL(file);
    try {
      const img = await loadImageElement(nextUrl);
      // Detect at 0° with orientation='auto' so both landscape AND portrait cards stay upright;
      // tilted cards (-45° to +45°) are straightened automatically by the detector.
      const initRot: 0 | 90 = 0;
      const baseCanvas = imageToCanvas(img, initRot, 1200);
      const det = detectForCanvas(baseCanvas, 'auto');
      if (det.detectedOrientation) {
        setCardOrientation(det.detectedOrientation);
      }

      const setter = side === 'front' ? setFront : setBack;
      setter((prev) => {
        if (prev.url) URL.revokeObjectURL(prev.url);
        return {
          url: nextUrl,
          img,
          name: file.name,
          rotationDeg: initRot,
          quad: det.quad,
          detectStatus: det.status,
          detectMethod: det.method,
          detectMessage: det.message,
        };
      });
    } catch (err: unknown) {
      URL.revokeObjectURL(nextUrl);
      setLocalError(err instanceof Error ? err.message : 'Could not decode image.');
    } finally {
      const ref = side === 'front' ? frontInputRef : backInputRef;
      if (ref.current) ref.current.value = '';
    }
  };

  const rotateSide = (side: 'front' | 'back') => {
    const state = side === 'front' ? front : back;
    if (!state.img) return;
    const nextRot = ((state.rotationDeg + 90) % 360) as 0 | 90 | 180 | 270;
    const nextCanvas = imageToCanvas(state.img, nextRot, 1200);
    const det = detectForCanvas(nextCanvas, 'auto');
    if (det.detectedOrientation) {
      setCardOrientation(det.detectedOrientation);
    }
    const setter = side === 'front' ? setFront : setBack;
    setter((prev) => ({
      ...prev,
      rotationDeg: nextRot,
      quad: det.quad,
      detectStatus: det.status,
      detectMethod: det.method,
      detectMessage: det.message,
    }));
  };

  const runAutoDetect = (side: 'front' | 'back', orientation: CardOrientation = cardOrientation) => {
    const base = side === 'front' ? frontBase : backBase;
    if (!base) return;
    const det = detectForCanvas(base.canvas, orientation);
    const setter = side === 'front' ? setFront : setBack;
    setter((prev) => ({
      ...prev,
      quad: det.quad ?? createAspectFrameQuad(base.canvas.width, base.canvas.height, cardOrientation),
      detectStatus: det.status,
      detectMethod: det.method,
      detectMessage: det.status === 'auto' ? det.message : 'No clear border — drag dots manually',
    }));
  };

  const handleOrientationChange = (nextOrientation: 'landscape' | 'portrait') => {
    setCardOrientation(nextOrientation);
    // Re-detect uploaded sides that haven't been manually tweaked so crop boxes match the chosen orientation.
    if (frontBase && front.detectStatus !== 'manual') {
      const det = detectForCanvas(frontBase.canvas, nextOrientation);
      setFront((prev) => ({
        ...prev,
        quad: det.quad ?? createAspectFrameQuad(frontBase.canvas.width, frontBase.canvas.height, nextOrientation),
        detectStatus: det.status,
        detectMethod: det.method,
        detectMessage:
          det.status === 'auto'
            ? det.message
            : `Centered ${nextOrientation} frame — tap Adjust Corners to tweak`,
      }));
    }
    if (backBase && back.detectStatus !== 'manual') {
      const det = detectForCanvas(backBase.canvas, nextOrientation);
      setBack((prev) => ({
        ...prev,
        quad: det.quad ?? createAspectFrameQuad(backBase.canvas.width, backBase.canvas.height, nextOrientation),
        detectStatus: det.status,
        detectMethod: det.method,
        detectMessage:
          det.status === 'auto'
            ? det.message
            : `Centered ${nextOrientation} frame — tap Adjust Corners to tweak`,
      }));
    }
  };

  const snapEditorFrame = (side: 'front' | 'back', nextOrientation: 'landscape' | 'portrait') => {
    const base = side === 'front' ? frontBase : backBase;
    if (!base) return;
    setCardOrientation(nextOrientation);
    const frame = createAspectFrameQuad(base.canvas.width, base.canvas.height, nextOrientation);
    const setter = side === 'front' ? setFront : setBack;
    setter((prev) => ({
      ...prev,
      quad: frame,
      detectStatus: 'manual',
      detectMessage: `${nextOrientation === 'portrait' ? 'Portrait' : 'Landscape'} frame — drag corners to fit`,
    }));
  };

  const setFullFrame = (side: 'front' | 'back') => {
    const setter = side === 'front' ? setFront : setBack;
    setter((prev) => ({
      ...prev,
      quad: null,
      detectStatus: 'full',
      detectMethod: '',
      detectMessage: 'Using full photo',
    }));
  };

  const clearSide = (side: 'front' | 'back') => {
    if (editingSide === side) setEditingSide(null);
    const setter = side === 'front' ? setFront : setBack;
    setter((prev) => {
      if (prev.url) URL.revokeObjectURL(prev.url);
      return EMPTY_SIDE;
    });
  };

  const hasAnyImage = Boolean(front.img || back.img);

  const renderFullResolutionFile = async (): Promise<File> => {
    if (!hasAnyImage) {
      throw new Error('Please upload at least the front or back photo of your ID card.');
    }
    const exportCanvas = document.createElement('canvas');
    drawIdCardSheet(
      exportCanvas,
      layout,
      warpedFront,
      warpedBack,
      DEFAULT_FRAMING,
      DEFAULT_FRAMING,
      false,
      showBorder,
      1,
      'cover',
    );
    const suffix = grayscale ? 'bw' : 'colour';
    return canvasToPngFile(exportCanvas, `id-card-front-back-a4-${suffix}.png`);
  };

  const handleDownload = async () => {
    setLocalError(null);
    setGenerating(true);
    try {
      const file = await renderFullResolutionFile();
      const url = URL.createObjectURL(file);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: unknown) {
      setLocalError(err instanceof Error ? err.message : 'Could not export A4 PNG.');
    } finally {
      setGenerating(false);
    }
  };

  const handleSendToPrint = async () => {
    setLocalError(null);
    setGenerating(true);
    try {
      const file = await renderFullResolutionFile();
      const matchedA4 = availablePaperSizes.find((s) => s.toLowerCase() === 'a4');
      await onSheetReady(file, {
        serviceCode: 'print',
        paperSize: matchedA4 ?? availablePaperSizes[0] ?? 'A4',
        colorMode: grayscale ? 'bw' : 'colour',
        orientation: 'portrait',
        duplexMode: 'simplex',
        scalingMode: 'actual',
        copies: 1,
        pageRange: 'all',
      });
    } catch (err: unknown) {
      setLocalError(err instanceof Error ? err.message : 'Could not prepare A4 sheet for printing.');
    } finally {
      setGenerating(false);
    }
  };

  const importAadhaarPdf = async (file: File | null, password?: string, modeOverride?: PdfDocumentMode) => {
    if (!file) return;
    const mode = modeOverride ?? pdfDocMode;
    setLocalError(null);
    setPdfStatus(null);
    setPdfBusy(true);
    try {
      const rendered = await renderPdfFirstPageToCanvas(file, password);
      const ctx = rendered.canvas.getContext('2d');
      if (!ctx) throw new Error('Could not read rendered PDF page.');
      const rgba = ctx.getImageData(0, 0, rendered.width, rendered.height).data;
      const detected = detectIdCardsFromPdfRgba(rgba, rendered.width, rendered.height, mode);

      // Handle 2-page ID PDFs (e.g. Voter Card / DigiLocker PDF: Page 1 = Front, Page 2 = Back)
      if (!detected && rendered.pageCount >= 2) {
        const page2 = await renderPdfPageToCanvas(file, 2, password);
        const frontDataUrl = rendered.canvas.toDataURL('image/png');
        const backDataUrl = page2.canvas.toDataURL('image/png');
        const [frontImg, backImg] = await Promise.all([
          loadImageElement(frontDataUrl),
          loadImageElement(backDataUrl),
        ]);
        const frontDetect = detectForCanvas(imageToCanvas(frontImg, 0, 1200), 'auto');
        const backDetect = detectForCanvas(imageToCanvas(backImg, 0, 1200), 'auto');

        setPendingPdf(null);
        setPdfPassword('');
        setEditingSide(null);
        setEnhanceScan(false);
        setWhiteBgScan(false);
        setAdjustments(DEFAULT_IMAGE_ADJUSTMENTS);

        setFront((prev) => {
          if (prev.url?.startsWith('blob:')) URL.revokeObjectURL(prev.url);
          return {
            url: null,
            img: frontImg,
            name: `${file.name} (Page 1 - Front)`,
            rotationDeg: 0,
            quad: frontDetect.quad,
            detectStatus: frontDetect.status,
            detectMethod: frontDetect.method,
            detectMessage: frontDetect.message,
          };
        });
        setBack((prev) => {
          if (prev.url?.startsWith('blob:')) URL.revokeObjectURL(prev.url);
          return {
            url: null,
            img: backImg,
            name: `${file.name} (Page 2 - Back)`,
            rotationDeg: 0,
            quad: backDetect.quad,
            detectStatus: backDetect.status,
            detectMethod: backDetect.method,
            detectMessage: backDetect.message,
          };
        });
        setPdfStatus(`Imported 2-page PDF "${file.name}" (Page 1 → Front, Page 2 → Back).`);
        return;
      }

      const result =
        detected ??
        (mode === 'epan'
          ? buildDefaultEPanResult(rendered.width, rendered.height)
          : mode === 'evoter'
            ? buildDefaultEVoterResult(rendered.width, rendered.height)
            : buildDefaultAadhaarResult(rendered.width, rendered.height));

      const frontUrl = cropCanvasToDataUrl(rendered.canvas, result.front);
      const backUrl = cropCanvasToDataUrl(rendered.canvas, result.back);
      const [frontImg, backImg] = await Promise.all([
        loadImageElement(frontUrl),
        loadImageElement(backUrl),
      ]);

      setPendingPdf(null);
      setPdfPassword('');
      setEditingSide(null);
      setCardOrientation('landscape');
      // Digital PDF renders are already clean — disable auto-levels by default so QR codes stay razor-sharp.
      setEnhanceScan(false);
      setWhiteBgScan(false);
      setAdjustments(DEFAULT_IMAGE_ADJUSTMENTS);

      const docLabel =
        result.documentType === 'epan'
          ? 'e-PAN'
          : result.documentType === 'evoter'
            ? 'e-EPIC Voter ID'
            : 'e-Aadhaar';
      const methodNote = detected
        ? detected.method === 'borders_and_cutline'
          ? 'Auto-cropped from e-Aadhaar PDF cut-line'
          : detected.method === 'red_band_fallback'
            ? 'Auto-cropped via Aadhaar red strip (verify edges)'
            : detected.method === 'epan_tinted_cards'
              ? 'Auto-cropped from e-PAN card tint'
              : detected.method === 'epan_card_boxes'
                ? 'Auto-cropped from e-PAN card borders'
                : detected.method === 'evoter_card_boxes'
                  ? 'Auto-cropped from e-EPIC Voter ID borders'
                  : 'Auto-cropped from e-EPIC Voter ID card tint'
        : `Default ${docLabel} box applied — tweak with Adjust Corners if needed`;

      setFront((prev) => {
        if (prev.url?.startsWith('blob:')) URL.revokeObjectURL(prev.url);
        return {
          url: null,
          img: frontImg,
          name: `${file.name} (${docLabel} Front)`,
          rotationDeg: 0,
          quad: null,
          detectStatus: 'auto',
          detectMethod: result.method,
          detectMessage: methodNote,
        };
      });
      setBack((prev) => {
        if (prev.url?.startsWith('blob:')) URL.revokeObjectURL(prev.url);
        return {
          url: null,
          img: backImg,
          name: `${file.name} (${docLabel} Back)`,
          rotationDeg: 0,
          quad: null,
          detectStatus: 'auto',
          detectMethod: result.method,
          detectMessage: methodNote,
        };
      });
      setPdfStatus(
        detected
          ? `Extracted ${docLabel} Front & Back from "${file.name}" (${Math.round(result.confidence * 100)}% match).`
          : `Could not detect outer borders — applied standard ${docLabel} crop for "${file.name}".`,
      );
    } catch (err: unknown) {
      if (err instanceof PdfPasswordRequiredError) {
        setPendingPdf(file);
        setLocalError(err.message);
      } else {
        setPendingPdf(null);
        setLocalError(err instanceof Error ? err.message : 'Could not read PDF file.');
      }
    } finally {
      setPdfBusy(false);
      if (pdfInputRef.current) pdfInputRef.current.value = '';
    }
  };

  const renderSlot = (
    side: 'front' | 'back',
    label: string,
    state: SideState,
    base: { canvas: HTMLCanvasElement; dataUrl: string } | null,
    inputRef: React.RefObject<HTMLInputElement | null>,
  ) => (
    <div className="id-slot-card">
      <div className="field-label">{label}</div>
      {!state.img ? (
        <label htmlFor={`id-${side}-input`} className="upload-zone upload-zone-compact">
          <input
            ref={inputRef}
            id={`id-${side}-input`}
            type="file"
            accept=".jpg,.jpeg,.png,image/jpeg,image/png"
            onChange={(e) => void loadSide(side, e.target.files?.[0] ?? null)}
          />
          <span className="upload-title">+ Upload {side === 'front' ? 'Front' : 'Back'}</span>
          <span className="upload-hint">Auto-detect + edge snap</span>
        </label>
      ) : (
        <div className="id-slot-filled">
          <div className="doc-name" title={state.name ?? undefined}>
            {state.name}
          </div>

          <span className={state.detectStatus === 'auto' || state.detectStatus === 'manual' ? 'status-mini ok' : 'status-mini'}>
            {state.detectStatus === 'manual'
              ? 'Custom corners'
              : state.detectStatus === 'auto'
                ? 'Auto-straightened'
                : 'Full photo'}
          </span>

          {state.detectMessage && <span className="estimate-note">{state.detectMessage}</span>}

          <div className="id-slot-actions" style={{ flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`mini-chip ${editingSide === side ? 'selected' : ''}`}
              disabled={!base}
              onClick={() => {
                if (!base) return;
                if (editingSide === side) {
                  setEditingSide(null);
                  return;
                }
                const setter = side === 'front' ? setFront : setBack;
                setter((prev) => ({
                  ...prev,
                  quad:
                    prev.quad ??
                    createAspectFrameQuad(base.canvas.width, base.canvas.height, cardOrientation),
                }));
                setEditingSide(side);
              }}
            >
              Adjust Corners
            </button>
          </div>

          <div className="id-slot-actions">
            <button type="button" className="btn-link" onClick={() => rotateSide(side)}>
              Rotate 90°
            </button>
            <button type="button" className="btn-link" onClick={() => clearSide(side)}>
              Remove
            </button>
          </div>
        </div>
      )}
    </div>
  );

  const activeEditState = editingSide === 'front' ? front : editingSide === 'back' ? back : null;
  const activeEditBase = editingSide === 'front' ? frontBase : editingSide === 'back' ? backBase : null;

  return (
    <div className="tool-panel">
      <p className="muted">
        Automatically crops, rotates, and straightens card photos. Prints starting from the{' '}
        <strong>top centre</strong> of an A4 sheet.
      </p>

      {localError && (
        <div className="alert alert-error" role="alert">
          {localError}
        </div>
      )}

      {pdfStatus && (
        <div className="alert alert-success" role="status">
          {pdfStatus}
        </div>
      )}

      <div
        style={{
          border: '1px dashed var(--border, #cbd5e1)',
          borderRadius: 10,
          padding: '12px 14px',
          marginBottom: 12,
          background: 'var(--surface-soft, #f8fafc)',
          display: 'grid',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: 14 }}>Option 1: PDF Auto-Crop (e-Aadhaar / e-PAN / Voter ID e-EPIC)</div>
            <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
              Extracts Front &amp; Back from UIDAI e-Aadhaar, NSDL/Protean &amp; UTIITSL e-PAN, ECI e-EPIC Voter ID, or 2-page ID PDFs — privately in your browser (never uploaded).
            </div>
          </div>
          <label
            htmlFor="id-aadhaar-pdf-input"
            className="btn btn-primary"
            style={{ cursor: pdfBusy ? 'wait' : 'pointer', whiteSpace: 'nowrap', margin: 0 }}
          >
            <input
              ref={pdfInputRef}
              id="id-aadhaar-pdf-input"
              type="file"
              accept=".pdf,application/pdf"
              style={{ display: 'none' }}
              disabled={pdfBusy}
              onChange={(e) => void importAadhaarPdf(e.target.files?.[0] ?? null)}
            />
            {pdfBusy ? 'Cropping PDF…' : 'Import ID PDF'}
          </label>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }} role="group" aria-label="PDF document type">
          <span className="muted" style={{ fontSize: 12, marginRight: 2 }}>Document:</span>
          {([
            { id: 'auto', label: 'Auto-Detect' },
            { id: 'aadhaar', label: 'e-Aadhaar' },
            { id: 'epan', label: 'e-PAN' },
            { id: 'evoter', label: 'Voter ID / e-EPIC' },
          ] as const).map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`mini-chip ${pdfDocMode === opt.id ? 'selected' : ''}`}
              disabled={pdfBusy}
              onClick={() => setPdfDocMode(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {pendingPdf && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void importAadhaarPdf(pendingPdf, pdfPassword);
            }}
            style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}
          >
            <input
              type="password"
              value={pdfPassword}
              onChange={(e) => setPdfPassword(e.target.value)}
              placeholder="e-Aadhaar: ABCD1996 • e-PAN: DDMMYYYY"
              aria-label="ID PDF password"
              style={{ flex: 1, minWidth: 200, padding: '6px 10px', borderRadius: 6, border: '1px solid #cbd5e1' }}
              required
            />
            <button type="submit" className="btn btn-primary" disabled={pdfBusy}>
              {pdfBusy ? 'Unlocking…' : 'Unlock & Crop'}
            </button>
            <button
              type="button"
              className="btn-link"
              onClick={() => {
                setPendingPdf(null);
                setPdfPassword('');
                setLocalError(null);
              }}
            >
              Cancel
            </button>
          </form>
        )}
      </div>

      <div
        style={{
          border: '1px solid var(--border, #e2e8f0)',
          borderRadius: 10,
          padding: '12px 14px',
          marginBottom: 12,
          background: 'var(--surface-soft, #f8fafc)',
          display: 'grid',
          gap: 10,
        }}
      >
        <div>
          <div style={{ fontWeight: 700, fontSize: 14 }}>Option 2: Photo / Image Upload (Front &amp; Back — JPG / PNG)</div>
          <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
            Auto-detects, crops &amp; straightens tilted landscape or portrait card photos on any background (Aadhaar, PAN, Voter ID, DL). You can also tweak any corner manually.
          </div>
        </div>
        <div className="field-grid">
          {renderSlot('front', '1. Front Side', front, frontBase, frontInputRef)}
          {renderSlot('back', '2. Back Side', back, backBase, backInputRef)}
        </div>
      </div>

      {editingSide && activeEditState && activeEditBase && activeEditState.quad && (
        <QuadCropEditor
          imageDataUrl={activeEditBase.dataUrl}
          imageWidth={activeEditBase.canvas.width}
          imageHeight={activeEditBase.canvas.height}
          quad={activeEditState.quad}
          orientation={cardOrientation}
          onChange={(nextQuad) => {
            const setter = editingSide === 'front' ? setFront : setBack;
            setter((prev) => ({
              ...prev,
              quad: nextQuad,
              detectStatus: 'manual',
              detectMessage: 'Corners adjusted manually',
            }));
          }}
          onSelectOrientation={(nextOrient) => snapEditorFrame(editingSide, nextOrient)}
          onAutoDetect={() => runAutoDetect(editingSide, cardOrientation)}
          onFullFrame={() => {
            setFullFrame(editingSide);
            setEditingSide(null);
          }}
          onRotate={() => rotateSide(editingSide)}
          onDone={() => setEditingSide(null)}
        />
      )}

      <div className="field-grid">
        <div className="field">
          <span className="field-label">Print Style</span>
          <div className="segmented" role="group" aria-label="ID card print style">
            <button
              id="btn-id-bw"
              type="button"
              className={`seg-btn ${grayscale ? 'selected' : ''}`}
              onClick={() => setGrayscale(true)}
            >
              B&amp;W Copy
            </button>
            <button
              id="btn-id-colour"
              type="button"
              className={`seg-btn ${!grayscale ? 'selected' : ''}`}
              onClick={() => setGrayscale(false)}
            >
              Colour
            </button>
          </div>
        </div>

        <div className="field">
          <span className="field-label">A4 Position</span>
          <div className="segmented" role="group" aria-label="ID card A4 vertical position">
            <button
              id="btn-id-align-top"
              type="button"
              className={`seg-btn ${verticalAlign === 'top' ? 'selected' : ''}`}
              onClick={() => setVerticalAlign('top')}
            >
              Top Centre
            </button>
            <button
              id="btn-id-align-center"
              type="button"
              className={`seg-btn ${verticalAlign === 'center' ? 'selected' : ''}`}
              onClick={() => setVerticalAlign('center')}
            >
              Middle
            </button>
          </div>
        </div>
      </div>

      <div className="field-grid">
        <div className="field">
          <span className="field-label">Card Orientation</span>
          <div className="segmented" role="group" aria-label="ID card orientation">
            <button
              id="btn-id-orient-landscape"
              type="button"
              className={`seg-btn ${cardOrientation === 'landscape' ? 'selected' : ''}`}
              onClick={() => handleOrientationChange('landscape')}
            >
              Landscape
            </button>
            <button
              id="btn-id-orient-portrait"
              type="button"
              className={`seg-btn ${cardOrientation === 'portrait' ? 'selected' : ''}`}
              onClick={() => handleOrientationChange('portrait')}
            >
              Portrait
            </button>
          </div>
        </div>

        <div className="field">
          <span className="field-label">Card Print Size</span>
          <div className="segmented" role="group" aria-label="ID card print size">
            <button
              id="btn-id-size-standard"
              type="button"
              className={`seg-btn ${cardSizeKey === 'standard' ? 'selected' : ''}`}
              onClick={() => setCardSizeKey('standard')}
            >
              {cardOrientation === 'portrait' ? '54 × 85.6 mm' : '85.6 × 54 mm'}
            </button>
            <button
              id="btn-id-size-large"
              type="button"
              className={`seg-btn ${cardSizeKey === 'large' ? 'selected' : ''}`}
              onClick={() => setCardSizeKey('large')}
            >
              {cardOrientation === 'portrait' ? '60 × 96 mm' : '96 × 60 mm'}
            </button>
          </div>
        </div>
      </div>

      <div className="control-card">
        <div className="control-card-head">
          <span className="field-label" style={{ margin: 0 }}>
            Brightness, Contrast &amp; Sharpness
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              id="btn-id-preset-xerox"
              type="button"
              className="mini-chip"
              onClick={() => setAdjustments(CRISP_XEROX_PRESET)}
            >
              Crisp Xerox
            </button>
            <button
              id="btn-id-adjust-reset"
              type="button"
              className="mini-chip"
              disabled={
                adjustments.brightness === 0 &&
                adjustments.contrast === 0 &&
                adjustments.sharpness === 0
              }
              onClick={() => setAdjustments(DEFAULT_IMAGE_ADJUSTMENTS)}
            >
              Reset
            </button>
          </div>
        </div>

        <div className="slider-grid">
          <label className="slider-label" htmlFor="range-id-brightness">
            <span>
              Brightness ({adjustments.brightness > 0 ? `+${adjustments.brightness}` : adjustments.brightness})
            </span>
            <input
              id="range-id-brightness"
              type="range"
              className="range-input"
              min={-60}
              max={80}
              step={1}
              value={adjustments.brightness}
              onChange={(e) =>
                setAdjustments((prev) => ({ ...prev, brightness: Number(e.target.value) }))
              }
            />
          </label>

          <label className="slider-label" htmlFor="range-id-contrast">
            <span>
              Contrast ({adjustments.contrast > 0 ? `+${adjustments.contrast}` : adjustments.contrast})
            </span>
            <input
              id="range-id-contrast"
              type="range"
              className="range-input"
              min={-50}
              max={100}
              step={1}
              value={adjustments.contrast}
              onChange={(e) =>
                setAdjustments((prev) => ({ ...prev, contrast: Number(e.target.value) }))
              }
            />
          </label>

          <label className="slider-label" htmlFor="range-id-sharpness">
            <span>Sharpness ({adjustments.sharpness}%)</span>
            <input
              id="range-id-sharpness"
              type="range"
              className="range-input"
              min={0}
              max={100}
              step={1}
              value={adjustments.sharpness}
              onChange={(e) =>
                setAdjustments((prev) => ({ ...prev, sharpness: Number(e.target.value) }))
              }
            />
          </label>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <label className="check-row">
          <input
            id="chk-id-enhance"
            type="checkbox"
            checked={enhanceScan}
            onChange={(e) => setEnhanceScan(e.target.checked)}
          />
          <span>Auto-brighten &amp; clarify card (keeps faces clear)</span>
        </label>
        {grayscale && (
          <label className="check-row">
            <input
              id="chk-id-white-bg"
              type="checkbox"
              checked={whiteBgScan}
              onChange={(e) => setWhiteBgScan(e.target.checked)}
            />
            <span>High-contrast white background (best for text-only cards)</span>
          </label>
        )}
        <label className="check-row">
          <input type="checkbox" checked={showBorder} onChange={(e) => setShowBorder(e.target.checked)} />
          <span>Draw subtle border around front &amp; back card boxes</span>
        </label>
      </div>

      <div className="sheet-preview-wrap">
        <canvas
          ref={previewCanvasRef}
          className="sheet-preview-canvas"
          aria-label={`A4 ID card front and back layout preview (${cardOrientation}, ${verticalAlign === 'top' ? 'top centre' : 'middle'})`}
        />
        <div className="preview-caption tabular">
          A4 Sheet • {cardOrientation === 'portrait' ? 'Portrait Side-by-Side' : 'Landscape Stacked'} •{' '}
          {verticalAlign === 'top' ? 'Top Centre (12 mm margin)' : 'Middle'} • {cardSizeLabel} (300 DPI)
        </div>
      </div>

      <div className="tool-actions">
        <button
          id="btn-id-download"
          type="button"
          className="btn btn-secondary"
          disabled={!hasAnyImage || generating || busy}
          onClick={() => void handleDownload()}
        >
          Download A4 PNG
        </button>
        <button
          id="btn-id-send"
          type="button"
          className="btn btn-primary"
          disabled={!hasAnyImage || generating || busy}
          onClick={() => void handleSendToPrint()}
        >
          {generating || busy ? 'Preparing A4…' : 'Use A4 & Review Quote'}
        </button>
      </div>
    </div>
  );
}
