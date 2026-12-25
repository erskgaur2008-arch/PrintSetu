package com.printsetu.core.network

import com.printsetu.core.common.AuditLogSummary
import com.printsetu.core.common.JobReceipt
import com.printsetu.core.common.PairedDeviceSummary
import com.printsetu.core.common.PriceRule
import com.printsetu.core.common.PrinterSummary
import com.printsetu.core.common.PublicShop
import com.printsetu.core.common.ShopCounter
import com.printsetu.core.common.ShopService
import com.printsetu.core.common.StaffJobSummary
import com.printsetu.core.common.UploadedDoc
import org.json.JSONArray
import org.json.JSONObject
import java.io.DataOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.UUID
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.X509TrustManager

data class PairResult(
    val deviceId: String,
    val shopId: String,
    val roleCode: String,
    val counterId: String?,
    val accessToken: String,
)

class ApiException(val statusCode: Int, val code: String, message: String) : IOException(message)

/**
 * Shared PrintSetu LocalService v1 API client.
 * Supports optional SHA-256 certificate pinning for offline paired Counter/Admin LAN HTTPS (ADR 0004).
 * Contains zero hardcoded secrets or permanent admin keys.
 */
class PrintSetuApiClient(
    private val baseUrl: String,
    private val pinnedCertSha256Hex: String? = null,
) {
    private val normalizedBase = baseUrl.trimEnd('/')

    private val pinnedSocketFactory: SSLSocketFactory? = pinnedCertSha256Hex
        ?.takeIf { it.isNotBlank() }
        ?.let { createPinnedSocketFactory(it.lowercase()) }

    fun fetchPublicShop(slug: String): PublicShop {
        val json = JSONObject(request("GET", "/api/v1/public/shops/${encode(slug)}", null, null))
        val counters = json.optJSONArray("counters").toList { o ->
            ShopCounter(o.getString("id"), o.getString("code"), o.getString("name"))
        }
        val services = json.optJSONArray("services").toList { o ->
            ShopService(o.getString("id"), o.getString("code"), o.getString("name"), o.optString("description"))
        }
        val rules = json.optJSONArray("priceRules").toList { o ->
            PriceRule(
                id = o.getString("id"),
                serviceCode = o.getString("serviceCode"),
                counterId = o.optString("counterId").ifBlank { null },
                paperSize = o.getString("paperSize"),
                isColour = o.getBoolean("isColour"),
                isDuplex = o.getBoolean("isDuplex"),
                unitPricePaise = o.getLong("unitPricePaise"),
                minChargePaise = o.getLong("minChargePaise"),
                currencyCode = o.getString("currencyCode"),
                ruleVersion = o.getInt("ruleVersion"),
            )
        }
        return PublicShop(
            id = json.getString("id"),
            slug = json.getString("slug"),
            name = json.getString("name"),
            address = json.optString("address"),
            phone = json.optString("phone"),
            whatsApp = json.optString("whatsApp"),
            currencyCode = json.optString("currencyCode", "INR"),
            counters = counters,
            services = services,
            priceRules = rules,
        )
    }

    fun uploadDocument(slug: String, fileName: String, contentType: String, bytes: ByteArray): UploadedDoc {
        val boundary = "----PrintSetu${UUID.randomUUID()}"
        val conn = openConnection("/api/v1/public/shops/${encode(slug)}/uploads", "POST")
        conn.doOutput = true
        conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
        DataOutputStream(conn.outputStream).use { out ->
            out.writeBytes("--$boundary\r\n")
            out.writeBytes("Content-Disposition: form-data; name=\"file\"; filename=\"${fileName.replace("\"", "_")}\"\r\n")
            out.writeBytes("Content-Type: $contentType\r\n\r\n")
            out.write(bytes)
            out.writeBytes("\r\n--$boundary--\r\n")
            out.flush()
        }
        val json = JSONObject(readResponse(conn))
        return UploadedDoc(
            documentId = json.getString("documentId"),
            fileName = json.getString("fileName"),
            contentType = json.getString("contentType"),
            sizeBytes = json.getLong("sizeBytes"),
            pageCount = json.getInt("pageCount"),
            uploadToken = json.getString("uploadToken"),
        )
    }

    fun createQuotedJob(
        slug: String,
        counterId: String?,
        idempotencyKey: String,
        doc: UploadedDoc,
        serviceCode: String,
        paperSize: String,
        colorMode: String,
        duplexMode: String,
        copies: Int,
        pageRange: String,
    ): JobReceipt {
        val item = JSONObject()
            .put("documentId", doc.documentId)
            .put("uploadToken", doc.uploadToken)
            .put("serviceCode", serviceCode)
            .put("paperSize", paperSize)
            .put("colorMode", colorMode)
            .put("orientation", "portrait")
            .put("duplexMode", duplexMode)
            .put("scalingMode", "fit")
            .put("copies", copies)
            .put("pageRange", pageRange.ifBlank { "all" })
        val body = JSONObject()
            .put("counterId", counterId ?: JSONObject.NULL)
            .put("idempotencyKey", idempotencyKey)
            .put("items", JSONArray().put(item))

        val json = JSONObject(request("POST", "/api/v1/public/shops/${encode(slug)}/jobs", body.toString(), null))
        return JobReceipt(
            jobId = json.getString("jobId"),
            jobNumber = json.getString("jobNumber"),
            status = json.getString("status"),
            quoteVersion = json.getInt("quoteVersion"),
            quotedAmountPaise = json.getLong("quotedAmountPaise"),
            currencyCode = json.getString("currencyCode"),
            statusToken = if (json.isNull("statusToken")) null else json.optString("statusToken").ifBlank { null },
        )
    }

    fun acceptQuote(jobId: String, statusToken: String, expectedVersion: Int, expectedTotalPaise: Long): String {
        val body = JSONObject()
            .put("expectedQuoteVersion", expectedVersion)
            .put("expectedTotalPaise", expectedTotalPaise)
        val json = JSONObject(
            request(
                "POST",
                "/api/v1/public/jobs/${encode(jobId)}/accept",
                body.toString(),
                headers = mapOf("X-Job-Token" to statusToken),
            ),
        )
        return json.getString("status")
    }

    fun fetchJobStatus(jobId: String, statusToken: String): String {
        val json = JSONObject(
            request(
                "GET",
                "/api/v1/public/jobs/${encode(jobId)}",
                null,
                headers = mapOf("X-Job-Token" to statusToken),
            ),
        )
        return json.getString("status")
    }

    fun pairDevice(pairingCode: String, deviceName: String): PairResult {
        val body = JSONObject()
            .put("pairingCode", pairingCode.trim().uppercase())
            .put("deviceName", deviceName.trim())
            .put("certFingerprintSha256", pinnedCertSha256Hex ?: "")
        val json = JSONObject(request("POST", "/api/v1/auth/pair", body.toString(), null))
        return PairResult(
            deviceId = json.getString("deviceId"),
            shopId = json.getString("shopId"),
            roleCode = json.getString("roleCode"),
            counterId = if (json.isNull("counterId")) null else json.optString("counterId").ifBlank { null },
            accessToken = json.getString("accessToken"),
        )
    }

    fun listStaffJobs(bearerToken: String): List<StaffJobSummary> =
        JSONArray(request("GET", "/api/v1/staff/jobs", null, authHeader(bearerToken))).toList { o ->
            StaffJobSummary(
                jobId = o.getString("jobId"),
                jobNumber = o.getString("jobNumber"),
                status = o.getString("status"),
                sourceChannel = o.getString("sourceChannel"),
                counterId = if (o.isNull("counterId")) null else o.optString("counterId").ifBlank { null },
                isHoldEnabled = o.optBoolean("isHoldEnabled"),
                quotedAmountPaise = o.getLong("quotedAmountPaise"),
                currencyCode = o.getString("currencyCode"),
                paymentStatus = o.getString("paymentStatus"),
            )
        }

    fun listPrinters(bearerToken: String): List<PrinterSummary> =
        JSONArray(request("GET", "/api/v1/staff/printers", null, authHeader(bearerToken))).toList { o ->
            PrinterSummary(
                systemName = o.getString("systemName"),
                displayName = o.getString("displayName"),
                isColourCapable = o.optBoolean("isColourCapable"),
                supportsDuplex = o.optBoolean("supportsDuplex"),
                availability = o.optString("availability", "Unknown"),
                statusText = o.optString("statusText"),
                consumablesStatus = o.optString("consumablesStatus", "unavailable"),
                queueLength = o.optInt("queueLength"),
            )
        }

    fun dispatchNextJob(bearerToken: String, explicitPrinterName: String? = null): String {
        val body = JSONObject().put("explicitPrinterName", explicitPrinterName ?: JSONObject.NULL)
        return request("POST", "/api/v1/staff/jobs/dispatch", body.toString(), authHeader(bearerToken))
    }

    fun confirmComplete(bearerToken: String, jobId: String, note: String = "Printed and verified."): String {
        val body = JSONObject().put("note", note)
        return request("POST", "/api/v1/staff/jobs/${encode(jobId)}/complete", body.toString(), authHeader(bearerToken))
    }

    fun cancelJob(bearerToken: String, jobId: String, reason: String): String {
        val body = JSONObject().put("reason", reason)
        return request("POST", "/api/v1/staff/jobs/${encode(jobId)}/cancel", body.toString(), authHeader(bearerToken))
    }

    fun listDevices(bearerToken: String): List<PairedDeviceSummary> =
        JSONArray(request("GET", "/api/v1/staff/devices", null, authHeader(bearerToken))).toList { o ->
            PairedDeviceSummary(
                id = o.getString("id"),
                deviceName = o.getString("deviceName"),
                roleCode = o.getString("roleCode"),
                counterId = if (o.isNull("counterId")) null else o.optString("counterId").ifBlank { null },
                revokedAtMs = if (o.isNull("revokedAtMs")) null else o.optLong("revokedAtMs"),
            )
        }

    fun revokeDevice(bearerToken: String, deviceId: String) {
        request("POST", "/api/v1/staff/devices/${encode(deviceId)}/revoke", "{}", authHeader(bearerToken))
    }

    fun listAudit(bearerToken: String, take: Int = 50): List<AuditLogSummary> =
        JSONArray(request("GET", "/api/v1/staff/audit?take=$take", null, authHeader(bearerToken))).toList { o ->
            AuditLogSummary(
                id = o.getLong("id"),
                action = o.getString("action"),
                actorId = o.getString("actorId"),
                targetType = o.getString("targetType"),
                targetId = o.getString("targetId"),
                occurredAtMs = o.getLong("occurredAtMs"),
            )
        }

    fun runRetentionSweep(bearerToken: String): String =
        request("POST", "/api/v1/staff/retention/sweep", "{}", authHeader(bearerToken))

    private fun authHeader(token: String) = mapOf("Authorization" to "Bearer $token")

    private fun request(method: String, path: String, body: String?, headers: Map<String, String>?): String {
        val conn = openConnection(path, method)
        conn.setRequestProperty("Accept", "application/json")
        headers?.forEach { (k, v) -> conn.setRequestProperty(k, v) }
        if (body != null) {
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json")
            conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
        }
        return readResponse(conn)
    }

    private fun openConnection(path: String, method: String): HttpURLConnection {
        val url = URI.create("$normalizedBase$path").toURL()
        val conn = url.openConnection() as HttpURLConnection
        if (conn is HttpsURLConnection && pinnedSocketFactory != null) {
            conn.sslSocketFactory = pinnedSocketFactory
        }
        conn.requestMethod = method
        conn.connectTimeout = 10_000
        conn.readTimeout = 20_000
        return conn
    }

    private fun readResponse(conn: HttpURLConnection): String {
        val status = conn.responseCode
        val stream = if (status in 200..299) conn.inputStream else conn.errorStream
        val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
        if (status !in 200..299) {
            val (code, msg) = try {
                val obj = JSONObject(text)
                Pair(obj.optString("code", "request_failed"), obj.optString("message", "HTTP $status"))
            } catch (_: Exception) {
                Pair("request_failed", "HTTP $status")
            }
            throw ApiException(status, code, msg)
        }
        return text
    }

    private fun encode(s: String): String = java.net.URLEncoder.encode(s, "UTF-8")

    private fun createPinnedSocketFactory(expectedSha256Hex: String): SSLSocketFactory {
        val trustManager = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = Unit
            override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
                val leaf = chain.firstOrNull() ?: throw CertificateException("Empty certificate chain.")
                val digest = MessageDigest.getInstance("SHA-256").digest(leaf.encoded)
                val actualHex = digest.joinToString("") { "%02x".format(it) }
                if (!actualHex.equals(expectedSha256Hex, ignoreCase = true)) {
                    throw CertificateException("Server certificate fingerprint does not match paired shop pin.")
                }
            }
            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }
        return SSLContext.getInstance("TLS").apply {
            init(null, arrayOf(trustManager), SecureRandom())
        }.socketFactory
    }

    private fun <T> JSONArray?.toList(mapper: (JSONObject) -> T): List<T> {
        if (this == null) return emptyList()
        return (0 until length()).map { mapper(getJSONObject(it)) }
    }
}
