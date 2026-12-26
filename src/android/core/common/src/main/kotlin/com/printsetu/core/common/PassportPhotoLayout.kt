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
        PassportPreset("in_stamp_20x25", "Stamp Size (20 x 25 mm)", 20.0, 25.0, "#FFFFFF"),
        PassportPreset("in_stamp_25x30", "Large Stamp Size (25 x 30 mm)", 25.0, 30.0, "#FFFFFF"),
        PassportPreset("in_pan_25x35", "PAN Card / Form (25 x 35 mm)", 25.0, 35.0, "#FFFFFF"),
        PassportPreset("in_exam_30x40", "Exam / Admit Card (30 x 40 mm)", 30.0, 40.0, "#FFFFFF"),
        PassportPreset("in_dl_35x40", "Driving Licence / Voter ID (35 x 40 mm)", 35.0, 40.0, "#FFFFFF"),
        PassportPreset("in_joint_45x35", "Joint / Couple Photo (45 x 35 mm)", 45.0, 35.0, "#FFFFFF"),
        PassportPreset("in_joint_50x35", "Joint Large Photo (50 x 35 mm)", 50.0, 35.0, "#FFFFFF"),
        PassportPreset("photo_wallet_64x89", "Wallet Size (2.5 x 3.5 in)", 63.5, 88.9, "#FFFFFF"),
        PassportPreset("photo_4r_102x152", "4R Postcard (4 x 6 in)", 101.6, 152.4, "#FFFFFF"),
        PassportPreset("photo_5r_127x178", "5R Portrait (5 x 7 in)", 127.0, 177.8, "#FFFFFF"),
        PassportPreset("photo_6r_152x203", "6R Frame (6 x 8 in)", 152.4, 203.2, "#FFFFFF"),
        PassportPreset("photo_8r_203x254", "8R Wall Frame (8 x 10 in)", 203.2, 254.0, "#FFFFFF"),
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
        var cols = if (uw >= pw) (uw + g) / (pw + g) else 0
        var rows = if (uh >= ph) (uh + g) / (ph + g) else 0
        val borderlessSingle = (cols == 0 || rows == 0) && pw <= sw && ph <= sh
        if (borderlessSingle) {
            cols = 1
            rows = 1
        }
        val maxCount = cols * rows
        val count = requestedCopies?.coerceIn(0, maxCount) ?: maxCount
        val startX = if (borderlessSingle) maxOf(0, (sw - pw) / 2) else m
        val startY = if (borderlessSingle) maxOf(0, (sh - ph) / 2) else m

        val boxes = (0 until count).map { i ->
            val r = i / cols
            val c = i % cols
            PhotoBoxPx(i + 1, startX + c * (pw + g), startY + r * (ph + g), pw, ph)
        }
        return PassportSheetPlan(preset.code, cols, rows, count, boxes)
    }
}
