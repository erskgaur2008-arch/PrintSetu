using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json;

namespace PrintSetu.Core;

public sealed record AppUpdateInfo(
    string CurrentVersion,
    string LatestVersion,
    string TagName,
    string ReleaseName,
    string ReleaseNotes,
    string ReleasePageUrl,
    string AssetName,
    string DownloadUrl,
    long AssetSizeBytes,
    string? ExpectedSha256,
    bool IsPreRelease,
    bool IsUpdateAvailable,
    string StatusMessage);

/// <summary>
/// Checks GitHub Releases for newer PrintSetu installers, strictly validates HTTPS GitHub hosts,
/// and verifies downloaded binaries against SHA256SUMS.txt before handing them to Windows Installer.
/// </summary>
public sealed class AppUpdateService
{
    public const string DefaultReleasesApiUrl =
        "https://api.github.com/repos/erskgaur2008-arch/PrintSetu/releases?per_page=10";

    public const string DefaultWindowsMsiAssetName = "PrintSetu-Setup-unsigned.msi";

    private static readonly HashSet<string> AllowedHosts = new(StringComparer.OrdinalIgnoreCase)
    {
        "github.com",
        "api.github.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
    };

    private readonly HttpClient _httpClient;

    public AppUpdateService(HttpClient? httpClient = null)
    {
        _httpClient = httpClient ?? CreateDefaultHttpClient();
    }

    private static HttpClient CreateDefaultHttpClient()
    {
        HttpClient client = new()
        {
            Timeout = TimeSpan.FromSeconds(15),
        };
        client.DefaultRequestHeaders.UserAgent.Add(new ProductInfoHeaderValue("PrintSetu-Updater", "1.0"));
        client.DefaultRequestHeaders.Accept.Add(new MediaTypeWithQualityHeaderValue("application/vnd.github+json"));
        return client;
    }

    public static string GetSafeUpdateDirectory()
    {
        string baseDir = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if (string.IsNullOrWhiteSpace(baseDir))
        {
            baseDir = Path.GetTempPath();
        }
        return Path.Combine(baseDir, "PrintSetu", "updates");
    }

    public static bool ValidateHttpsDownloadUrl(string? rawUrl)
    {
        if (string.IsNullOrWhiteSpace(rawUrl))
        {
            return false;
        }
        if (!Uri.TryCreate(rawUrl.Trim(), UriKind.Absolute, out Uri? uri))
        {
            return false;
        }
        if (!string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }
        return AllowedHosts.Contains(uri.Host);
    }

    public static int CompareVersions(string? leftRaw, string? rightRaw)
    {
        ParsedSemVer left = ParseVersion(leftRaw);
        ParsedSemVer right = ParseVersion(rightRaw);

        int count = Math.Max(left.Numbers.Length, right.Numbers.Length);
        for (int i = 0; i < count; i++)
        {
            int lVal = i < left.Numbers.Length ? left.Numbers[i] : 0;
            int rVal = i < right.Numbers.Length ? right.Numbers[i] : 0;
            if (lVal != rVal)
            {
                return lVal.CompareTo(rVal);
            }
        }

        // Stable release beats pre-release of the same numeric version (e.g. 0.1.0 > 0.1.0-preview).
        if (left.IsPreRelease != right.IsPreRelease)
        {
            return left.IsPreRelease ? -1 : 1;
        }

        return string.Compare(left.PreRelease, right.PreRelease, StringComparison.OrdinalIgnoreCase);
    }

    private static ParsedSemVer ParseVersion(string? raw)
    {
        string trimmed = (raw ?? "0.0.0").Trim();
        if (trimmed.StartsWith('v') || trimmed.StartsWith('V'))
        {
            trimmed = trimmed[1..];
        }

        int plusIdx = trimmed.IndexOf('+');
        if (plusIdx >= 0)
        {
            trimmed = trimmed[..plusIdx];
        }

        string preRelease = string.Empty;
        int dashIdx = trimmed.IndexOf('-');
        if (dashIdx >= 0)
        {
            preRelease = trimmed[(dashIdx + 1)..];
            trimmed = trimmed[..dashIdx];
        }

        string[] segments = trimmed.Split('.', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        int[] numbers = segments
            .Select(s => int.TryParse(s, out int v) ? Math.Max(0, v) : 0)
            .ToArray();
        if (numbers.Length == 0)
        {
            numbers = [0, 0, 0];
        }

        return new ParsedSemVer(numbers, preRelease.Length > 0, preRelease);
    }

    private sealed record ParsedSemVer(int[] Numbers, bool IsPreRelease, string PreRelease);

    public static Dictionary<string, string> ParseSha256Sums(string? content)
    {
        Dictionary<string, string> map = new(StringComparer.OrdinalIgnoreCase);
        if (string.IsNullOrWhiteSpace(content))
        {
            return map;
        }

        foreach (string rawLine in content.Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries))
        {
            string line = rawLine.Trim();
            if (line.Length < 66 || line.StartsWith('#'))
            {
                continue;
            }

            int split = line.IndexOfAny([' ', '\t']);
            if (split != 64)
            {
                continue;
            }

            string hash = line[..64];
            if (!hash.All(Uri.IsHexDigit))
            {
                continue;
            }

            string fileName = line[(split + 1)..].Trim().TrimStart('*');
            fileName = Path.GetFileName(fileName);
            if (!string.IsNullOrWhiteSpace(fileName))
            {
                map[fileName] = hash.ToLowerInvariant();
            }
        }

        return map;
    }

