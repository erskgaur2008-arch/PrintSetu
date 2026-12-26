package com.printsetu.superadmin

import com.printsetu.core.common.ManagedShopDto
import com.printsetu.core.common.SubscriptionPlanDto
import com.printsetu.core.common.SuperAdminCalculator
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

class CloudUnauthorizedException(message: String) : IllegalStateException(message)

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

data class CloudSyncStateResult(
    val shops: List<ManagedShopDto>,
    val plans: List<SubscriptionPlanDto>,
    val syncedAtIso: String,
)

data class CloudPairResult(
    val deviceToken: String,
    val deviceId: String,
    val deviceName: String,
    val ownerEmail: String,
    val shops: List<ManagedShopDto>,
    val plans: List<SubscriptionPlanDto>,
    val syncedAtIso: String,
)

/**
 * Lightweight HTTPS client for the PrintSetu Cloud Admin backend.
 * Zero external dependencies — enforces HTTPS-only URLs via SuperAdminCalculator.
 */
object CloudStatusClient {
    fun checkHealth(cloudBaseUrl: String): String {
        val base = SuperAdminCalculator.validateHttpsCloudUrl(cloudBaseUrl)
        val body = requestJson("GET", "$base/api/health")
        val status = body.optString("status", "unknown")
        val svc = body.optString("service", "printsetu-cloud")
        return "$svc: $status"
    }

