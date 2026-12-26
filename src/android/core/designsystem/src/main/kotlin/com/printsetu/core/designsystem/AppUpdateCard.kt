package com.printsetu.core.designsystem

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Button
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import java.io.File

/**
 * Reusable Material 3 card for checking, downloading, verifying, and installing app updates.
 */
@Composable
fun AppUpdateCard(
    currentVersion: String,
    latestTag: String?,
    statusText: String?,
    releaseNotes: String?,
    hasUpdate: Boolean,
    canInstallVerified: Boolean,
    busy: Boolean,
    progressPct: Int?,
    errorText: String?,
    onCheck: () -> Unit,
    onDownloadAndInstall: () -> Unit,
    onOpenReleasePage: (() -> Unit)? = null,
) {
    PrintSetuSheet {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column {
                Text(
                    text = "App Updates",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = "Installed: v$currentVersion" + (latestTag?.let { " • Latest: $it" } ?: ""),
                    style = MaterialTheme.typography.bodySmall,
                    color = PrintSetuColors.InkSecondary,
                )
            }
            if (hasUpdate) {
                StatusPill("Update Available")
            } else if (latestTag != null) {
                StatusPill("Up to Date")
            }
        }

        errorText?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = PrintSetuColors.Danger)
        }
        statusText?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = PrintSetuColors.InkSecondary)
        }
        if (hasUpdate && !releaseNotes.isNullOrBlank()) {
            Text(
                text = releaseNotes.take(400),
                style = MaterialTheme.typography.bodySmall,
                color = PrintSetuColors.Ink,
            )
        }
        if (progressPct != null) {
            LinearProgressIndicator(
                progress = { (progressPct / 100f).coerceIn(0f, 1f) },
                modifier = Modifier.fillMaxWidth(),
            )
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            OutlinedButton(
                enabled = !busy,
                modifier = Modifier.weight(1f),
                onClick = onCheck,
            ) {
                Text(if (busy && progressPct == null) "Checking…" else "Check Updates")
            }
            if (hasUpdate && canInstallVerified) {
                Button(
                    enabled = !busy,
                    modifier = Modifier.weight(1f),
                    onClick = onDownloadAndInstall,
                ) {
                    Text(if (progressPct != null) "$progressPct%" else "Download & Install")
                }
            } else if (onOpenReleasePage != null && latestTag != null) {
                OutlinedButton(
                    enabled = !busy,
                    modifier = Modifier.weight(1f),
                    onClick = onOpenReleasePage,
                ) {
                    Text("Release Page")
                }
            }
        }
    }
}

/**
 * Safely hands a SHA-256-verified APK file to Android's package installer via FileProvider.
 * Returns a human-readable message if the user must first allow "Install unknown apps".
 */
fun launchVerifiedApkInstaller(context: Context, apkFile: File): String? {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
        val settingsIntent = Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:${context.packageName}"),
        ).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(settingsIntent)
        return "Allow PrintSetu to install updates in Settings, then tap Download & Install again."
    }

    val uri = FileProvider.getUriForFile(
        context,
        "${context.packageName}.updateprovider",
        apkFile,
    )
    val installIntent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, "application/vnd.android.package-archive")
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    context.startActivity(installIntent)
    return null
}
