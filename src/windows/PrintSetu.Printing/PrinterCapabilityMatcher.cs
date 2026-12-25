namespace PrintSetu.Printing;

public sealed record CapabilityCheckResult(bool IsCompatible, IReadOnlyList<string> Reasons)
{
    public static CapabilityCheckResult Compatible { get; } = new(true, []);

    public static CapabilityCheckResult Incompatible(params string[] reasons) => new(false, reasons);
}

public sealed record PrinterSelectionResult(
    PrinterInfo? SelectedPrinter,
    IReadOnlyList<string> Reasons);

/// <summary>
/// Validates print settings strictly against real printer capabilities and performs
/// safe, deterministic load balancing without ever routing to an incompatible printer.
/// </summary>
public static class PrinterCapabilityMatcher
{
    public const int MaxCopiesPerJob = 500;

    public static CapabilityCheckResult Evaluate(PrinterInfo printer, PrintJobRequest request)
    {
        ArgumentNullException.ThrowIfNull(printer);
        ArgumentNullException.ThrowIfNull(request);

        List<string> reasons = [];

        if (printer.Availability != PrinterAvailability.Online)
        {
            reasons.Add($"Printer '{printer.DisplayName}' is not online (status: {printer.Availability}).");
        }

        if (request.Copies is < 1 or > MaxCopiesPerJob)
        {
            reasons.Add($"Copy count {request.Copies} must be between 1 and {MaxCopiesPerJob}.");
        }

        if (string.Equals(request.ColorMode, "colour", StringComparison.OrdinalIgnoreCase) && !printer.IsColourCapable)
        {
            reasons.Add($"Printer '{printer.DisplayName}' does not support colour printing.");
        }

        bool requestsDuplex = request.DuplexMode.StartsWith("duplex", StringComparison.OrdinalIgnoreCase);
        if (requestsDuplex && !printer.SupportsDuplex)
        {
            reasons.Add($"Printer '{printer.DisplayName}' does not support duplex printing.");
        }

        if (!string.IsNullOrWhiteSpace(request.PaperSize))
        {
            string requestedCanonical = VendorPrinterProfileResolver.NormalizePaperSize(request.PaperSize);
            bool matchesPaper = printer.SupportedPaperSizes.Any(p =>
                string.Equals(VendorPrinterProfileResolver.NormalizePaperSize(p), requestedCanonical, StringComparison.OrdinalIgnoreCase));
            if (!matchesPaper)
            {
                reasons.Add($"Printer '{printer.DisplayName}' does not support paper size '{request.PaperSize}'.");
            }
        }

        return reasons.Count == 0
            ? CapabilityCheckResult.Compatible
            : new CapabilityCheckResult(false, reasons);
    }

    public static PrinterSelectionResult SelectBestPrinter(
        IEnumerable<PrinterInfo> printers,
        PrintJobRequest request,
        string? explicitPrinterName = null)
    {
        ArgumentNullException.ThrowIfNull(printers);
        ArgumentNullException.ThrowIfNull(request);

        List<PrinterInfo> all = [.. printers];
        if (all.Count == 0)
        {
            return new PrinterSelectionResult(null, ["No printers are currently configured or discovered."]);
        }

        if (!string.IsNullOrWhiteSpace(explicitPrinterName))
        {
            PrinterInfo? chosen = all.FirstOrDefault(p =>
                string.Equals(p.SystemName, explicitPrinterName, StringComparison.OrdinalIgnoreCase));
            if (chosen is null)
            {
                return new PrinterSelectionResult(null, [$"Selected printer '{explicitPrinterName}' was not found."]);
            }

            CapabilityCheckResult check = Evaluate(chosen, request);
            return check.IsCompatible
                ? new PrinterSelectionResult(chosen, [])
                : new PrinterSelectionResult(null, check.Reasons);
        }

        List<PrinterInfo> compatible = [];
        List<string> rejections = [];

        foreach (PrinterInfo printer in all)
        {
            CapabilityCheckResult check = Evaluate(printer, request);
            if (check.IsCompatible)
            {
                compatible.Add(printer);
            }
            else
            {
                rejections.AddRange(check.Reasons);
            }
        }

        if (compatible.Count == 0)
        {
            return new PrinterSelectionResult(null, rejections);
        }

        // Safe load balancing: shortest queue first, deterministic tie-breaker by system name.
        PrinterInfo best = compatible
            .OrderBy(p => p.QueueLength)
            .ThenBy(p => p.IsDefault ? 0 : 1)
            .ThenBy(p => p.SystemName, StringComparer.OrdinalIgnoreCase)
            .First();

        return new PrinterSelectionResult(best, []);
    }
}
