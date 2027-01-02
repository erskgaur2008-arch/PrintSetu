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
import com.printsetu.core.network.AppUpdateClient
import com.printsetu.core.network.AppUpdateInfo
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
fun AppUpdateSection(assetName: String = AppUpdateClient.ASSET_SUPERADMIN_APK) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val currentVersion = remember {
        runCatching { context.packageManager.getPackageInfo(context.packageName, 0).versionName }
            .getOrNull() ?: "0.2.5"
    }

    var latest by remember { mutableStateOf<AppUpdateInfo?>(null) }
    var statusText by remember { mutableStateOf<String?>(null) }
    var errorText by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }

    fun check(silent: Boolean) {
        scope.launch {
            busy = true
            if (!silent) {
                errorText = null
                statusText = "Checking official PrintMantra releases..."
            }
            try {
                val info = withContext(Dispatchers.IO) {
                    AppUpdateClient.checkForUpdate(currentVersion, assetName)
                }
                latest = info
                statusText = if (info.isUpdateAvailable) {
                    "${info.statusMessage} Tap Download Update to open GitHub Releases."
                } else {
                    info.statusMessage
                }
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
        releaseNotes = latest?.releaseNotes?.let { AppUpdateClient.formatReleaseNotes(it) },
        hasUpdate = latest?.isUpdateAvailable == true,
        busy = busy,
        errorText = errorText,
        onCheck = { check(silent = false) },
        onOpenReleasePage = {
            val url = latest?.releasePageUrl ?: return@AppUpdateCard
            if (AppUpdateClient.isAllowedDownloadUrl(url)) {
                val opened = runCatching {
                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                }
                if (opened.isSuccess) {
                    errorText = null
                    statusText = "Opened official PrintMantra release page in your browser."
                } else {
                    errorText = "No browser app found to open the release page."
                }
            } else {
                errorText = "Blocked untrusted release URL."
            }
        },
    )
}
