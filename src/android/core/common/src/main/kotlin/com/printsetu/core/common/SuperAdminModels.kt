package com.printsetu.core.common

import java.net.URI
import java.nio.charset.StandardCharsets
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit
import java.util.Base64
import kotlin.math.ceil

const val DEFAULT_SUPER_ADMIN_CLOUD_URL =
    "https://printsetu-admin-cloud-556215778605.asia-east1.run.app"

enum class ShopEffectiveStatus(val code: String, val label: String) {
    ACTIVE("active", "Active"),
    EXPIRING_SOON("expiring_soon", "Expiring Soon"),
    GRACE_PERIOD("grace_period", "Grace Period"),
    EXPIRED("expired", "Expired"),
    SUSPENDED("suspended", "Suspended"),
}

data class SubscriptionPlanDto(
    val code: String,
    val name: String,
    val priceMonthlyInr: Int,
    val durationDays: Int,
    val graceDays: Int,
    val maxCounters: Int,
    val maxPrinters: Int,
    val features: List<String>,
    val description: String,
)

val DEFAULT_SUBSCRIPTION_PLANS: List<SubscriptionPlanDto> = listOf(
    SubscriptionPlanDto(
        code = "trial",
        name = "Free Trial",
        priceMonthlyInr = 0,
        durationDays = 14,
        graceDays = 2,
        maxCounters = 1,
        maxPrinters = 2,
        features = listOf("customer_qr", "passport_ai", "id_card", "enhance"),
        description = "14-day evaluation for new print shops.",
    ),
    SubscriptionPlanDto(
        code = "basic",
        name = "Basic",
        priceMonthlyInr = 299,
        durationDays = 30,
        graceDays = 5,
        maxCounters = 1,
        maxPrinters = 3,
        features = listOf("customer_qr", "passport_ai", "id_card", "enhance"),
        description = "Single-counter shop with QR printing, Passport AI & ID Card A4.",
    ),
    SubscriptionPlanDto(
        code = "pro",
        name = "Pro",
        priceMonthlyInr = 699,
        durationDays = 30,
        graceDays = 7,
        maxCounters = 3,
        maxPrinters = 8,
        features = listOf("customer_qr", "passport_ai", "id_card", "pdf_editor", "scan_mode", "enhance", "resume_maker"),
        description = "Multi-counter shop with PDF Editor, Scan Mode & Resume Maker.",
    ),
    SubscriptionPlanDto(
        code = "enterprise",
        name = "Enterprise",
        priceMonthlyInr = 1499,
        durationDays = 30,
        graceDays = 10,
        maxCounters = 10,
        maxPrinters = 25,
        features = listOf("customer_qr", "passport_ai", "id_card", "pdf_editor", "scan_mode", "enhance", "resume_maker", "remote_relay"),
        description = "Large print hubs & multi-branch setups with optional 4G/5G remote relay.",
    ),
)

data class ManagedShopDto(
    val id: String,
    val slug: String,
    val name: String,
    val ownerName: String = "",
    val phone: String = "",
    val email: String = "",
    val city: String = "",
    val planCode: String = "pro",
    val startedAtIso: String,
    val expiresAtIso: String,
    val graceDays: Int = 7,
    val maxCounters: Int = 3,
    val maxPrinters: Int = 8,
    val suspended: Boolean = false,
    val notes: String = "",
    val lastLicenseId: String? = null,
    val lastLicenseToken: String? = null,
    val lastCloudCheckIso: String? = null,
)

data class SuperAdminDashboardStats(
    val total: Int,
    val active: Int,
    val expiringSoon: Int,
    val grace: Int,
    val expired: Int,
    val suspended: Int,
    val estimatedMrrInr: Int,
)

object SuperAdminCalculator {
    private const val DAY_MS = 86_400_000.0

    fun todayIso(nowMs: Long = System.currentTimeMillis()): String =
        Instant.ofEpochMilli(nowMs).atZone(ZoneOffset.UTC).toLocalDate().toString()

