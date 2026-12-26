package com.printsetu.core.network

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AppUpdateClientTest {
    @Test
    fun compareVersions_handlesPrefixesPreReleasesAndFourPartVersions() {
        assertEquals(0, AppUpdateClient.compareVersions("v0.1.0", "0.1.0.0"))
        assertTrue(AppUpdateClient.compareVersions("0.2.0", "0.1.0") > 0)
        assertTrue(AppUpdateClient.compareVersions("v0.1.0", "v0.1.0-preview") > 0)
        assertTrue(AppUpdateClient.compareVersions("v0.1.1-preview", "0.1.0") > 0)
        assertTrue(AppUpdateClient.compareVersions("0.1.0-preview", "0.2.0") < 0)
    }

    @Test
    fun parseSha256Sums_extractsValidEntriesAndSkipsBadLines() {
        val h1 = "a".repeat(64)
        val h2 = "F".repeat(64)
        val text = """
            # comment
            $h1  ./app-counter-release.apk
            bad-line here
            $h2 *app-admin-release.apk
        """.trimIndent()
        val map = AppUpdateClient.parseSha256Sums(text)
        assertEquals(2, map.size)
        assertEquals(h1, map["app-counter-release.apk"])
        assertEquals("f".repeat(64), map["app-admin-release.apk"])
    }

    @Test
    fun isAllowedDownloadUrl_enforcesHttpsGitHubHostsOnly() {
        assertTrue(AppUpdateClient.isAllowedDownloadUrl("https://github.com/erskgaur2008-arch/PrintSetu/releases/download/v0.2.0/app-counter-release.apk"))
        assertTrue(AppUpdateClient.isAllowedDownloadUrl("https://objects.githubusercontent.com/blob"))
        assertFalse(AppUpdateClient.isAllowedDownloadUrl("http://github.com/erskgaur2008-arch/PrintSetu/releases"))
        assertFalse(AppUpdateClient.isAllowedDownloadUrl("https://evil-github.com/app.apk"))
    }

    @Test
    fun parseLatestRelease_skipsDraftsAndSelectsHighestMatchingAsset() {
        val hash = "d".repeat(64)
        val json = """
            [
              {
                "tag_name": "v9.9.9",
                "draft": true,
                "assets": [
                  {
                    "name": "app-counter-release.apk",
                    "browser_download_url": "https://github.com/erskgaur2008-arch/PrintSetu/releases/download/v9.9.9/app-counter-release.apk",
                    "size": 10
                  }
                ]
              },
              {
                "tag_name": "v0.1.0-preview",
                "draft": false,
                "prerelease": true,
                "html_url": "https://github.com/erskgaur2008-arch/PrintSetu/releases/tag/v0.1.0-preview",
                "assets": [
                  {
                    "name": "app-counter-release.apk",
                    "browser_download_url": "https://github.com/erskgaur2008-arch/PrintSetu/releases/download/v0.1.0-preview/app-counter-release.apk",
                    "size": 5000
                  }
                ]
              },
              {
                "tag_name": "v0.3.0",
                "draft": false,
                "prerelease": false,
                "body": "In-app update support",
                "html_url": "https://github.com/erskgaur2008-arch/PrintSetu/releases/tag/v0.3.0",
                "assets": [
                  {
                    "name": "app-counter-release.apk",
                    "browser_download_url": "https://github.com/erskgaur2008-arch/PrintSetu/releases/download/v0.3.0/app-counter-release.apk",
                    "size": 8000000
                  }
                ]
              }
            ]
        """.trimIndent()

        val info = AppUpdateClient.parseLatestRelease(
            json,
            "0.2.0",
            AppUpdateClient.ASSET_COUNTER_APK,
            "$hash  app-counter-release.apk",
        )
        assertNotNull(info)
        assertEquals("v0.3.0", info!!.tagName)
        assertTrue(info.isUpdateAvailable)
        assertEquals(hash, info.expectedSha256)
    }

    @Test
    fun formatReleaseNotes_stripsMarkdownAndTruncatesCleanly() {
        val raw = """
            ## PrintSetu **v0.2.3**
            - **Shop Counter App:** `app-counter-release.apk`
            > Signed with [PrintSetu Key](https://github.com/erskgaur2008-arch/PrintSetu)
        """.trimIndent()
        val formatted = AppUpdateClient.formatReleaseNotes(raw)
        assertFalse(formatted.contains("**"))
        assertFalse(formatted.contains("`"))
        assertFalse(formatted.contains("##"))
        assertTrue(formatted.contains("PrintSetu v0.2.3"))
        assertTrue(formatted.contains("• Shop Counter App: app-counter-release.apk"))
        assertTrue(formatted.contains("Signed with PrintSetu Key"))

        val truncated = AppUpdateClient.formatReleaseNotes("A".repeat(120), maxChars = 40)
        assertEquals(40, truncated.length)
        assertTrue(truncated.endsWith("…"))
    }
}