    public static AppUpdateInfo? ParseLatestRelease(
        string releasesJson,
        string currentVersion,
        string assetName = DefaultWindowsMsiAssetName,
        string? sha256SumsText = null)
    {
        using JsonDocument doc = JsonDocument.Parse(releasesJson);
        if (doc.RootElement.ValueKind != JsonValueKind.Array)
        {
            return null;
        }

        Dictionary<string, string> checksums = ParseSha256Sums(sha256SumsText);
        AppUpdateInfo? best = null;

        foreach (JsonElement release in doc.RootElement.EnumerateArray())
        {
            bool draft = release.TryGetProperty("draft", out JsonElement dEl) && dEl.GetBoolean();
            if (draft)
            {
                continue;
            }

            string tag = release.TryGetProperty("tag_name", out JsonElement tEl) ? tEl.GetString() ?? string.Empty : string.Empty;
            if (string.IsNullOrWhiteSpace(tag))
            {
                continue;
            }

            string releaseName = release.TryGetProperty("name", out JsonElement nEl) ? nEl.GetString() ?? tag : tag;
            string body = release.TryGetProperty("body", out JsonElement bEl) ? bEl.GetString() ?? string.Empty : string.Empty;
            string htmlUrl = release.TryGetProperty("html_url", out JsonElement hEl) ? hEl.GetString() ?? string.Empty : string.Empty;
            bool isPreRelease = release.TryGetProperty("prerelease", out JsonElement pEl) && pEl.GetBoolean();

            string? assetUrl = null;
            long assetSize = 0;

            if (release.TryGetProperty("assets", out JsonElement assetsEl) && assetsEl.ValueKind == JsonValueKind.Array)
            {
                foreach (JsonElement asset in assetsEl.EnumerateArray())
                {
                    string name = asset.TryGetProperty("name", out JsonElement aName) ? aName.GetString() ?? string.Empty : string.Empty;
                    if (!string.Equals(name, assetName, StringComparison.OrdinalIgnoreCase))
                    {
                        continue;
                    }
                    string candidateUrl = asset.TryGetProperty("browser_download_url", out JsonElement uEl)
                        ? uEl.GetString() ?? string.Empty
                        : string.Empty;
                    if (!ValidateHttpsDownloadUrl(candidateUrl))
                    {
                        continue;
                    }
                    assetUrl = candidateUrl;
                    assetSize = asset.TryGetProperty("size", out JsonElement sEl) ? sEl.GetInt64() : 0;
                    break;
                }
            }

            if (assetUrl is null)
            {
                continue;
            }

            string normalizedLatest = tag.TrimStart('v', 'V');
            bool available = CompareVersions(normalizedLatest, currentVersion) > 0;
            checksums.TryGetValue(assetName, out string? sha256);

            AppUpdateInfo candidate = new(
                CurrentVersion: currentVersion,
                LatestVersion: normalizedLatest,
                TagName: tag,
                ReleaseName: releaseName,
                ReleaseNotes: body.Trim(),
                ReleasePageUrl: ValidateHttpsDownloadUrl(htmlUrl) ? htmlUrl : "https://github.com/erskgaur2008-arch/PrintSetu/releases",
                AssetName: assetName,
                DownloadUrl: assetUrl,
                AssetSizeBytes: assetSize,
                ExpectedSha256: sha256,
                IsPreRelease: isPreRelease,
                IsUpdateAvailable: available,
                StatusMessage: available
                    ? $"Update {tag} is available (installed: v{currentVersion})."
                    : $"You are on the latest version (v{currentVersion}).");

            if (best is null || CompareVersions(candidate.TagName, best.TagName) > 0)
            {
                best = candidate;
            }
        }

        return best;
    }