    fun addDaysIso(baseIso: String, addDays: Long, nowMs: Long = System.currentTimeMillis()): String {
        val today = Instant.ofEpochMilli(nowMs).atZone(ZoneOffset.UTC).toLocalDate()
        val parsed = runCatching { LocalDate.parse(baseIso) }.getOrNull()
        val start = if (parsed != null && parsed.isAfter(today)) parsed else today
        return start.plusDays(addDays).toString()
    }

    fun getDaysRemaining(expiresAtIso: String, nowMs: Long = System.currentTimeMillis()): Long {
        val endDate = runCatching { LocalDate.parse(expiresAtIso) }.getOrNull() ?: return -9999L
        val endMs = endDate.plusDays(1).atStartOfDay().toInstant(ZoneOffset.UTC).toEpochMilli() - 1L
        return ceil((endMs - nowMs) / DAY_MS).toLong()
    }

    fun getShopStatus(shop: ManagedShopDto, nowMs: Long = System.currentTimeMillis()): ShopEffectiveStatus {
        if (shop.suspended) return ShopEffectiveStatus.SUSPENDED
        val days = getDaysRemaining(shop.expiresAtIso, nowMs)
        return when {
            days > 7 -> ShopEffectiveStatus.ACTIVE
            days >= 0 -> ShopEffectiveStatus.EXPIRING_SOON
            days >= -shop.graceDays.coerceAtLeast(0) -> ShopEffectiveStatus.GRACE_PERIOD
            else -> ShopEffectiveStatus.EXPIRED
        }
    }

    fun computeStats(
        shops: List<ManagedShopDto>,
        plans: List<SubscriptionPlanDto> = DEFAULT_SUBSCRIPTION_PLANS,
        nowMs: Long = System.currentTimeMillis(),
    ): SuperAdminDashboardStats {
        val planMap = plans.associateBy { it.code }
        var active = 0
        var expiringSoon = 0
        var grace = 0
        var expired = 0
        var suspended = 0
        var mrr = 0

        for (shop in shops) {
            val price = planMap[shop.planCode]?.priceMonthlyInr ?: 0
            when (getShopStatus(shop, nowMs)) {
                ShopEffectiveStatus.ACTIVE -> {
                    active += 1
                    mrr += price
                }
                ShopEffectiveStatus.EXPIRING_SOON -> {
                    expiringSoon += 1
                    mrr += price
                }
                ShopEffectiveStatus.GRACE_PERIOD -> grace += 1
                ShopEffectiveStatus.EXPIRED -> expired += 1
                ShopEffectiveStatus.SUSPENDED -> suspended += 1
            }
        }

        return SuperAdminDashboardStats(
            total = shops.size,
            active = active,
            expiringSoon = expiringSoon,
            grace = grace,
            expired = expired,
            suspended = suspended,
            estimatedMrrInr = mrr,
        )
    }

    fun slugify(value: String): String =
        value.lowercase()
            .replace(Regex("[^a-z0-9]+"), "-")
            .trim('-')
            .take(64)
            .ifBlank { "shop-${ChronoUnit.MILLIS.between(Instant.EPOCH, Instant.now()) % 100000}" }

    fun validateHttpsCloudUrl(rawUrl: String): String {
        val candidate = rawUrl.trim().trimEnd('/').ifBlank { DEFAULT_SUPER_ADMIN_CLOUD_URL }
        val uri = runCatching { URI(candidate) }.getOrNull()
            ?: throw IllegalArgumentException("Cloud Server URL is invalid.")
        val scheme = uri.scheme?.lowercase() ?: ""
        val host = uri.host?.lowercase() ?: ""
        val isHttps = scheme == "https" && host.isNotBlank()
        val isLoopbackHttp = scheme == "http" && (host == "localhost" || host == "127.0.0.1")
        if (!isHttps && !isLoopbackHttp) {
            throw IllegalArgumentException("Cloud Server URL must use HTTPS.")
        }
        if (!uri.userInfo.isNullOrEmpty()) {
            throw IllegalArgumentException("Cloud Server URL must not embed credentials.")
        }
        return candidate
    }

