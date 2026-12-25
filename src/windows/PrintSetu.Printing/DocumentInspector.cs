using System.Buffers.Binary;
using UglyToad.PdfPig;
using UglyToad.PdfPig.Core;
using UglyToad.PdfPig.Exceptions;

namespace PrintSetu.Printing;

public sealed record DocumentPageSizeMm(int PageNumber, double WidthMm, double HeightMm);

public sealed record DocumentInspectionResult(
    bool IsValid,
    string ContentType,
    int PageCount,
    int? ImageWidthPx,
    int? ImageHeightPx,
    IReadOnlyList<DocumentPageSizeMm> PageSizesMm,
    string? ErrorCode,
    string? ErrorMessage)
{
    public static DocumentInspectionResult Invalid(string contentType, string code, string message) =>
        new(false, contentType, 0, null, null, [], code, message);
}

/// <summary>
/// Inspects uploaded PDF, PNG, and JPEG documents server-side without AGPL libraries.
/// PDF uses PdfPig (Apache-2.0); images parse header dimensions only (immune to decompression bombs).
/// </summary>
public static class DocumentInspector
{
    public const int DefaultMaxPages = 500;
    public const int DefaultMaxImageDimensionPx = 16_000;
    private const double PointsToMm = 25.4 / 72.0;

    public static DocumentInspectionResult Inspect(
        Stream stream,
        string contentType,
        int maxPages = DefaultMaxPages,
        int maxImageDimensionPx = DefaultMaxImageDimensionPx)
    {
        ArgumentNullException.ThrowIfNull(stream);
        ArgumentException.ThrowIfNullOrWhiteSpace(contentType);

        if (!stream.CanSeek)
        {
            using MemoryStream buffer = new();
            stream.CopyTo(buffer);
            buffer.Position = 0;
            return InspectSeekable(buffer, contentType, maxPages, maxImageDimensionPx);
        }

        stream.Position = 0;
        return InspectSeekable(stream, contentType, maxPages, maxImageDimensionPx);
    }

    private static DocumentInspectionResult InspectSeekable(
        Stream stream,
        string contentType,
        int maxPages,
        int maxImageDimensionPx)
    {
        return contentType.ToLowerInvariant() switch
        {
            "application/pdf" => InspectPdf(stream, maxPages),
            "image/png" => InspectPng(stream, maxImageDimensionPx),
            "image/jpeg" => InspectJpeg(stream, maxImageDimensionPx),
            _ => DocumentInspectionResult.Invalid(contentType, "unsupported_content_type", $"Unsupported content type '{contentType}'."),
        };
    }

    private static DocumentInspectionResult InspectPdf(Stream stream, int maxPages)
    {
        try
        {
            using PdfDocument pdf = PdfDocument.Open(stream);
            int count = pdf.NumberOfPages;
            if (count <= 0)
            {
                return DocumentInspectionResult.Invalid("application/pdf", "empty_pdf", "PDF contains zero pages.");
            }

            if (count > maxPages)
            {
                return DocumentInspectionResult.Invalid(
                    "application/pdf",
                    "too_many_pages",
                    $"PDF has {count} pages, exceeding the maximum allowed limit of {maxPages}.");
            }

            List<DocumentPageSizeMm> sizes = new(count);
            for (int i = 1; i <= count; i++)
            {
                var page = pdf.GetPage(i);
                sizes.Add(new DocumentPageSizeMm(
                    i,
                    Math.Round(page.Width * PointsToMm, 1),
                    Math.Round(page.Height * PointsToMm, 1)));
            }

            return new DocumentInspectionResult(
                IsValid: true,
                ContentType: "application/pdf",
                PageCount: count,
                ImageWidthPx: null,
                ImageHeightPx: null,
                PageSizesMm: sizes,
                ErrorCode: null,
                ErrorMessage: null);
        }
        catch (PdfDocumentEncryptedException)
        {
            return DocumentInspectionResult.Invalid(
                "application/pdf",
                "encrypted_pdf",
                "Password-protected PDFs cannot be quoted or printed automatically. Please remove the password and re-upload.");
        }
        catch (Exception ex) when (ex is PdfDocumentFormatException or InvalidOperationException or FormatException or IOException)
        {
            return DocumentInspectionResult.Invalid(
                "application/pdf",
                "corrupt_pdf",
                $"PDF could not be inspected: {ex.Message}");
        }
    }

