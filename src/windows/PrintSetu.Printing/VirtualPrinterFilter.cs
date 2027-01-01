namespace PrintSetu.Printing;

/// <summary>
/// Filters out virtual/software print queues (PDF writers, XPS, Fax, OneNote, etc.)
/// so dashboards, staff apps, and job routing only expose real physical printers.
/// </summary>
public static class VirtualPrinterFilter
{
    private static readonly HashSet<string> ExactVirtualNames = new(StringComparer.OrdinalIgnoreCase)
    {
        "fax",
        "microsoft print to pdf",
        "microsoft xps document writer",
        "onenote",
        "onenote (desktop)",
        "send to onenote",
        "root print queue",
    };

    private static readonly string[] VirtualNameSubstrings =
    [
        "microsoft print to pdf",
        "microsoft xps document writer",
        "microsoft shared fax",
        "send to onenote",
        "onenote for windows",
        "onenote (desktop)",
        "adobe pdf",
        "foxit reader pdf",
        "foxit pdf editor printer",
        "foxit phantompdf",
        "pdfcreator",
        "cutepdf",
        "dopdf",
        "bullzip pdf",
        "nitro pdf",
        "primopdf",
        "wps pdf",
        "pdf24",
        "save as pdf",
        "pc-fax",
        "pc fax",
        "fax printer",
        "shared fax",
        "anydesk printer",
        "teamviewer",
        "snagit",
        "journal note writer",
    ];

    private static readonly string[] VirtualPortPrefixes =
    [
        "portprompt:",
        "shrfax:",
        "nul:",
        "file:",
        "foxit_pdf:",
        "pdfcreator:",
        "dopdf:",
    ];

    public static bool IsVirtualPrinter(PrinterInfo printer)
    {
        ArgumentNullException.ThrowIfNull(printer);
        string name = string.IsNullOrWhiteSpace(printer.DisplayName) ? printer.SystemName : printer.DisplayName;
        return IsVirtualPrinter(name, printer.DriverName, printer.PortName)
            || IsVirtualPrinter(printer.SystemName, printer.DriverName, printer.PortName);
    }

    public static bool IsVirtualPrinter(string? name, string? driverName = null, string? portName = null)
    {
        string normalizedName = (name ?? string.Empty).Trim();
        string normalizedDriver = (driverName ?? string.Empty).Trim();
        string normalizedPort = (portName ?? string.Empty).Trim();

        if (normalizedName.Length > 0)
        {
            if (ExactVirtualNames.Contains(normalizedName))
            {
                return true;
            }

            foreach (string pattern in VirtualNameSubstrings)
            {
                if (normalizedName.Contains(pattern, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }

            if (normalizedName.EndsWith(" fax", StringComparison.OrdinalIgnoreCase)
                || normalizedName.StartsWith("fax ", StringComparison.OrdinalIgnoreCase)
                || normalizedName.StartsWith("send to onenote", StringComparison.OrdinalIgnoreCase)
                || normalizedName.StartsWith("onenote", StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }

        if (normalizedDriver.Length > 0)
        {
            if (ExactVirtualNames.Contains(normalizedDriver))
            {
                return true;
            }

            foreach (string pattern in VirtualNameSubstrings)
            {
                if (normalizedDriver.Contains(pattern, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }

            if (normalizedDriver.Contains("shared fax", StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }

        if (normalizedPort.Length > 0)
        {
            foreach (string prefix in VirtualPortPrefixes)
            {
                if (normalizedPort.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }
        }

        return false;
    }

    public static IReadOnlyList<PrinterInfo> FilterPhysicalPrinters(IEnumerable<PrinterInfo> printers)
    {
        ArgumentNullException.ThrowIfNull(printers);
        return printers.Where(p => !IsVirtualPrinter(p)).ToList();
    }
}
