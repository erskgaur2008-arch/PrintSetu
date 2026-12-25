using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;

namespace PrintSetu.Data.Storage;

public sealed record StoredDocumentResult(
    string StorageKey,
    string SanitizedFileName,
    string ContentType,
    long SizeBytes,
    string Sha256Hex);

public sealed class DocumentValidationException(string code, string message) : Exception(message)
{
    public string Code { get; } = code;
}

/// <summary>
/// Manages uploaded customer documents outside public web roots using opaque UUID keys.
/// Validates extension allowlists AND file magic bytes, enforces streaming byte caps,
/// computes SHA-256 checksums, and guards strictly against path traversal.
/// </summary>
public sealed class DocumentVault
{
    private const int MaxOriginalFileNameLength = 120;
    private const int HeaderInspectBytes = 8;

    private static readonly Dictionary<string, string> AllowedExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        [".pdf"] = "application/pdf",
        [".jpg"] = "image/jpeg",
        [".jpeg"] = "image/jpeg",
        [".png"] = "image/png",
    };

    private static readonly byte[] PdfMagic = "%PDF-"u8.ToArray();
    private static readonly byte[] JpegMagic = [0xFF, 0xD8, 0xFF];
    private static readonly byte[] PngMagic = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

    private readonly string _vaultRoot;
    private readonly string _vaultRootWithSeparator;

    public DocumentVault(string vaultRoot)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(vaultRoot);
        _vaultRoot = Path.GetFullPath(vaultRoot);
        _vaultRootWithSeparator = _vaultRoot.EndsWith(Path.DirectorySeparatorChar)
            ? _vaultRoot
            : _vaultRoot + Path.DirectorySeparatorChar;
    }

    public string VaultRoot => _vaultRoot;

    public void EnsureInitialized()
    {
        Directory.CreateDirectory(_vaultRoot);
        ApplyDirectoryPermissions(_vaultRoot);
    }

    public async Task<StoredDocumentResult> StoreAsync(
        Stream sourceStream,
        string originalFileName,
        long maxBytes,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(sourceStream);
        if (maxBytes <= 0)
        {
            throw new ArgumentOutOfRangeException(nameof(maxBytes), "maxBytes must be positive.");
        }

        EnsureInitialized();

        string sanitizedName = SanitizeDisplayFileName(originalFileName);
        string ext = Path.GetExtension(sanitizedName);
        if (!AllowedExtensions.TryGetValue(ext, out string? expectedMime))
        {
            throw new DocumentValidationException(
                "unsupported_file_type",
                $"File type '{(string.IsNullOrEmpty(ext) ? "(none)" : ext)}' is not allowed. Supported: PDF, JPG, JPEG, PNG.");
        }

        string id = Guid.NewGuid().ToString("N");
        string shard1 = id[..2];
        string shard2 = id[2..4];
        string storageKey = $"{shard1}/{shard2}/{id}.bin";
        string finalPath = ResolveSafePath(storageKey);
        string targetDir = Path.GetDirectoryName(finalPath)!;
        Directory.CreateDirectory(targetDir);

        string tempPath = Path.Combine(targetDir, $".{id}.tmp");
        byte[] header = new byte[HeaderInspectBytes];
        int headerRead = 0;
        long totalBytes = 0;

        try
        {
            using IncrementalHash sha256 = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            byte[] buffer = new byte[81920];

            await using (FileStream fs = new(
                tempPath,
                FileMode.CreateNew,
                FileAccess.Write,
                FileShare.None,
                bufferSize: 81920,
                useAsync: true))
            {
                int read;
                while ((read = await sourceStream.ReadAsync(buffer, cancellationToken).ConfigureAwait(false)) > 0)
                {
                    totalBytes += read;
                    if (totalBytes > maxBytes)
                    {
                        throw new DocumentValidationException(
                            "file_too_large",
                            $"Uploaded document exceeds maximum allowed size of {maxBytes} bytes.");
                    }

                    if (headerRead < HeaderInspectBytes)
                    {
                        int toCopy = Math.Min(HeaderInspectBytes - headerRead, read);
                        Array.Copy(buffer, 0, header, headerRead, toCopy);
                        headerRead += toCopy;
                    }

                    sha256.AppendData(buffer, 0, read);
                    await fs.WriteAsync(buffer.AsMemory(0, read), cancellationToken).ConfigureAwait(false);
                }

                if (totalBytes == 0)
                {
                    throw new DocumentValidationException("empty_file", "Uploaded document is empty.");
                }

                string detectedMime = DetectContentType(header.AsSpan(0, headerRead));
                if (!string.Equals(detectedMime, expectedMime, StringComparison.OrdinalIgnoreCase))
                {
                    throw new DocumentValidationException(
                        "mime_mismatch",
                        "File contents do not match the declared file extension.");
                }

                await fs.FlushAsync(cancellationToken).ConfigureAwait(false);
                fs.Flush(flushToDisk: true);
            }

            ApplyFilePermissions(tempPath);
            File.Move(tempPath, finalPath, overwrite: false);

            string sha256Hex = Convert.ToHexStringLower(sha256.GetHashAndReset());
            return new StoredDocumentResult(storageKey, sanitizedName, expectedMime, totalBytes, sha256Hex);
        }
        catch
        {
            TryDeleteFile(tempPath);
            throw;
        }
    }

    public Stream OpenRead(string storageKey)
    {
        string path = ResolveSafePath(storageKey);
        return new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, bufferSize: 81920, useAsync: true);
    }

    public bool Exists(string storageKey)
    {
        string path = ResolveSafePath(storageKey);
        return File.Exists(path);
    }

    public bool DeleteIfExists(string storageKey)
    {
        string path = ResolveSafePath(storageKey);
        if (!File.Exists(path))
        {
            return false;
        }

        File.Delete(path);
        return true;
    }

    public string ResolveSafePath(string storageKey)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(storageKey);

        if (Path.IsPathRooted(storageKey) ||
            storageKey.Contains('\\', StringComparison.Ordinal) ||
            storageKey.Contains("..", StringComparison.Ordinal) ||
            storageKey.Contains('\0', StringComparison.Ordinal))
        {
            throw new UnauthorizedAccessException("Unsafe document storage key rejected.");
        }

        string normalized = storageKey.Replace('/', Path.DirectorySeparatorChar);
        string fullPath = Path.GetFullPath(Path.Combine(_vaultRoot, normalized));

        if (!fullPath.StartsWith(_vaultRootWithSeparator, StringComparison.Ordinal))
        {
            throw new UnauthorizedAccessException("Document path escapes managed vault root.");
        }

        return fullPath;
    }

    public static string SanitizeDisplayFileName(string rawFileName)
    {
        if (string.IsNullOrWhiteSpace(rawFileName))
        {
            return "document";
        }

        // Strip directory segments from both Windows and POSIX paths.
        int lastSep = Math.Max(rawFileName.LastIndexOf('/'), rawFileName.LastIndexOf('\\'));
        string baseName = lastSep >= 0 ? rawFileName[(lastSep + 1)..] : rawFileName;

        char[] invalid = Path.GetInvalidFileNameChars();
        string cleaned = new(baseName
            .Where(c => !char.IsControl(c) && !invalid.Contains(c))
            .ToArray());
        cleaned = cleaned.Trim();

        if (string.IsNullOrEmpty(cleaned))
        {
            return "document";
        }

        if (cleaned.Length > MaxOriginalFileNameLength)
        {
            string ext = Path.GetExtension(cleaned);
            int maxStem = Math.Max(1, MaxOriginalFileNameLength - ext.Length);
            cleaned = cleaned[..maxStem] + ext;
        }

        return cleaned;
    }

    private static string DetectContentType(ReadOnlySpan<byte> header)
    {
        if (header.Length >= PdfMagic.Length && header[..PdfMagic.Length].SequenceEqual(PdfMagic))
        {
            return "application/pdf";
        }

        if (header.Length >= JpegMagic.Length && header[..JpegMagic.Length].SequenceEqual(JpegMagic))
        {
            return "image/jpeg";
        }

        if (header.Length >= PngMagic.Length && header[..PngMagic.Length].SequenceEqual(PngMagic))
        {
            return "image/png";
        }

        throw new DocumentValidationException(
            "invalid_file_signature",
            "Uploaded file signature does not match a valid PDF, JPEG, or PNG document.");
    }

    private static void ApplyDirectoryPermissions(string path)
    {
        if (OperatingSystem.IsWindows())
        {
            DirectoryInfo info = new(path);
            DirectorySecurity security = info.GetAccessControl();
            security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
            AddWindowsAclRules(security, isDirectory: true);
            info.SetAccessControl(security);
        }
        else
        {
            File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
    }

    private static void ApplyFilePermissions(string path)
    {
        if (OperatingSystem.IsWindows())
        {
            FileInfo info = new(path);
            FileSecurity security = info.GetAccessControl();
            security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
            AddWindowsAclRules(security, isDirectory: false);
            info.SetAccessControl(security);
        }
        else
        {
            File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        }
    }

    private static void AddWindowsAclRules(FileSystemSecurity security, bool isDirectory)
    {
        if (!OperatingSystem.IsWindows())
        {
            return;
        }

        InheritanceFlags inheritance = isDirectory
            ? InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit
            : InheritanceFlags.None;

        SecurityIdentifier? currentUser = WindowsIdentity.GetCurrent().User;
        if (currentUser is not null)
        {
            security.AddAccessRule(new FileSystemAccessRule(
                currentUser,
                FileSystemRights.FullControl,
                inheritance,
                PropagationFlags.None,
                AccessControlType.Allow));
        }

        SecurityIdentifier admins = new(WellKnownSidType.BuiltinAdministratorsSid, null);
        security.AddAccessRule(new FileSystemAccessRule(
            admins,
            FileSystemRights.FullControl,
            inheritance,
            PropagationFlags.None,
            AccessControlType.Allow));
    }

    private static void TryDeleteFile(string path)
    {
        try
        {
            if (File.Exists(path))
            {
                File.Delete(path);
            }
        }
        catch
        {
            // Best-effort cleanup of temp upload file.
        }
    }
}