    fun buildCloudStatusUrl(cloudBaseUrl: String, shopIdOrSlug: String): String {
        val id = shopIdOrSlug.trim()
        if (id.isBlank() || !Regex("^[a-zA-Z0-9_-]{1,80}$").matches(id)) {
            throw IllegalArgumentException("Shop ID or slug must use letters, digits, hyphens, or underscores.")
        }
        val base = validateHttpsCloudUrl(cloudBaseUrl)
        val param = if (id.startsWith("shop-", ignoreCase = true)) "shopId" else "slug"
        return "$base/api/v1/public/license-status?$param=$id"
    }

    private val PAIRING_CODE_REGEX = Regex("^[A-HJ-NP-Z2-9]{8}$")

    fun normalizePairingCode(raw: String): String =
        raw.replace(Regex("[^a-zA-Z0-9]"), "").uppercase()

    fun isValidPairingCode(raw: String): Boolean =
        PAIRING_CODE_REGEX.matches(normalizePairingCode(raw))

    fun formatPairingCode(raw: String): String {
        val clean = normalizePairingCode(raw).take(8)
        return if (clean.length > 4) "${clean.substring(0, 4)}-${clean.substring(4)}" else clean
    }

    private val IST_ZONE = java.time.ZoneId.of("Asia/Kolkata")
    private val IST_MINUTE_FMT = java.time.format.DateTimeFormatter.ofPattern("dd MMM yyyy, hh:mm a", java.util.Locale.ENGLISH)
    private val IST_SECOND_FMT = java.time.format.DateTimeFormatter.ofPattern("dd MMM yyyy, hh:mm:ss a", java.util.Locale.ENGLISH)

    fun formatIstTimestamp(isoString: String, includeSeconds: Boolean = false): String {
        val trimmed = isoString.trim()
        if (trimmed.isEmpty()) return ""
        return runCatching {
            val instant = Instant.parse(trimmed)
            val formatter = if (includeSeconds) IST_SECOND_FMT else IST_MINUTE_FMT
            instant.atZone(IST_ZONE).format(formatter)
        }.getOrElse {
            trimmed.take(if (includeSeconds) 19 else 16).replace("T", " ")
        }
    }
}

data class SuperAdminKeyBundle(
    val keyId: String,
    val publicKeySpkiBase64: String,
    val privateKeyPkcs8Base64: String,
    val createdAtIso: String,
)

data class OfflineLicensePayload(
    val version: Int = 1,
    val licenseId: String,
    val shopId: String,
    val shopSlug: String,
    val shopName: String,
    val planCode: String,
    val planName: String,
    val maxCounters: Int,
    val maxPrinters: Int,
    val features: List<String>,
    val issuedAtMs: Long,
    val expiresAtMs: Long,
    val graceDays: Int,
    val issuerKeyId: String,
)

enum class OfflineLicenseStatus {
    VALID,
    IN_GRACE_PERIOD,
    EXPIRED,
    NOT_YET_VALID,
    INVALID_FORMAT,
    INVALID_SIGNATURE,
    UNTRUSTED_ISSUER,
}

data class OfflineLicenseVerifyResult(
    val status: OfflineLicenseStatus,
    val payload: OfflineLicensePayload? = null,
    val daysRemaining: Long = 0,
    val message: String,
)

/**
 * Pure JVM ECDSA P-256 (SHA-256, IEEE P1363 raw 64-byte signature) signer & verifier
 * producing "PSETU1.<payloadB64Url>.<sigB64Url>" tokens compatible with both the
 * PrintSetu Web Super Admin (WebCrypto) and Windows .NET 10 (SubscriptionLicenseService).
 */
