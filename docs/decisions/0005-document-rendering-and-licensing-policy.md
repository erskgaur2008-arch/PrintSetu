# ADR 0005: Document Inspection, Rendering and Commercial Licensing Policy

- **Status:** Accepted
- **Date:** 2026-12-25

## Context
Windows Print Spooler does not reliably print raw PDF files across all consumer/office printer drivers. Meanwhile, PrintSetu is a commercial closed-source product, so copyleft/AGPL dependencies carry serious licensing obligations.

## Decision
1. **PDF metadata inspection (page count, dimensions, validation):** Use **PdfPig** (Apache-2.0, pure C#, cross-platform).
2. **PDF rasterization for printing & preview:** Evaluate **Windows.Data.Pdf** (OS built-in WinRT) and **PDFium** (`BSD-3`) in Phase 4 against real printers for DPI, font fidelity, colour accuracy, and memory limits.
3. **Image decoding, cropping, passport sheets & PDF generation:** Prefer **SkiaSharp** (`MIT`). Any additional imaging library (e.g., ImageSharp) must pass a commercial license-tier check before adoption.
4. **Prohibited without explicit commercial license:** **Ghostscript (AGPL)**, **MuPDF (AGPL)**, **iText (AGPL)**, and unverified native binaries.
5. **Defensive limits:** Enforce byte size, page count, pixel dimension, parse timeout, and memory limits on every untrusted upload.

## Consequences
- Safe commercial distribution without unexpected AGPL source-disclosure obligations.
- Final rasterizer selection (`Windows.Data.Pdf` vs `PDFium`) will be recorded in ADR 0009 during Phase 4 hardware testing.
