# ADR 0009 — Multi-Vendor Printer Capability, Rasterizer & Status Strategy

- **Status:** Accepted baseline (physical hardware verification required per declared model/driver)
- **Date:** 2026-12-25
- **Supersedes / Resolves:** Open ADR `0009` placeholder in `docs/decisions/README.md`

## Context
Indian digital print shops commonly operate a mixed fleet spanning **Canon, Epson, Kyocera, Brother, HP, and Konica Minolta** (plus Microsoft Print to PDF / IPP Class Drivers for virtual or fallback testing). These vendors expose substantially different Windows driver stacks:
- Consumer/ink-tank printers (e.g., Epson EcoTank / L-series, Canon G-series / PIXMA, HP Smart Tank / DeskJet, Brother DCP/MFC host-based) generally **reject raw PDF bytes** sent with Win32 spooler datatype `"RAW"`.
- Enterprise MFPs (e.g., Kyocera TASKalfa / ECOSYS, Konica Minolta bizhub, Canon imageRUNNER ADVANCE, HP LaserJet Enterprise, Brother BR-Script) frequently support PCL6/UFR II/KPDL/PS — and **only a subset** support native PDF-direct (`RAW`) passthrough.
- Vendor drivers also return inconsistent paper-size names (e.g., `"A4 210 x 297 mm"`, `"A4(210x297mm)"`, `"ISO A4"`, `"10x15cm (4x6 in)"`, `"Legal 8.5 x 14 in"`).
- Under [ADR 0005](0005-document-rendering-and-licensing-policy.md), AGPL PDF tools (`Ghostscript`, `MuPDF`, `iText`) are prohibited.

## Decision
1. **Default dispatch path — Driver-Rasterized (`Windows.Data.Pdf` → Windows GDI/XPS Print Pipeline):**
   - All 6 vendor families (**Canon, Epson, Kyocera, Brother, HP, Konica Minolta**) and Generic/Unknown printers default to **`DriverRasterized`** dispatch behind `IDocumentRasterPrintAdapter`.
   - `Windows.Data.Pdf` ships inside Windows 10 22H2 / Windows 11 with **zero external licensing cost** and renders pages cleanly to vendor-installed Windows drivers (`UFR II`, `ESC/P-R`, `KX`, `PCL6`, `BR-Script`, `PS`, `GDI`).
   - `PDFium` (`BSD-3-Clause`) remains the documented fallback if physical testing reveals edge-case PDF rendering issues (e.g., complex CID fonts or transparency flattening).
2. **Strict opt-in for `RAW` PDF-Direct passthrough:**
   - Raw `"RAW"` PDF submission is **disabled by default** and **blocked unconditionally** on host-based/inkjet/consumer driver profiles (even if opted in).
   - It may only be enabled explicitly (`allowRawPdfDirect: true`) for an enterprise PS/KPDL/PDF-direct queue after verifying physical output on that exact model/driver.
3. **Cross-vendor paper-size normalization & placement math:**
   - `VendorPrinterProfileResolver.NormalizePaperSize` maps vendor-specific paper names to canonical tokens (`A4`, `A3`, `A5`, `Legal`, `Letter`, `4x6`) before capability matching.
   - `PageScaleCalculator` computes exact aspect-ratio-preserving millimeter rectangles for `fit`, `actual_size`, and `shrink_oversized` (`actual_size` centers without upscaling; `shrink_oversized` downscales oversized pages while leaving smaller pages at 1:1).
4. **Honest verification & consumables reporting:**
   - Every vendor profile ships with `verificationStatus = "unverified_hardware"` until the specific make, model, driver version, and connection type pass the physical checklist in [HARDWARE_ACCEPTANCE_CHECKLIST.md](../operator-guide/HARDWARE_ACCEPTANCE_CHECKLIST.md).
   - Spooler acceptance (`AcceptedBySpooler`) **never** marks a job physically `completed`.
   - Consumables remain `"unavailable"` unless reliably reported by the driver/SNMP adapter — never estimated or fabricated.

## Target Vendor Matrix (Status Prior to Physical Testing)
| Vendor | Typical Print Shop Families | Common Windows Drivers | Default Dispatch | Raw PDF Opt-In Allowed? | Physical Verification Status |
|---|---|---|---|---|---|
| Canon | imageRUNNER, LBP, MF, G-series, PIXMA | UFR II, PCL6, PS, IJ GDI | `DriverRasterized` | Enterprise UFR II/PS/iR only | Not yet physically verified |
| Epson | EcoTank, L-series, WorkForce, SureColor | ESC/P-R, Universal, PCL | `DriverRasterized` | No (default blocked) | Not yet physically verified |
| Kyocera | ECOSYS, TASKalfa | KX Driver, KPDL (PS), PCL6 | `DriverRasterized` | Enterprise KPDL/TASKalfa/ECOSYS only | Not yet physically verified |
| Brother | HL-, DCP-, MFC- series | PCL6, BR-Script3, GDI | `DriverRasterized` | BR-Script/PCL enterprise only | Not yet physically verified |
| HP | LaserJet, Smart Tank, OfficeJet, DeskJet | PCL6, UPD, PS, IJ GDI | `DriverRasterized` | Enterprise LaserJet/UPD PS only | Not yet physically verified |
| Konica Minolta | bizhub series | PCL6, PS, Universal | `DriverRasterized` | Enterprise bizhub/PS only | Not yet physically verified |
| Generic / Virtual | Microsoft Print to PDF, IPP Class, WSD | OS inbox drivers | `DriverRasterized` | No | Not yet physically verified |

## Consequences
- Prevents sending unreadable raw PDF bytes to consumer/ink-tank/GDI printers on first real shop installation.
- Keeps `PrintSetu.Printing` cross-platform (`net10.0`) with zero WinRT/AGPL dependency leak while allowing Windows hosts to plug in `Windows.Data.Pdf` via `IDocumentRasterPrintAdapter`.
- Requires filling in the per-model results table in `HARDWARE_ACCEPTANCE_CHECKLIST.md` before marking any specific model "supported".
