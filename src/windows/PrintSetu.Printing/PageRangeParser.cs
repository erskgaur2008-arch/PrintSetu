using System.Globalization;

namespace PrintSetu.Printing;

public sealed record PageRangeParseResult(
    bool IsValid,
    IReadOnlyList<int> Pages,
    string? ErrorMessage)
{
    public int SelectedPageCount => Pages.Count;

    public static PageRangeParseResult Failed(string error) => new(false, [], error);
}

/// <summary>
/// Parses print page ranges such as "all", "1", "1-3", or "1, 3, 5-8" deterministically.
/// Always validates strictly against the server-inspected document page count.
/// </summary>
public static class PageRangeParser
{
    public static PageRangeParseResult Parse(string? pageRange, int totalPages)
    {
        if (totalPages <= 0)
        {
            return PageRangeParseResult.Failed("Document has no printable pages.");
        }

        if (string.IsNullOrWhiteSpace(pageRange) ||
            string.Equals(pageRange.Trim(), "all", StringComparison.OrdinalIgnoreCase))
        {
            int[] all = [.. Enumerable.Range(1, totalPages)];
            return new PageRangeParseResult(true, all, null);
        }

        SortedSet<int> selected = [];
        string[] segments = pageRange.Split(',', StringSplitOptions.TrimEntries);
        foreach (string segment in segments)
        {
            if (string.IsNullOrEmpty(segment))
            {
                return PageRangeParseResult.Failed("Page range contains an empty segment.");
            }

            if (segment.Contains('-', StringComparison.Ordinal))
            {
                string[] bounds = segment.Split('-', StringSplitOptions.TrimEntries);
                if (bounds.Length != 2 ||
                    !int.TryParse(bounds[0], NumberStyles.None, CultureInfo.InvariantCulture, out int start) ||
                    !int.TryParse(bounds[1], NumberStyles.None, CultureInfo.InvariantCulture, out int end))
                {
                    return PageRangeParseResult.Failed($"Invalid page range segment '{segment}'.");
                }

                if (start < 1 || end < 1 || start > totalPages || end > totalPages)
                {
                    return PageRangeParseResult.Failed(
                        $"Page range '{segment}' is outside document bounds (1–{totalPages}).");
                }

                if (start > end)
                {
                    return PageRangeParseResult.Failed($"Reversed page range '{segment}' is not allowed.");
                }

                for (int p = start; p <= end; p++)
                {
                    selected.Add(p);
                }
            }
            else
            {
                if (!int.TryParse(segment, NumberStyles.None, CultureInfo.InvariantCulture, out int single))
                {
                    return PageRangeParseResult.Failed($"Invalid page number '{segment}'.");
                }

                if (single < 1 || single > totalPages)
                {
                    return PageRangeParseResult.Failed($"Page {single} is outside document bounds (1–{totalPages}).");
                }

                selected.Add(single);
            }
        }

        return selected.Count == 0
            ? PageRangeParseResult.Failed("No pages selected.")
            : new PageRangeParseResult(true, [.. selected], null);
    }
}