    fun fetchShopStatus(cloudBaseUrl: String, shopIdOrSlug: String): CloudShopStatusResult {
        val url = SuperAdminCalculator.buildCloudStatusUrl(cloudBaseUrl, shopIdOrSlug)
        val o = requestJson("GET", url)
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

    fun pairDevice(cloudBaseUrl: String, pairingCode: String, deviceName: String): CloudPairResult {
        val base = SuperAdminCalculator.validateHttpsCloudUrl(cloudBaseUrl)
        val body = JSONObject().apply {
            put("code", SuperAdminCalculator.normalizePairingCode(pairingCode))
            put("deviceName", deviceName.trim().take(80).ifBlank { "Android Phone" })
        }
        val res = requestJson("POST", "$base/api/v1/admin/mobile/pair", body = body)
        return CloudPairResult(
            deviceToken = res.getString("deviceToken"),
            deviceId = res.getString("deviceId"),
            deviceName = res.optString("deviceName", "Android Phone"),
            ownerEmail = res.optString("ownerEmail", ""),
            shops = res.optJSONArray("shops")?.let { parseShopsArray(it) } ?: emptyList(),
            plans = res.optJSONArray("plans")?.let { parsePlansArray(it) } ?: emptyList(),
            syncedAtIso = res.optString("syncedAtIso", ""),
        )
    }

    fun fetchState(cloudBaseUrl: String, deviceToken: String): CloudSyncStateResult {
        val base = SuperAdminCalculator.validateHttpsCloudUrl(cloudBaseUrl)
        val res = requestJson("GET", "$base/api/v1/admin/mobile/state", bearerToken = deviceToken)
        return CloudSyncStateResult(
            shops = res.optJSONArray("shops")?.let { parseShopsArray(it) } ?: emptyList(),
            plans = res.optJSONArray("plans")?.let { parsePlansArray(it) } ?: emptyList(),
            syncedAtIso = res.optString("syncedAtIso", ""),
        )
    }

    fun createShop(cloudBaseUrl: String, deviceToken: String, shop: ManagedShopDto): ManagedShopDto {
        val base = SuperAdminCalculator.validateHttpsCloudUrl(cloudBaseUrl)
        val res = requestJson("POST", "$base/api/v1/admin/shops", bearerToken = deviceToken, body = shopToJson(shop))
        return parseShopObject(res.getJSONObject("shop"))
    }

    fun updateShop(cloudBaseUrl: String, deviceToken: String, shop: ManagedShopDto): ManagedShopDto {
        val base = SuperAdminCalculator.validateHttpsCloudUrl(cloudBaseUrl)
        val encodedId = URLEncoder.encode(shop.id, "UTF-8")
        val res = requestJson("PUT", "$base/api/v1/admin/shops/$encodedId", bearerToken = deviceToken, body = shopToJson(shop))
        return parseShopObject(res.getJSONObject("shop"))
    }

    fun extendShop(cloudBaseUrl: String, deviceToken: String, shopId: String, days: Long): ManagedShopDto {
        val base = SuperAdminCalculator.validateHttpsCloudUrl(cloudBaseUrl)
        val encodedId = URLEncoder.encode(shopId, "UTF-8")
        val body = JSONObject().apply { put("days", days) }
        val res = requestJson("POST", "$base/api/v1/admin/shops/$encodedId/extend", bearerToken = deviceToken, body = body)
        return parseShopObject(res.getJSONObject("shop"))
    }

    fun setShopSuspended(cloudBaseUrl: String, deviceToken: String, shopId: String, suspended: Boolean): ManagedShopDto {
        val base = SuperAdminCalculator.validateHttpsCloudUrl(cloudBaseUrl)
        val encodedId = URLEncoder.encode(shopId, "UTF-8")
        val body = JSONObject().apply { put("suspended", suspended) }
        val res = requestJson("POST", "$base/api/v1/admin/shops/$encodedId/suspend", bearerToken = deviceToken, body = body)
        return parseShopObject(res.getJSONObject("shop"))
    }

    fun recordLicense(
        cloudBaseUrl: String,
        deviceToken: String,
        shopId: String,
        licenseId: String,
        token: String,
    ): ManagedShopDto {
        val base = SuperAdminCalculator.validateHttpsCloudUrl(cloudBaseUrl)
        val encodedId = URLEncoder.encode(shopId, "UTF-8")
        val body = JSONObject().apply {
            put("licenseId", licenseId)
            put("token", token)
        }
        val res = requestJson("POST", "$base/api/v1/admin/shops/$encodedId/license", bearerToken = deviceToken, body = body)
        return parseShopObject(res.getJSONObject("shop"))
    }

    fun deleteShop(cloudBaseUrl: String, deviceToken: String, shopId: String) {
        val base = SuperAdminCalculator.validateHttpsCloudUrl(cloudBaseUrl)
        val encodedId = URLEncoder.encode(shopId, "UTF-8")
        requestJson("DELETE", "$base/api/v1/admin/shops/$encodedId", bearerToken = deviceToken)
    }

    fun unlinkDevice(cloudBaseUrl: String, deviceToken: String) {
        val base = SuperAdminCalculator.validateHttpsCloudUrl(cloudBaseUrl)
        requestJson("POST", "$base/api/v1/admin/mobile/unlink", bearerToken = deviceToken)
    }

    internal fun shopToJson(s: ManagedShopDto): JSONObject = JSONObject().apply {
        put("id", s.id)
        put("slug", s.slug)
        put("name", s.name)
        put("ownerName", s.ownerName)
        put("phone", s.phone)
        put("email", s.email)
        put("city", s.city)
        put("planCode", s.planCode)
        put("startedAtIso", s.startedAtIso)
        put("expiresAtIso", s.expiresAtIso)
        put("graceDays", s.graceDays)
        put("maxCounters", s.maxCounters)
        put("maxPrinters", s.maxPrinters)
        put("suspended", s.suspended)
        put("notes", s.notes)
        s.lastLicenseId?.let { put("lastLicenseId", it) }
        s.lastLicenseToken?.let { put("lastLicenseToken", it) }
    }

    internal fun parseShopsArray(arr: JSONArray): List<ManagedShopDto> {
        val out = ArrayList<ManagedShopDto>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val parsed = parseShopObject(o)
            if (parsed.name.isNotBlank()) out.add(parsed)
        }
        return out
    }