object SubscriptionLicenseSigner {
    const val TOKEN_PREFIX = "PSETU1"

    fun computeKeyId(spkiBytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(spkiBytes)
        return digest.joinToString("") { "%02x".format(it) }.take(16)
    }

    fun generateKeyBundle(nowMs: Long = System.currentTimeMillis()): SuperAdminKeyBundle {
        val kpg = KeyPairGenerator.getInstance("EC")
        kpg.initialize(ECGenParameterSpec("secp256r1"))
        val pair = kpg.generateKeyPair()
        val spki = pair.public.encoded
        val pkcs8 = pair.private.encoded
        val stdEnc = Base64.getEncoder()
        return SuperAdminKeyBundle(
            keyId = computeKeyId(spki),
            publicKeySpkiBase64 = stdEnc.encodeToString(spki),
            privateKeyPkcs8Base64 = stdEnc.encodeToString(pkcs8),
            createdAtIso = Instant.ofEpochMilli(nowMs).toString(),
        )
    }

    fun signToken(payload: OfflineLicensePayload, keyBundle: SuperAdminKeyBundle): String {
        val canonical = payload.copy(issuerKeyId = keyBundle.keyId)
        val jsonBytes = encodePayloadJson(canonical).toByteArray(StandardCharsets.UTF_8)

        val privBytes = Base64.getDecoder().decode(keyBundle.privateKeyPkcs8Base64.trim())
        val privateKey = KeyFactory.getInstance("EC").generatePrivate(PKCS8EncodedKeySpec(privBytes))

        val sig = Signature.getInstance("SHA256withECDSA")
        sig.initSign(privateKey)
        sig.update(jsonBytes)
        val derSignature = sig.sign()
        val p1363 = derToP1363(derSignature, 32)

        return "$TOKEN_PREFIX.${b64UrlEncode(jsonBytes)}.${b64UrlEncode(p1363)}"
    }

    fun verifyToken(
        token: String,
        trustedPublicKeySpkiBase64: String,
        nowMs: Long = System.currentTimeMillis(),
    ): OfflineLicenseVerifyResult {
        val parts = token.trim().split('.')
        if (parts.size != 3 || parts[0] != TOKEN_PREFIX) {
            return OfflineLicenseVerifyResult(
                OfflineLicenseStatus.INVALID_FORMAT,
                message = "Token must start with '$TOKEN_PREFIX.' and contain 3 segments.",
            )
        }

        val payloadBytes: ByteArray
        val sigBytes: ByteArray
        val trustedSpki: ByteArray
        try {
            payloadBytes = b64UrlDecode(parts[1])
            sigBytes = b64UrlDecode(parts[2])
            trustedSpki = Base64.getDecoder().decode(trustedPublicKeySpkiBase64.trim())
        } catch (_: IllegalArgumentException) {
            return OfflineLicenseVerifyResult(
                OfflineLicenseStatus.INVALID_FORMAT,
                message = "Token or public key contains invalid base64 encoding.",
            )
        }

        val payload = decodePayloadJson(String(payloadBytes, StandardCharsets.UTF_8))
            ?: return OfflineLicenseVerifyResult(
                OfflineLicenseStatus.INVALID_FORMAT,
                message = "License payload JSON is malformed or missing required fields.",
            )

        val expectedKeyId = computeKeyId(trustedSpki)
        if (!payload.issuerKeyId.equals(expectedKeyId, ignoreCase = true)) {
            return OfflineLicenseVerifyResult(
                OfflineLicenseStatus.UNTRUSTED_ISSUER,
                message = "License was not signed by this trusted Super Admin key.",
            )
        }

        val verified = try {
            if (sigBytes.size != 64) {
                false
            } else {
                val publicKey = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(trustedSpki))
                val der = p1363ToDer(sigBytes)
                val sig = Signature.getInstance("SHA256withECDSA")
                sig.initVerify(publicKey)
                sig.update(payloadBytes)
                sig.verify(der)
            }
        } catch (_: Exception) {
            false
        }

