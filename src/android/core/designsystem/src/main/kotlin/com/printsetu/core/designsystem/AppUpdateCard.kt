package com.printsetu.core.designsystem

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

/**
 * Reusable Material 3 card for checking official releases and opening the verified GitHub Release
 * page in the browser (avoids requesting REQUEST_INSTALL_PACKAGES).
 */
@Composable
fun AppUpdateCard(
    currentVersion: String,
    latestTag: String?,
    statusText: String?,
    releaseNotes: String?,
    hasUpdate: Boolean,
    busy: Boolean,
    errorText: String?,
    onCheck: () -> Unit,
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
                text = releaseNotes,
                style = MaterialTheme.typography.bodySmall,
                color = PrintSetuColors.Ink,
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
                Text(if (busy) "Checking…" else "Check Updates")
            }
            if (hasUpdate && onOpenReleasePage != null) {
                Button(
                    enabled = !busy,
                    modifier = Modifier.weight(1f),
                    onClick = onOpenReleasePage,
                ) {
                    Text("Download Update")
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
