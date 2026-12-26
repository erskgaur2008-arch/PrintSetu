package com.printsetu.superadmin

import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import com.printsetu.core.designsystem.AppUpdateCard
import com.printsetu.core.designsystem.launchVerifiedApkInstaller
import com.printsetu.core.network.AppUpdateClient
import com.printsetu.core.network.AppUpdateInfo
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

@Composable
fun AppUpdateSection(assetName: String = AppUpdateClient.ASSET_SUPERADMIN_APK) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val currentVersion = remember {
        runCatching { context.packageManager.getPackageInfo(context.packageName, 0).versionName }
            .getOrNull() ?: "0.1.0"
    }

    var latest by remember { mutableStateOf<AppUpdateInfo?>(null) }
    var statusText by remember { mutableStateOf<String?>(null) }
    var errorText by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var progressPct by remember { mutableStateOf<Int?>(null) }

    fun check(silent: Boolean) {
        scope.launch {
            busy = true
            if (!silent) {
                errorText = null
                statusText = "Checking official PrintSetu releases..."
            }
            try {
                val info = withContext(Dispatchers.IO) {
                    AppUpdateClient.checkForUpdate(currentVersion, assetName)
                }
                latest = info
                statusText = info.statusMessage
                errorText = null
            } catch (ex: Exception) {
                if (!silent) {
                    errorText = ex.message ?: "Could not check for updates."
                    statusText = null
                }
            } finally {
                busy = false
            }
        }
    }

    LaunchedEffect(Unit) {
        check(silent = true)
    }

    AppUpdateCard(
        currentVersion = currentVersion,
        latestTag = latest?.tagName,
        statusText = statusText,
        releaseNotes = latest?.releaseNotes,
        hasUpdate = latest?.isUpdateAvailable == true,
        canInstallVerified = latest?.expectedSha256 != null && latest?.downloadUrl?.isNotBlank() == true,
        busy = busy,
        progressPct = progressPct,
        errorText = errorText,
        onCheck = { check(silent = false) },
        onDownloadAndInstall = {
            val info = latest ?: return@AppUpdateCard
            scope.launch {
                busy = true
                errorText = null
                progressPct = 0
                statusText = "Downloading and verifying SHA-256 checksum..."
                try {
                    val apkFile = withContext(Dispatchers.IO) {
                        AppUpdateClient.downloadAndVerifyApk(
                            info,
                            File(context.cacheDir, "updates"),
                        ) { pct -> progressPct = pct }
                    }
                    val note = launchVerifiedApkInstaller(context, apkFile)
                    statusText = note ?: "SHA-256 verified! Follow Android prompt to install ${info.tagName}."
                } catch (ex: Exception) {
                    errorText = ex.message ?: "Update download failed."
                    statusText = null
                } finally {
                    busy = false
                    progressPct = null
                }
            }
        },
        onOpenReleasePage = {
            val url = latest?.releasePageUrl ?: return@AppUpdateCard
            if (AppUpdateClient.isAllowedDownloadUrl(url)) {
                runCatching {
                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                }
            }
        },
    )
}
