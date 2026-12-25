package com.printsetu.core.designsystem

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

object PrintSetuColors {
    val PaperBg = Color(0xFFF4F2EC)
    val Surface = Color(0xFFFFFFFF)
    val SurfaceMuted = Color(0xFFF9F8F4)
    val Ink = Color(0xFF17191D)
    val InkSecondary = Color(0xFF565B63)
    val Border = Color(0xFFE1DED5)
    val Accent = Color(0xFF0F5C52)
    val AccentSoft = Color(0xFFE6F2EF)
    val Danger = Color(0xFFB42318)
    val DangerSoft = Color(0xFFFEF2F1)
}

private val PrintSetuColorScheme = lightColorScheme(
    primary = PrintSetuColors.Accent,
    onPrimary = Color.White,
    primaryContainer = PrintSetuColors.AccentSoft,
    onPrimaryContainer = PrintSetuColors.Accent,
    background = PrintSetuColors.PaperBg,
    onBackground = PrintSetuColors.Ink,
    surface = PrintSetuColors.Surface,
    onSurface = PrintSetuColors.Ink,
    surfaceVariant = PrintSetuColors.SurfaceMuted,
    onSurfaceVariant = PrintSetuColors.InkSecondary,
    error = PrintSetuColors.Danger,
    onError = Color.White,
    errorContainer = PrintSetuColors.DangerSoft,
    outline = PrintSetuColors.Border,
)

@Composable
fun PrintSetuTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = PrintSetuColorScheme,
        content = content,
    )
}

@Composable
fun PrintSetuSheet(
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surface,
        tonalElevation = 1.dp,
        shadowElevation = 2.dp,
    ) {
        Column(
            modifier = Modifier.padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
            content = content,
        )
    }
}

@Composable
fun StatusPill(label: String, isError: Boolean = false) {
    Surface(
        shape = RoundedCornerShape(999.dp),
        color = if (isError) PrintSetuColors.DangerSoft else PrintSetuColors.AccentSoft,
    ) {
        Text(
            text = label,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.SemiBold,
            color = if (isError) PrintSetuColors.Danger else PrintSetuColors.Accent,
        )
    }
}