    public async Task<AppUpdateInfo> CheckForUpdateAsync(
        string currentVersion,
        string assetName = DefaultWindowsMsiAssetName,
        string releasesApiUrl = DefaultReleasesApiUrl,
        CancellationToken cancellationToken = default)
    {
        if (!ValidateHttpsDownloadUrl(releasesApiUrl))
        {
            throw new InvalidOperationException("Update feed URL must be a trusted HTTPS GitHub endpoint.");
        }

        string releasesJson = await _httpClient.GetStringAsync(releasesApiUrl, cancellationToken).ConfigureAwait(false);
        string? sha256SumsUrl = FindSha256SumsUrl(releasesJson, currentVersion, assetName);
        string? sha256SumsText = null;

        if (!string.IsNullOrWhiteSpace(sha256SumsUrl) && ValidateHttpsDownloadUrl(sha256SumsUrl))
        {
            try
            {
                sha256SumsText = await _httpClient.GetStringAsync(sha256SumsUrl, cancellationToken).ConfigureAwait(false);
            }
            catch
            {
                sha256SumsText = null;
            }
        }

        return ParseLatestRelease(releasesJson, currentVersion, assetName, sha256SumsText)
            ?? new AppUpdateInfo(
                CurrentVersion: currentVersion,
                LatestVersion: currentVersion,
                TagName: $"v{currentVersion}",
                ReleaseName: "No published installer found",
                ReleaseNotes: string.Empty,
                ReleasePageUrl: "https://github.com/erskgaur2008-arch/PrintSetu/releases",
                AssetName: assetName,
                DownloadUrl: string.Empty,
                AssetSizeBytes: 0,
                ExpectedSha256: null,
                IsPreRelease: false,
                IsUpdateAvailable: false,
                StatusMessage: "No newer installer found on GitHub Releases.");
    }

    private static string? FindSha256SumsUrl(string releasesJson, string currentVersion, string assetName)
    {
        AppUpdateInfo? best = ParseLatestRelease(releasesJson, currentVersion, assetName);
        if (best is null)
        {
            return null;
        }

        using JsonDocument doc = JsonDocument.Parse(releasesJson);
        foreach (JsonElement release in doc.RootElement.EnumerateArray())
        {
            string tag = release.TryGetProperty("tag_name", out JsonElement tEl) ? tEl.GetString() ?? string.Empty : string.Empty;
            if (!string.Equals(tag, best.TagName, StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }
            if (!release.TryGetProperty("assets", out JsonElement assetsEl) || assetsEl.ValueKind != JsonValueKind.Array)
            {
                continue;
            }
            foreach (JsonElement asset in assetsEl.EnumerateArray())
            {
                string name = asset.TryGetProperty("name", out JsonElement nEl) ? nEl.GetString() ?? string.Empty : string.Empty;
                if (string.Equals(name, "SHA256SUMS.txt", StringComparison.OrdinalIgnoreCase))
                {
                    return asset.TryGetProperty("browser_download_url", out JsonElement uEl) ? uEl.GetString() : null;
                }
            }
        }
        return null;
    }

    public async Task<string> DownloadAndVerifyAsync(
        AppUpdateInfo update,
        string destinationDirectory,
        IProgress<double>? progress = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(update);
        if (!ValidateHttpsDownloadUrl(update.DownloadUrl))
        {
            throw new InvalidOperationException("Refusing to download update from an untrusted or non-HTTPS URL.");
        }
        if (string.IsNullOrWhiteSpace(update.ExpectedSha256))
        {
            throw new InvalidOperationException("SHA256SUMS.txt checksum is missing for this release; refusing unverified installer download.");
        }

        Directory.CreateDirectory(destinationDirectory);
        string safeFileName = Path.GetFileName(update.AssetName);
        string finalPath = Path.Combine(destinationDirectory, safeFileName);
        string tempPath = finalPath + ".part";

        try
        {
            using HttpRequestMessage req = new(HttpMethod.Get, update.DownloadUrl);
            using HttpResponseMessage resp = await _httpClient.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, cancellationToken).ConfigureAwait(false);
            resp.EnsureSuccessStatusCode();

            long totalBytes = resp.Content.Headers.ContentLength ?? update.AssetSizeBytes;
            await using (Stream remote = await resp.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false))
            await using (FileStream local = new(tempPath, FileMode.Create, FileAccess.Write, FileShare.None, 81920, useAsync: true))
            {
                byte[] buffer = new byte[81920];
                long readTotal = 0;
                int bytesRead;
                while ((bytesRead = await remote.ReadAsync(buffer, cancellationToken).ConfigureAwait(false)) > 0)
                {
                    await local.WriteAsync(buffer.AsMemory(0, bytesRead), cancellationToken).ConfigureAwait(false);
                    readTotal += bytesRead;
                    if (totalBytes > 0 && progress is not null)
                    {
                        progress.Report(Math.Clamp((double)readTotal / totalBytes, 0.0, 1.0));
                    }
                }
            }

            byte[] actualHash;
            await using (FileStream verifyStream = File.OpenRead(tempPath))
            {
                actualHash = await SHA256.HashDataAsync(verifyStream, cancellationToken).ConfigureAwait(false);
            }

            byte[] expectedHash = Convert.FromHexString(update.ExpectedSha256.Trim());
            if (!CryptographicOperations.FixedTimeEquals(actualHash, expectedHash))
            {
                throw new InvalidOperationException("SHA-256 checksum mismatch — downloaded installer was deleted for safety.");
            }

            File.Move(tempPath, finalPath, overwrite: true);
            return finalPath;
        }
        catch
        {
            try
            {
                if (File.Exists(tempPath))
                {
                    File.Delete(tempPath);
                }
            }
            catch
            {
                // Best effort cleanup.
            }
            throw;
        }
    }
}
