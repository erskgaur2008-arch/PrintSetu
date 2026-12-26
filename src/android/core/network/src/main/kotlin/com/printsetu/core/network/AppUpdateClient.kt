package com.printsetu.core.network

import org.json.JSONArray
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.security.MessageDigest

data class AppUpdateInfo(
    val currentVersion: String,
    val latestVersion: String,
    val tagName: String,
    val releaseName: String,
    val releaseNotes: String,
    val releasePageUrl: String,
    val assetName: String,
    val downloadUrl: String,
    val assetSizeBytes: Long,
    val expectedSha256: String?,
    val isPreRelease: Boolean,
    val isUpdateAvailable: Boolean,
    val statusMessage: String,
)

/**
 * Checks official PrintSetu GitHub Releases over HTTPS, enforces strict host allowlisting,
 * and verifies downloaded APKs against SHA256SUMS.txt before handing off to Android installer.
 */
object AppUpdateClient {
    const val DEFAULT_RELEASES_API_URL =
        "https://api.github.com/repos/erskgaur2008-arch/PrintSetu/releases?per_page=10"

    const val ASSET_COUNTER_APK = "app-counter-release.apk"
    const val ASSET_ADMIN_APK = "app-admin-release.apk"
    const val ASSET_SUPERADMIN_APK = "app-superadmin-release.apk"

    private val allowedHosts = setOf(
        "github.com",
        "api.github.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
    )

    fun isAllowedDownloadUrl(rawUrl: String?): Boolean {
        val trimmed = rawUrl?.trim().orEmpty()
        if (trimmed.isEmpty()) return false
        return try {
            val uri = URI(trimmed)
            uri.scheme.equals("https", ignoreCase = true) &&
                uri.host != null &&
                allowedHosts.contains(uri.host.lowercase())
        } catch (_: Exception) {
            false
        }
    }

    private data class ParsedVer(val nums: List<Int>, val isPre: Boolean, val pre: String)

    private fun parseVersion(raw: String?): ParsedVer {
        var s = (raw ?: "0.0.0").trim()
        if (s.startsWith("v", ignoreCase = true)) s = s.substring(1)
        val plus = s.indexOf('+')
        if (plus >= 0) s = s.substring(0, plus)
        val dash = s.indexOf('-')
        val pre = if (dash >= 0) s.substring(dash + 1) else ""
        if (dash >= 0) s = s.substring(0, dash)
        val nums = s.split('.').filter { it.isNotBlank() }.map { it.trim().toIntOrNull()?.coerceAtLeast(0) ?: 0 }
        return ParsedVer(if (nums.isEmpty()) listOf(0, 0, 0) else nums, pre.isNotEmpty(), pre)
    }

    fun compareVersions(leftRaw: String?, rightRaw: String?): Int {
        val l = parseVersion(leftRaw)
        val r = parseVersion(rightRaw)
        val maxLen = maxOf(l.nums.size, r.nums.size)
        for (i in 0 until maxLen) {
            val lv = if (i < l.nums.size) l.nums[i] else 0
            val rv = if (i < r.nums.size) r.nums[i] else 0
            if (lv != rv) return lv.compareTo(rv)
        }
        if (l.isPre != r.isPre) {
            return if (l.isPre) -1 else 1
        }
        return l.pre.compareTo(r.pre, ignoreCase = true)
    }

    fun parseSha256Sums(content: String?): Map<String, String> {
        if (content.isNullOrBlank()) return emptyMap()
        val map = mutableMapOf<String, String>()
        for (rawLine in content.lineSequence()) {
            val line = rawLine.trim()
            if (line.length < 66 || line.startsWith('#')) continue
            val split = line.indexOfFirst { it == ' ' || it == '\t' }
            if (split != 64) continue
            val hash = line.substring(0, 64)
            if (!hash.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) continue
            val rawName = line.substring(split + 1).trim().trimStart('*')
            val fileName = rawName.substringAfterLast('/').substringAfterLast('\\')
            if (fileName.isNotEmpty()) {
                map[fileName.lowercase()] = hash.lowercase()
            }
        }
        return map
    }