        if (!verified) {
            return OfflineLicenseVerifyResult(
                OfflineLicenseStatus.INVALID_SIGNATURE,
                message = "Cryptographic signature verification failed (token may be tampered).",
            )
        }

        if (nowMs + 10 * 60_000L < payload.issuedAtMs) {
            return OfflineLicenseVerifyResult(
                OfflineLicenseStatus.NOT_YET_VALID,
                payload = payload,
                message = "Clock is earlier than license issue timestamp.",
            )
        }

        val daysLeft = ceil((payload.expiresAtMs - nowMs) / 86_400_000.0).toLong()
        if (nowMs <= payload.expiresAtMs) {
            return OfflineLicenseVerifyResult(
                OfflineLicenseStatus.VALID,
                payload = payload,
                daysRemaining = daysLeft.coerceAtLeast(0),
                message = "Valid for '${payload.shopName}' (${payload.planName}, ${daysLeft.coerceAtLeast(0)}d remaining).",
            )
        }

        val graceEndMs = payload.expiresAtMs + payload.graceDays.coerceAtLeast(0) * 86_400_000L
        if (nowMs <= graceEndMs) {
            val graceLeft = ceil((graceEndMs - nowMs) / 86_400_000.0).toLong().coerceAtLeast(0)
            return OfflineLicenseVerifyResult(
                OfflineLicenseStatus.IN_GRACE_PERIOD,
                payload = payload,
                daysRemaining = 0,
                message = "Expired — grace period active (${graceLeft}d left).",
            )
        }

