namespace PrintSetu.Core.Tests;

public sealed class AppUpdateServiceTests
{
    [Fact]
    public void CompareVersions_HandlesPrefixesPreReleasesAndFourPartVersions()
    {
        Assert.Equal(0, AppUpdateService.CompareVersions("v0.1.0", "0.1.0.0"));
        Assert.True(AppUpdateService.CompareVersions("0.2.0", "0.1.0") > 0);
        Assert.True(AppUpdateService.CompareVersions("v0.1.0", "v0.1.0-preview") > 0);
        Assert.True(AppUpdateService.CompareVersions("v0.1.1-preview", "0.1.0") > 0);
        Assert.True(AppUpdateService.CompareVersions("0.1.0-preview", "0.2.0") < 0);
    }

    [Fact]
    public void ParseSha256Sums_ExtractsValidHashesAndIgnoresMalformedLines()
    {
        string hash = new('a', 64);
        string content = $"""
            # comment line
            {hash}  ./PrintSetu-Setup-unsigned.msi
            not-a-hash  broken.msi
            {new string('B', 64)} *app-counter-debug.apk
            """;

        Dictionary<string, string> map = AppUpdateService.ParseSha256Sums(content);
        Assert.Equal(2, map.Count);
        Assert.Equal(hash, map["PrintSetu-Setup-unsigned.msi"]);
        Assert.Equal(new string('b', 64), map["app-counter-debug.apk"]);
    }

    [Fact]
    public void ValidateHttpsDownloadUrl_AllowsOnlyTrustedGitHubHttpsHosts()
    {
        Assert.True(AppUpdateService.ValidateHttpsDownloadUrl("https://github.com/erskgaur2008-arch/PrintSetu/releases/download/v0.2.0/PrintSetu-Setup-unsigned.msi"));
        Assert.True(AppUpdateService.ValidateHttpsDownloadUrl("https://objects.githubusercontent.com/some/path"));
        Assert.False(AppUpdateService.ValidateHttpsDownloadUrl("http://github.com/erskgaur2008-arch/PrintSetu/releases"));
        Assert.False(AppUpdateService.ValidateHttpsDownloadUrl("https://evil-github.com/file.msi"));
        Assert.False(AppUpdateService.ValidateHttpsDownloadUrl("https://example.com/PrintSetu.msi"));
    }

    [Fact]
    public void ParseLatestRelease_SkipsDraftsAndMatchesHighestVersionWithChecksum()
    {
        string msiHash = new('c', 64);
        string json = """
            [
              {
                "tag_name": "v9.9.9",
                "name": "Draft",
                "draft": true,
                "prerelease": false,
                "html_url": "https://github.com/erskgaur2008-arch/PrintSetu/releases/tag/v9.9.9",
                "assets": [
                  {
                    "name": "PrintSetu-Setup-unsigned.msi",
                    "browser_download_url": "https://github.com/erskgaur2008-arch/PrintSetu/releases/download/v9.9.9/PrintSetu-Setup-unsigned.msi",
                    "size": 123
                  }
                ]
              },
              {
                "tag_name": "v0.1.0-preview",
                "name": "Preview 0.1.0",
                "draft": false,
                "prerelease": true,
                "body": "Initial preview",
                "html_url": "https://github.com/erskgaur2008-arch/PrintSetu/releases/tag/v0.1.0-preview",
                "assets": [
                  {
                    "name": "PrintSetu-Setup-unsigned.msi",
                    "browser_download_url": "https://github.com/erskgaur2008-arch/PrintSetu/releases/download/v0.1.0-preview/PrintSetu-Setup-unsigned.msi",
                    "size": 1000
                  }
                ]
              },
              {
                "tag_name": "v0.2.0",
                "name": "Release 0.2.0",
                "draft": false,
                "prerelease": false,
                "body": "Faster ID cropping and updates.",
                "html_url": "https://github.com/erskgaur2008-arch/PrintSetu/releases/tag/v0.2.0",
                "assets": [
                  {
                    "name": "PrintSetu-Setup-unsigned.msi",
                    "browser_download_url": "https://github.com/erskgaur2008-arch/PrintSetu/releases/download/v0.2.0/PrintSetu-Setup-unsigned.msi",
                    "size": 25000000
                  }
                ]
              }
            ]
            """;

        string sums = $"{msiHash}  PrintSetu-Setup-unsigned.msi\n";
        AppUpdateInfo? info = AppUpdateService.ParseLatestRelease(json, "0.1.0", sha256SumsText: sums);

        Assert.NotNull(info);
        Assert.Equal("v0.2.0", info!.TagName);
        Assert.True(info.IsUpdateAvailable);
        Assert.Equal(msiHash, info.ExpectedSha256);
        Assert.Equal(25000000, info.AssetSizeBytes);
    }
}