    internal fun parseShopObject(o: JSONObject): ManagedShopDto {
        val name = o.optString("name", "").trim()
        val id = o.optString("id", "").ifBlank { SuperAdminCalculator.slugify(name) }
        return ManagedShopDto(
            id = id,
            slug = o.optString("slug", "").ifBlank { SuperAdminCalculator.slugify(name) },
            name = name,
            ownerName = o.optString("ownerName", ""),
            phone = o.optString("phone", ""),
            email = o.optString("email", ""),
            city = o.optString("city", ""),
            planCode = o.optString("planCode", "pro"),
            startedAtIso = o.optString("startedAtIso", SuperAdminCalculator.todayIso()),
            expiresAtIso = o.optString("expiresAtIso", SuperAdminCalculator.addDaysIso(SuperAdminCalculator.todayIso(), 30)),
            graceDays = o.optInt("graceDays", 7),
            maxCounters = o.optInt("maxCounters", 1),
            maxPrinters = o.optInt("maxPrinters", 3),
            suspended = o.optBoolean("suspended", false),
            notes = o.optString("notes", ""),
            lastLicenseId = o.optString("lastLicenseId", "").ifBlank { null },
            lastLicenseToken = o.optString("lastLicenseToken", "").ifBlank { null },
            lastCloudCheckIso = o.optString("updatedAt", "").ifBlank { null },
        )
    }

    internal fun parsePlansArray(arr: JSONArray): List<SubscriptionPlanDto> {
        val out = ArrayList<SubscriptionPlanDto>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val code = o.optString("code", "").trim()
            if (code.isEmpty()) continue
            val featsArr = o.optJSONArray("features")
            val feats = mutableListOf<String>()
            if (featsArr != null) {
                for (j in 0 until featsArr.length()) {
                    featsArr.optString(j)?.takeIf { it.isNotBlank() }?.let { feats.add(it) }
                }
            }
            out.add(
                SubscriptionPlanDto(
                    code = code,
                    name = o.optString("name", code),
                    priceMonthlyInr = o.optInt("priceMonthlyInr", 0),
                    durationDays = o.optInt("durationDays", 30),
                    graceDays = o.optInt("graceDays", 5),
                    maxCounters = o.optInt("maxCounters", 1),
                    maxPrinters = o.optInt("maxPrinters", 3),
                    features = feats,
                    description = o.optString("description", ""),
                ),
            )
        }
        return out
    }

    private fun requestJson(
        method: String,
        urlString: String,
        bearerToken: String? = null,
        body: JSONObject? = null,
    ): JSONObject {
        val conn = (URL(urlString).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            instanceFollowRedirects = false
            connectTimeout = 12_000
            readTimeout = 12_000
            setRequestProperty("Accept", "application/json")
            if (!bearerToken.isNullOrBlank()) {
                setRequestProperty("Authorization", "Bearer $bearerToken")
            }
            if (body != null) {
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
            }
        }
        try {
            if (body != null) {
                OutputStreamWriter(conn.outputStream, StandardCharsets.UTF_8).use { writer ->
                    writer.write(body.toString())
                    writer.flush()
                }
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(StandardCharsets.UTF_8)?.use { it.readText() } ?: ""
            if (code == 401 && !bearerToken.isNullOrBlank()) {
                val errMsg = runCatching { JSONObject(text).optString("error", "") }.getOrDefault("")
                throw CloudUnauthorizedException(errMsg.ifBlank { "Phone disconnected or revoked. Re-pair from Web Console." })
            }
            if (code !in 200..299) {
                val errMsg = runCatching { JSONObject(text).optString("error", "") }.getOrDefault("")
                throw IllegalStateException(errMsg.ifBlank { "HTTP $code from cloud server." })
            }
            return if (text.isBlank()) JSONObject() else JSONObject(text)
        } finally {
            conn.disconnect()
        }
    }
}