    /**
     * Converts basic GitHub Release Markdown into clean plain text suitable for compact mobile cards.
     */
    fun formatReleaseNotes(raw: String?, maxChars: Int = 400): String {
        if (raw.isNullOrBlank()) return ""
        val lines = raw.replace("\r\n", "\n").lineSequence().map { rawLine ->
            var line = rawLine.trim()
            if (line.isEmpty()) return@map ""
            line = line.replace(Regex("^#{1,6}\\s+"), "")
            line = line.replace(Regex("^>\\s*"), "")
            line = line.replace(Regex("^[-*]\\s+"), "• ")
            line = line.replace(Regex("\\[([^\\]]+)]\\([^)]+\\)"), "$1")
            line = line.replace("**", "").replace("__", "").replace("`", "")
            line.trimEnd()
        }
        val cleaned = lines.joinToString("\n").replace(Regex("\n{3,}"), "\n\n").trim()
        if (maxChars <= 0 || cleaned.length <= maxChars) return cleaned
        return cleaned.take((maxChars - 1).coerceAtLeast(1)).trimEnd() + "…"
    }

    fun parseLatestRelease(
        releasesJson: String,
        currentVersion: String,
        assetName: String,
        sha256SumsText: String? = null,
    ): AppUpdateInfo? {
        val arr = JSONArray(releasesJson)
        val checksums = parseSha256Sums(sha256SumsText)
        var best: AppUpdateInfo? = null

        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            if (obj.optBoolean("draft", false)) continue
            val tag = obj.optString("tag_name", "").trim()
            if (tag.isEmpty()) continue
            val assets = obj.optJSONArray("assets") ?: continue

            var downloadUrl: String? = null
            var assetSize = 0L
            for (j in 0 until assets.length()) {
                val a = assets.optJSONObject(j) ?: continue
                if (!a.optString("name", "").equals(assetName, ignoreCase = true)) continue
                val url = a.optString("browser_download_url", "")
                if (!isAllowedDownloadUrl(url)) continue
                downloadUrl = url
                assetSize = a.optLong("size", 0L)
                break
            }
            if (downloadUrl == null) continue

            val latestNorm = tag.removePrefix("v").removePrefix("V")
            val available = compareVersions(latestNorm, currentVersion) > 0
            val htmlUrl = obj.optString("html_url", "")
            val safeHtml = if (isAllowedDownloadUrl(htmlUrl)) {
                htmlUrl
            } else {
                "https://github.com/erskgaur2008-arch/PrintSetu/releases"
            }

            val candidate = AppUpdateInfo(
                currentVersion = currentVersion,
                latestVersion = latestNorm,
                tagName = tag,
                releaseName = obj.optString("name", tag).ifBlank { tag },
                releaseNotes = obj.optString("body", "").trim(),
                releasePageUrl = safeHtml,
                assetName = assetName,
                downloadUrl = downloadUrl,
                assetSizeBytes = assetSize,
                expectedSha256 = checksums[assetName.lowercase()],
                isPreRelease = obj.optBoolean("prerelease", false),
                isUpdateAvailable = available,
                statusMessage = if (available) {
                    "Update $tag is available (installed: v$currentVersion)."
                } else {
                    "You are on the latest version (v$currentVersion)."
                },
            )

            if (best == null || compareVersions(candidate.tagName, best.tagName) > 0) {
                best = candidate
            }
        }
        return best
    }

    private fun httpGetString(urlStr: String, timeoutMs: Int = 15_000): String {
        require(isAllowedDownloadUrl(urlStr)) { "Untrusted or non-HTTPS update URL rejected." }
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = timeoutMs
            readTimeout = timeoutMs
            setRequestProperty("Accept", "application/vnd.github+json")
            setRequestProperty("User-Agent", "PrintSetu-Android-Updater/1.0")
            instanceFollowRedirects = true
        }
        try {
            val code = conn.responseCode
            if (code !in 200..299) {
                throw IllegalStateException("GitHub Releases returned HTTP $code.")
            }
            return conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        } finally {
            conn.disconnect()
        }
    }

    private fun findSha256SumsUrl(releasesJson: String, targetTag: String): String? {
        val arr = JSONArray(releasesJson)
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            if (!obj.optString("tag_name", "").equals(targetTag, ignoreCase = true)) continue
            val assets = obj.optJSONArray("assets") ?: continue
            for (j in 0 until assets.length()) {
                val a = assets.optJSONObject(j) ?: continue
                if (a.optString("name", "").equals("SHA256SUMS.txt", ignoreCase = true)) {
                    val url = a.optString("browser_download_url", "")
                    if (isAllowedDownloadUrl(url)) return url
                }
            }
        }
        return null
    }

    fun checkForUpdate(
        currentVersion: String,
        assetName: String,
        releasesApiUrl: String = DEFAULT_RELEASES_API_URL,
    ): AppUpdateInfo {
        val json = httpGetString(releasesApiUrl)
        val preview = parseLatestRelease(json, currentVersion, assetName)
            ?: return AppUpdateInfo(
                currentVersion = currentVersion,
                latestVersion = currentVersion,
                tagName = "v$currentVersion",
                releaseName = "No published APK found",
                releaseNotes = "",
                releasePageUrl = "https://github.com/erskgaur2008-arch/PrintSetu/releases",
                assetName = assetName,
                downloadUrl = "",
                assetSizeBytes = 0L,
                expectedSha256 = null,
                isPreRelease = false,
                isUpdateAvailable = false,
                statusMessage = "No newer APK found on GitHub Releases.",
            )

        val sumsUrl = findSha256SumsUrl(json, preview.tagName)
        val sumsText = if (sumsUrl != null) {
            try {
                httpGetString(sumsUrl)
            } catch (_: Exception) {
                null
            }
        } else {
            null
        }
        return parseLatestRelease(json, currentVersion, assetName, sumsText) ?: preview
    }

    fun downloadAndVerifyApk(
        update: AppUpdateInfo,
        targetDir: File,
        onProgress: (Int) -> Unit = {},
    ): File {
        require(isAllowedDownloadUrl(update.downloadUrl)) {
            "Refusing to download APK from untrusted or non-HTTPS URL."
        }
        val expectedHex = update.expectedSha256?.trim().orEmpty()
        require(expectedHex.length == 64) {
            "SHA256SUMS.txt checksum missing — refusing unverified APK download."
        }

        if (!targetDir.exists()) targetDir.mkdirs()
        val safeName = update.assetName.substringAfterLast('/').substringAfterLast('\\')
        val finalFile = File(targetDir, safeName)
        val tempFile = File(targetDir, "$safeName.part")

        try {
            val conn = (URL(update.downloadUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 20_000
                readTimeout = 30_000
                setRequestProperty("User-Agent", "PrintSetu-Android-Updater/1.0")
                instanceFollowRedirects = true
            }
            try {
                val code = conn.responseCode
                if (code !in 200..299) {
                    throw IllegalStateException("Download failed (HTTP $code).")
                }
                val finalUrl = conn.url?.toString()
                if (!isAllowedDownloadUrl(finalUrl)) {
                    throw SecurityException("Download redirected to an untrusted URL.")
                }
                val total = if (conn.contentLengthLong > 0) conn.contentLengthLong else update.assetSizeBytes
                conn.inputStream.use { input ->
                    FileOutputStream(tempFile).use { output ->
                        val buf = ByteArray(32 * 1024)
                        var readTotal = 0L
                        var lastPct = -1
                        while (true) {
                            val n = input.read(buf)
                            if (n <= 0) break
                            output.write(buf, 0, n)
                            readTotal += n
                            if (total > 0) {
                                val pct = ((readTotal * 100L) / total).toInt().coerceIn(0, 100)
                                if (pct != lastPct) {
                                    lastPct = pct
                                    onProgress(pct)
                                }
                            }
                        }
                    }
                }
            } finally {
                conn.disconnect()
            }

            val digest = MessageDigest.getInstance("SHA-256")
            FileInputStream(tempFile).use { fis ->
                val buf = ByteArray(32 * 1024)
                while (true) {
                    val n = fis.read(buf)
                    if (n <= 0) break
                    digest.update(buf, 0, n)
                }
            }
            val actualBytes = digest.digest()
            val expectedBytes = ByteArray(32) { i ->
                expectedHex.substring(i * 2, i * 2 + 2).toInt(16).toByte()
            }
            if (!MessageDigest.isEqual(actualBytes, expectedBytes)) {
                throw SecurityException("SHA-256 checksum mismatch — downloaded APK was deleted for safety.")
            }

            if (finalFile.exists()) finalFile.delete()
            if (!tempFile.renameTo(finalFile)) {
                tempFile.copyTo(finalFile, overwrite = true)
                tempFile.delete()
            }
            onProgress(100)
            return finalFile
        } catch (ex: Exception) {
            if (tempFile.exists()) tempFile.delete()
            throw ex
        }
    }
}
