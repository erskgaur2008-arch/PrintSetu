package com.printsetu.core.common

import kotlin.math.roundToInt

data class PassportPreset(
    val code: String,
    val label: String,
    val widthMm: Double,
    val heightMm: Double,
    val defaultBackgroundHex: String,
)

data class PhotoBoxPx(val index: Int, val xPx: Int, val yPx: Int, val widthPx: Int, val heightPx: Int)

data class PassportSheetPlan(
    val presetCode: String,
    val columns: Int,
    val rows: Int,
    val count: Int,
    val boxes: List<PhotoBoxPx>,
)

object PassportPhotoLayout {
    const val DISCLAIMER =
        "Verify photo dimensions and background rules against current official requirements. Acceptance is not guaranteed."

    val presets = listOf(
        PassportPreset("in_domestic_35x45", "India Passport / Visa (35 x 45 mm)", 35.0, 45.0, "#FFFFFF"),
        PassportPreset("in_oci_51x51", "India Overseas / OCI (51 x 51 mm)", 51.0, 51.0, "#FFFFFF"),
        PassportPreset("custom_blue_35x45", "ID Blue Background (35 x 45 mm)", 35.0, 45.0, "#1D4ED8"),
    )

    fun mmToPx(mm: Double, dpi: Int = 300): Int = ((mm / 25.4) * dpi).roundToInt()

    fun computeSheet(
        preset: PassportPreset,
        sheetWidthMm: Double = 210.0,
        sheetHeightMm: Double = 297.0,
        dpi: Int = 300,
        marginMm: Double = 8.0,
        gapMm: Double = 4.0,
        requestedCopies: Int? = null,
    ): PassportSheetPlan {
        val sw = mmToPx(sheetWidthMm, dpi)
        val sh = mmToPx(sheetHeightMm, dpi)
        val pw = mmToPx(preset.widthMm, dpi)
        val ph = mmToPx(preset.heightMm, dpi)
        val m = mmToPx(marginMm, dpi)
        val g = mmToPx(gapMm, dpi)

        val uw = maxOf(0, sw - 2 * m)
        val uh = maxOf(0, sh - 2 * m)
        val cols = if (uw >= pw) (uw + g) / (pw + g) else 0
        val rows = if (uh >= ph) (uh + g) / (ph + g) else 0
        val maxCount = cols * rows
        val count = requestedCopies?.coerceIn(0, maxCount) ?: maxCount

        val boxes = (0 until count).map { i ->
            val r = i / cols
            val c = i % cols
            PhotoBoxPx(i + 1, m + c * (pw + g), m + r * (ph + g), pw, ph)
        }
        return PassportSheetPlan(preset.code, cols, rows, count, boxes)
    }
}
