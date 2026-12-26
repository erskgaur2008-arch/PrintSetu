package com.printsetu.superadmin

import com.printsetu.core.common.SuperAdminCalculator
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

data class CloudShopStatusResult(
    val shopId: String,
    val slug: String,
    val status: String,
    val planCode: String,
    val expiresAtIso: String,
    val graceDays: Int,
    val daysRemaining: Long,
    val maxCounters: Int,
    val maxPrinters: Int,
    val checkedAtIso: String,
)

/**
 * Lightweight HTTPS client for the PrintSetu Cloud Admin backend.
 * Zero external dependencies — enforces HTTPS-only URLs via SuperAdminCalculator.
 */
object CloudStatusClient {
    fun checkHealth(cloudBaseUrl: String): String {
        val base = SuperAdminCalculator.validateHttpsCloudUrl(cloudBaseUrl)
        val body = getJson("$base/api/health")
        val status = body.optString("status", "unknown")
        val svc = body.optString("service", "printsetu-cloud")
        return "$svc: $status"
    }

    fun fetchShopStatus(cloudBaseUrl: String, shopIdOrSlug: String): CloudShopStatusResult {
        val url = SuperAdminCalculator.buildCloudStatusUrl(cloudBaseUrl, shopIdOrSlug)
        val o = getJson(url)
        return CloudShopStatusResult(
            shopId = o.getString("shopId"),
            slug = o.optString("slug", ""),
            status = o.optString("status", "unknown"),
            planCode = o.optString("planCode", "basic"),
            expiresAtIso = o.optString("expiresAtIso", ""),
            graceDays = o.optInt("graceDays", 5),
            daysRemaining = o.optLong("daysRemaining", 0L),
            maxCounters = o.optInt("maxCounters", 1),
            maxPrinters = o.optInt("maxPrinters", 3),
            checkedAtIso = o.optString("checkedAtIso", ""),
        )
    }

    private fun getJson(urlString: String): JSONObject {
        val conn = (URL(urlString).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 10_000
            readTimeout = 10_000
            setRequestProperty("Accept", "application/json")
        }
        try {
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader()?.use { it.readText() } ?: ""
            if (code !in 200..299) {
                val errMsg = runCatching { JSONObject(text).optString("error", "") }.getOrDefault("")
                throw IllegalStateException(errMsg.ifBlank { "HTTP $code from cloud server." })
            }
            return JSONObject(text)
        } finally {
            conn.disconnect()
        }
    }
}
