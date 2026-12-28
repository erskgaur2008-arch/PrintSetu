using System.Text.Json;
using PrintSetu.Contracts;

namespace PrintSetu.LocalService.Remote;

/// <summary>
/// Reads and deletes files that <see cref="HttpRemoteRelayClient"/> saved into remote-inbox/.
/// Each job is a "{id}.json" metadata file plus a "{id}_{name}" document.
/// </summary>
public sealed class RemoteInboxStore(string inboxDirectory)
{
    private const int MaxFileBytes = 2 * 1024 * 1024;

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNameCaseInsensitive = true,
    };

    private readonly string _inbox = inboxDirectory;

    private sealed record Metadata(
        string? SavedFile,
        string? OriginalFileName,
        int Copies,
        string? ColorMode,
        string? Duplex,
        string? Notes,
        string? ReceivedAtUtc);

    public IReadOnlyList<RemoteInboxItem> List()
    {
        if (!Directory.Exists(_inbox))
        {
            return [];
        }

        List<RemoteInboxItem> items = [];
        foreach (string metaPath in Directory.EnumerateFiles(_inbox, "*.json"))
        {
            string id = Path.GetFileNameWithoutExtension(metaPath);
            if (TryLoad(id, out Metadata? meta, out FileInfo? file))
            {
                items.Add(new RemoteInboxItem(
                    id,
                    meta!.OriginalFileName ?? file!.Name,
                    file!.Length,
                    Math.Clamp(meta.Copies, 1, 50),
                    meta.ColorMode ?? "bw",
                    meta.Duplex ?? "simplex",
                    meta.Notes,
                    meta.ReceivedAtUtc ?? string.Empty));
            }
        }

        return items.OrderByDescending(i => i.ReceivedAtUtc, StringComparer.Ordinal).ToList();
    }

    /// <summary>Returns the document, or null if it is missing or its contents do not match its type.</summary>
    public RemoteInboxFileContent? Read(string id)
    {
        if (!TryLoad(id, out Metadata? meta, out FileInfo? file) || file!.Length > MaxFileBytes)
        {
            return null;
        }

        byte[] bytes = File.ReadAllBytes(file.FullName);
        return HasExpectedSignature(file.Extension, bytes)
            ? new RemoteInboxFileContent(id, meta!.OriginalFileName ?? file.Name, Convert.ToBase64String(bytes))
            : null;
    }

    public bool Delete(string id)
    {
        if (!TryLoad(id, out _, out FileInfo? file))
        {
            return false;
        }

        file!.Delete();
        File.Delete(Path.Combine(_inbox, $"{id}.json"));
        return true;
    }

    private bool TryLoad(string id, out Metadata? meta, out FileInfo? file)
    {
        meta = null;
        file = null;

        // Ids are restricted to the characters the relay client writes, which rules out path traversal.
        if (string.IsNullOrEmpty(id) || !id.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_'))
        {
            return false;
        }

        try
        {
            string metaPath = Path.Combine(_inbox, $"{id}.json");
            if (!File.Exists(metaPath))
            {
                return false;
            }

            meta = JsonSerializer.Deserialize<Metadata>(File.ReadAllText(metaPath), JsonOptions);
            string saved = meta?.SavedFile ?? string.Empty;
            if (saved != Path.GetFileName(saved) || !saved.StartsWith($"{id}_", StringComparison.Ordinal))
            {
                return false;
            }

            file = new FileInfo(Path.Combine(_inbox, saved));
            return file.Exists;
        }
        catch (Exception ex) when (ex is IOException or JsonException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    private static bool HasExpectedSignature(string extension, ReadOnlySpan<byte> bytes) =>
        extension.ToLowerInvariant() switch
        {
            ".pdf" => bytes.StartsWith("%PDF-"u8),
            ".jpg" or ".jpeg" => bytes.StartsWith((ReadOnlySpan<byte>)[0xFF, 0xD8, 0xFF]),
            ".png" => bytes.StartsWith((ReadOnlySpan<byte>)[0x89, 0x50, 0x4E, 0x47]),
            ".webp" => bytes.Length >= 12 && bytes.StartsWith("RIFF"u8) && bytes[8..12].SequenceEqual("WEBP"u8),
            _ => false,
        };
}