        return OfflineLicenseVerifyResult(
            OfflineLicenseStatus.EXPIRED,
            payload = payload,
            daysRemaining = 0,
            message = "Subscription expired for '${payload.shopName}'.",
        )
    }

    private fun b64UrlEncode(bytes: ByteArray): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

    private fun b64UrlDecode(text: String): ByteArray {
        val padded = when (text.length % 4) {
            2 -> "$text=="
            3 -> "$text="
            else -> text
        }
        return Base64.getUrlDecoder().decode(padded)
    }

    // Converts ASN.1 DER ECDSA signature into fixed-width IEEE P1363 (r || s).
    internal fun derToP1363(der: ByteArray, componentSize: Int): ByteArray {
        var offset = 0
        require(der[offset++].toInt() == 0x30) { "Invalid DER sequence." }
        offset += if (der[offset].toInt() and 0x80 != 0) 1 + (der[offset].toInt() and 0x7F) else 1

        require(der[offset++].toInt() == 0x02) { "Invalid DER integer r." }
        val rLen = der[offset++].toInt() and 0xFF
        val r = der.copyOfRange(offset, offset + rLen)
        offset += rLen

        require(der[offset++].toInt() == 0x02) { "Invalid DER integer s." }
        val sLen = der[offset++].toInt() and 0xFF
        val s = der.copyOfRange(offset, offset + sLen)

        val out = ByteArray(componentSize * 2)
        copyUnsignedFixed(r, out, 0, componentSize)
        copyUnsignedFixed(s, out, componentSize, componentSize)
        return out
    }

    private fun copyUnsignedFixed(src: ByteArray, dst: ByteArray, dstOffset: Int, width: Int) {
        var start = 0
        while (start < src.size - 1 && src[start].toInt() == 0) start++
        val len = src.size - start
        require(len <= width) { "ECDSA component exceeds expected width." }
        System.arraycopy(src, start, dst, dstOffset + (width - len), len)
    }

    // Converts fixed-width IEEE P1363 (r || s) into ASN.1 DER ECDSA signature.
    internal fun p1363ToDer(p1363: ByteArray): ByteArray {
        val half = p1363.size / 2
        val r = encodeDerInt(p1363.copyOfRange(0, half))
        val s = encodeDerInt(p1363.copyOfRange(half, p1363.size))
        val totalLen = r.size + s.size
        val out = ByteArray(2 + totalLen)
        out[0] = 0x30
        out[1] = totalLen.toByte()
        System.arraycopy(r, 0, out, 2, r.size)
        System.arraycopy(s, 0, out, 2 + r.size, s.size)
        return out
    }

    private fun encodeDerInt(raw: ByteArray): ByteArray {
        var start = 0
        while (start < raw.size - 1 && raw[start].toInt() == 0) start++
        val trimmed = raw.copyOfRange(start, raw.size)
        val needPad = (trimmed[0].toInt() and 0x80) != 0
        val len = trimmed.size + (if (needPad) 1 else 0)
        val out = ByteArray(2 + len)
        out[0] = 0x02
        out[1] = len.toByte()
        System.arraycopy(trimmed, 0, out, 2 + (if (needPad) 1 else 0), trimmed.size)
        return out
    }

    private fun escapeJson(s: String): String = buildString {
        for (ch in s) {
            when (ch) {
                '\\' -> append("\\\\")
                '"' -> append("\\\"")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                '\t' -> append("\\t")
                else -> append(ch)
            }
        }
    }

    internal fun encodePayloadJson(p: OfflineLicensePayload): String {
        val feats = p.features.joinToString(",") { "\"${escapeJson(it)}\"" }
        return """{"version":${p.version},"licenseId":"${escapeJson(p.licenseId)}","shopId":"${escapeJson(p.shopId)}","shopSlug":"${escapeJson(p.shopSlug)}","shopName":"${escapeJson(p.shopName)}","planCode":"${escapeJson(p.planCode)}","planName":"${escapeJson(p.planName)}","maxCounters":${p.maxCounters},"maxPrinters":${p.maxPrinters},"features":[$feats],"issuedAtMs":${p.issuedAtMs},"expiresAtMs":${p.expiresAtMs},"graceDays":${p.graceDays},"issuerKeyId":"${escapeJson(p.issuerKeyId)}"}"""
    }

    internal fun decodePayloadJson(json: String): OfflineLicensePayload? {
        fun str(key: String): String? =
            Regex(""""$key"\s*:\s*"((?:\\.|[^"\\])*)"""").find(json)?.groupValues?.get(1)
                ?.replace("\\\"", "\"")?.replace("\\\\", "\\")
                ?.replace("\\n", "\n")?.replace("\\r", "\r")?.replace("\\t", "\t")

        fun num(key: String): Long? =
            Regex(""""$key"\s*:\s*(-?\d+)""").find(json)?.groupValues?.get(1)?.toLongOrNull()

        val version = num("version")?.toInt() ?: return null
        val shopId = str("shopId") ?: return null
        val expiresAtMs = num("expiresAtMs") ?: return null
        if (version != 1 || shopId.isBlank() || expiresAtMs <= 0L) return null

        val featuresRaw = Regex(""""features"\s*:\s*\[([^\]]*)\]""").find(json)?.groupValues?.get(1) ?: ""
        val features = Regex(""""((?:\\.|[^"\\])*)"""").findAll(featuresRaw).map { it.groupValues[1] }.toList()

        return OfflineLicensePayload(
            version = version,
            licenseId = str("licenseId") ?: "",
            shopId = shopId,
            shopSlug = str("shopSlug") ?: "",
            shopName = str("shopName") ?: shopId,
            planCode = str("planCode") ?: "",
            planName = str("planName") ?: "",
            maxCounters = (num("maxCounters") ?: 1L).toInt(),
            maxPrinters = (num("maxPrinters") ?: 1L).toInt(),
            features = features,
            issuedAtMs = num("issuedAtMs") ?: 0L,
            expiresAtMs = expiresAtMs,
            graceDays = (num("graceDays") ?: 0L).toInt(),
            issuerKeyId = str("issuerKeyId") ?: "",
        )
    }
}