    private static DocumentInspectionResult InspectPng(Stream stream, int maxDimension)
    {
        // PNG signature (8) + length (4) + "IHDR" (4) + width (4) + height (4) = 24 bytes
        Span<byte> header = stackalloc byte[24];
        if (ReadExact(stream, header) < 24)
        {
            return DocumentInspectionResult.Invalid("image/png", "corrupt_image", "PNG header is truncated.");
        }

        ReadOnlySpan<byte> pngMagic = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
        if (!header[..8].SequenceEqual(pngMagic) || !header.Slice(12, 4).SequenceEqual("IHDR"u8))
        {
            return DocumentInspectionResult.Invalid("image/png", "corrupt_image", "PNG IHDR header is invalid.");
        }

        uint width = BinaryPrimitives.ReadUInt32BigEndian(header.Slice(16, 4));
        uint height = BinaryPrimitives.ReadUInt32BigEndian(header.Slice(20, 4));
        return ValidateImageDimensions("image/png", width, height, maxDimension);
    }

    private static DocumentInspectionResult InspectJpeg(Stream stream, int maxDimension)
    {
        int b0 = stream.ReadByte();
        int b1 = stream.ReadByte();
        if (b0 != 0xFF || b1 != 0xD8)
        {
            return DocumentInspectionResult.Invalid("image/jpeg", "corrupt_image", "JPEG SOI marker is missing.");
        }

        Span<byte> buf = stackalloc byte[9];
        while (true)
        {
            int markerPrefix = stream.ReadByte();
            if (markerPrefix == -1)
            {
                break;
            }

            if (markerPrefix != 0xFF)
            {
                continue;
            }

            int marker = stream.ReadByte();
            while (marker == 0xFF)
            {
                marker = stream.ReadByte();
            }

            if (marker is -1 or 0xD9 or 0xDA) // EOI or SOS
            {
                break;
            }

            // Standalone markers without payload length.
            if (marker is >= 0xD0 and <= 0xD8 or 0x01)
            {
                continue;
            }

            if (ReadExact(stream, buf[..2]) < 2)
            {
                break;
            }

            int segmentLength = BinaryPrimitives.ReadUInt16BigEndian(buf[..2]);
            if (segmentLength < 2)
            {
                return DocumentInspectionResult.Invalid("image/jpeg", "corrupt_image", "JPEG segment length is invalid.");
            }

            // SOF0 / SOF1 / SOF2 (baseline, extended sequential, progressive).
            if (marker is 0xC0 or 0xC1 or 0xC2)
            {
                if (segmentLength < 7 || ReadExact(stream, buf[..5]) < 5)
                {
                    return DocumentInspectionResult.Invalid("image/jpeg", "corrupt_image", "JPEG SOF frame header is truncated.");
                }

                uint height = BinaryPrimitives.ReadUInt16BigEndian(buf.Slice(1, 2));
                uint width = BinaryPrimitives.ReadUInt16BigEndian(buf.Slice(3, 2));
                return ValidateImageDimensions("image/jpeg", width, height, maxDimension);
            }

            long skip = segmentLength - 2;
            if (stream.Position + skip > stream.Length)
            {
                break;
            }

            stream.Seek(skip, SeekOrigin.Current);
        }

        return DocumentInspectionResult.Invalid("image/jpeg", "corrupt_image", "JPEG dimensions could not be determined.");
    }

    private static DocumentInspectionResult ValidateImageDimensions(
        string contentType,
        uint width,
        uint height,
        int maxDimension)
    {
        if (width == 0 || height == 0)
        {
            return DocumentInspectionResult.Invalid(contentType, "corrupt_image", "Image has zero width or height.");
        }

        if (width > maxDimension || height > maxDimension)
        {
            return DocumentInspectionResult.Invalid(
                contentType,
                "image_dimensions_too_large",
                $"Image dimensions {width}x{height} exceed the maximum allowed limit of {maxDimension}px.");
        }

        return new DocumentInspectionResult(
            IsValid: true,
            ContentType: contentType,
            PageCount: 1,
            ImageWidthPx: (int)width,
            ImageHeightPx: (int)height,
            PageSizesMm: [],
            ErrorCode: null,
            ErrorMessage: null);
    }

    private static int ReadExact(Stream stream, Span<byte> destination)
    {
        int total = 0;
        while (total < destination.Length)
        {
            int read = stream.Read(destination[total..]);
            if (read == 0)
            {
                break;
            }

            total += read;
        }

        return total;
    }
}
