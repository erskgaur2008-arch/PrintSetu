package com.printsetu.core.common

import java.util.Locale

data class ShopCounter(val id: String, val code: String, val name: String)

data class ShopService(val id: String, val code: String, val name: String, val description: String)

data class PriceRule(
    val id: String,
    val serviceCode: String,
    val counterId: String?,
    val paperSize: String,
    val isColour: Boolean,
    val isDuplex: Boolean,
    val unitPricePaise: Long,
    val minChargePaise: Long,
    val currencyCode: String,
    val ruleVersion: Int,
)

data class PublicShop(
    val id: String,
    val slug: String,
    val name: String,
    val address: String,
    val phone: String,
    val whatsApp: String,
    val currencyCode: String,
    val counters: List<ShopCounter>,
    val services: List<ShopService>,
    val priceRules: List<PriceRule>,
)

data class UploadedDoc(
    val documentId: String,
    val fileName: String,
    val contentType: String,
    val sizeBytes: Long,
    val pageCount: Int,
    val uploadToken: String,
)

data class JobReceipt(
    val jobId: String,
    val jobNumber: String,
    val status: String,
    val quoteVersion: Int,
    val quotedAmountPaise: Long,
    val currencyCode: String,
    val statusToken: String?,
)

data class StaffJobSummary(
    val jobId: String,
    val jobNumber: String,
    val status: String,
    val sourceChannel: String,
    val counterId: String?,
    val isHoldEnabled: Boolean,
    val quotedAmountPaise: Long,
    val currencyCode: String,
    val paymentStatus: String,
)

data class PrinterSummary(
    val systemName: String,
    val displayName: String,
    val isColourCapable: Boolean,
    val supportsDuplex: Boolean,
    val availability: String,
    val statusText: String,
    val consumablesStatus: String,
    val queueLength: Int,
)

data class PairedDeviceSummary(
    val id: String,
    val deviceName: String,
    val roleCode: String,
    val counterId: String?,
    val revokedAtMs: Long?,
)

data class AuditLogSummary(
    val id: Long,
    val action: String,
    val actorId: String,
    val targetType: String,
    val targetId: String,
    val occurredAtMs: Long,
)

object PrintSetuFormatters {
    fun formatPaise(minorUnits: Long, currencyCode: String = "INR"): String {
        val sign = if (minorUnits < 0) "-" else ""
        val abs = kotlin.math.abs(minorUnits)
        val major = abs / 100
        val minor = abs % 100
        val symbol = if (currencyCode.equals("INR", ignoreCase = true)) "\u20B9" else "$currencyCode "
        return String.format(Locale.US, "%s%s%d.%02d", sign, symbol, major, minor)
    }

    fun formatJobStatus(status: String): String = when (status) {
        "quoted" -> "Quote Ready"
        "accepted" -> "Confirmed"
        "queued" -> "Queued"
        "processing" -> "Dispatching"
        "spooler_submitted", "awaiting_operator_confirmation" -> "Verify Physical Print"
        "spooler_uncertain" -> "Uncertain — Operator Review"
        "completed" -> "Completed"
        "cancelled" -> "Cancelled"
        "failed" -> "Failed"
        "expired" -> "Expired"
        else -> status.replace('_', ' ')
    }

    fun parsePageRangeCount(range: String, totalPages: Int): Result<Int> {
        if (totalPages <= 0) return Result.failure(IllegalArgumentException("Document has no pages."))
        val trimmed = range.trim()
        if (trimmed.isEmpty() || trimmed.equals("all", ignoreCase = true)) {
            return Result.success(totalPages)
        }

        val pages = sortedSetOf<Int>()
        for (segment in trimmed.split(',').map { it.trim() }) {
            if (segment.isEmpty()) return Result.failure(IllegalArgumentException("Empty page segment."))
            if (segment.contains('-')) {
                val bounds = segment.split('-').map { it.trim() }
                if (bounds.size != 2) return Result.failure(IllegalArgumentException("Invalid range '$segment'."))
                val start = bounds[0].toIntOrNull()
                    ?: return Result.failure(IllegalArgumentException("Invalid start page in '$segment'."))
                val end = bounds[1].toIntOrNull()
                    ?: return Result.failure(IllegalArgumentException("Invalid end page in '$segment'."))
                if (start < 1 || end < 1 || start > totalPages || end > totalPages || start > end) {
                    return Result.failure(IllegalArgumentException("Range '$segment' is out of bounds (1-$totalPages)."))
                }
                for (p in start..end) pages.add(p)
            } else {
                val p = segment.toIntOrNull()
                    ?: return Result.failure(IllegalArgumentException("Invalid page '$segment'."))
                if (p < 1 || p > totalPages) {
                    return Result.failure(IllegalArgumentException("Page $p is out of bounds (1-$totalPages)."))
                }
                pages.add(p)
            }
        }
        return Result.success(pages.size)
    }

    fun estimatePaise(
        rules: List<PriceRule>,
        serviceCode: String,
        paperSize: String,
        isColour: Boolean,
        isDuplex: Boolean,
        selectedPages: Int,
        copies: Int,
        counterId: String? = null,
    ): Long? {
        if (selectedPages <= 0 || copies <= 0) return null
        val rule = rules
            .filter {
                it.serviceCode.equals(serviceCode, ignoreCase = true) &&
                    it.paperSize.equals(paperSize, ignoreCase = true) &&
                    it.isColour == isColour &&
                    it.isDuplex == isDuplex &&
                    (it.counterId.isNullOrBlank() || it.counterId.equals(counterId, ignoreCase = true))
            }
            .sortedWith(
                compareByDescending<PriceRule> {
                    !it.counterId.isNullOrBlank() && it.counterId.equals(counterId, ignoreCase = true)
                }.thenByDescending { it.ruleVersion },
            )
            .firstOrNull() ?: return null

        val raw = selectedPages.toLong() * copies.toLong() * rule.unitPricePaise
        return maxOf(raw, rule.minChargePaise)
    }

    /**
     * Validates a QR URL string extracts ONLY public shop slug & optional counter ID.
     * Rejects URLs attempting to embed secrets/tokens/passwords.
     */
    fun parseShopQrLink(raw: String): Pair<String, String?>? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        val queryStart = trimmed.indexOf('?')
        if (queryStart < 0) return Pair(trimmed, null)

        val query = trimmed.substring(queryStart + 1)
        var shopSlug: String? = null
        var counterId: String? = null
        for (pair in query.split('&')) {
            val idx = pair.indexOf('=')
            if (idx <= 0) continue
            val k = pair.substring(0, idx).lowercase(Locale.US)
            val v = pair.substring(idx + 1)
            if (k in setOf("token", "secret", "password", "apikey", "key")) {
                return null // Refuse QRs smuggling secret parameters.
            }
            if (k == "shop" && v.isNotBlank()) shopSlug = v
            if (k == "counter" && v.isNotBlank()) counterId = v
        }
        return shopSlug?.let { Pair(it, counterId) }
    }
}
