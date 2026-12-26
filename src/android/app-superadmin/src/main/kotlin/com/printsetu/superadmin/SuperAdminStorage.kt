package com.printsetu.superadmin

import android.content.Context
import com.printsetu.core.common.DEFAULT_SUBSCRIPTION_PLANS
import com.printsetu.core.common.DEFAULT_SUPER_ADMIN_CLOUD_URL
import com.printsetu.core.common.ManagedShopDto
import com.printsetu.core.common.SubscriptionPlanDto
import com.printsetu.core.common.SuperAdminCalculator
import com.printsetu.core.common.SuperAdminKeyBundle
import org.json.JSONArray
import org.json.JSONObject

data class PairedSuperAdminDevice(
    val deviceToken: String,
    val deviceId: String,
    val deviceName: String,
    val ownerEmail: String,
    val lastSyncedAtIso: String,
)

/**
 * Local SharedPreferences persistence for the Super Admin Android app.
 * Private ECDSA signing keys and paired device tokens stay strictly on-device and are never included in shop backups.
 */
class SuperAdminStorage(context: Context) {
    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun loadCloudUrl(): String =
        prefs.getString(KEY_CLOUD_URL, DEFAULT_SUPER_ADMIN_CLOUD_URL) ?: DEFAULT_SUPER_ADMIN_CLOUD_URL

    fun saveCloudUrl(url: String) {
        prefs.edit().putString(KEY_CLOUD_URL, SuperAdminCalculator.validateHttpsCloudUrl(url)).apply()
    }

    fun loadShops(): List<ManagedShopDto> {
        val raw = prefs.getString(KEY_SHOPS, null) ?: return emptyList()
        return runCatching { parseShopsJson(JSONArray(raw)) }.getOrDefault(emptyList())
    }

    fun saveShops(shops: List<ManagedShopDto>) {
        prefs.edit().putString(KEY_SHOPS, serializeShopsJson(shops).toString()).apply()
    }

    fun loadPlans(): List<SubscriptionPlanDto> {
        val raw = prefs.getString(KEY_PLANS, null) ?: return DEFAULT_SUBSCRIPTION_PLANS
        return runCatching { parsePlansJson(JSONArray(raw)) }
            .getOrDefault(DEFAULT_SUBSCRIPTION_PLANS)
            .ifEmpty { DEFAULT_SUBSCRIPTION_PLANS }
    }

    fun savePlans(plans: List<SubscriptionPlanDto>) {
        val arr = JSONArray()
        plans.forEach { p ->
            arr.put(
                JSONObject().apply {
                    put("code", p.code)
                    put("name", p.name)
                    put("priceMonthlyInr", p.priceMonthlyInr)
                    put("durationDays", p.durationDays)
                    put("graceDays", p.graceDays)
                    put("maxCounters", p.maxCounters)
                    put("maxPrinters", p.maxPrinters)
                    put("features", JSONArray(p.features))
                    put("description", p.description)
                },
            )
        }
        prefs.edit().putString(KEY_PLANS, arr.toString()).apply()
    }

    fun loadKeyBundle(): SuperAdminKeyBundle? {
        val raw = prefs.getString(KEY_SIGNING_BUNDLE, null) ?: return null
        return runCatching {
            val obj = JSONObject(raw)
            SuperAdminKeyBundle(
                keyId = obj.getString("keyId"),
                publicKeySpkiBase64 = obj.getString("publicKeySpkiBase64"),
                privateKeyPkcs8Base64 = obj.getString("privateKeyPkcs8Base64"),
                createdAtIso = obj.optString("createdAtIso", ""),
            )
        }.getOrNull()
    }

    fun saveKeyBundle(bundle: SuperAdminKeyBundle) {
        val obj = JSONObject().apply {
            put("keyId", bundle.keyId)
            put("publicKeySpkiBase64", bundle.publicKeySpkiBase64)
            put("privateKeyPkcs8Base64", bundle.privateKeyPkcs8Base64)
            put("createdAtIso", bundle.createdAtIso)
        }
        prefs.edit().putString(KEY_SIGNING_BUNDLE, obj.toString()).apply()
    }

    fun exportBackupJson(shops: List<ManagedShopDto>, plans: List<SubscriptionPlanDto>): String {
        val plansArr = JSONArray()
        plans.forEach { p ->
            plansArr.put(
                JSONObject().apply {
                    put("code", p.code)
                    put("name", p.name)
                    put("priceMonthlyInr", p.priceMonthlyInr)
                    put("durationDays", p.durationDays)
                    put("graceDays", p.graceDays)
                    put("maxCounters", p.maxCounters)
                    put("maxPrinters", p.maxPrinters)
                    put("features", JSONArray(p.features))
                    put("description", p.description)
                },
            )
        }
        return JSONObject().apply {
            put("version", 1)
            put("exportedAtIso", java.time.Instant.now().toString())
            put("plans", plansArr)
            put("shops", serializeShopsJson(shops))
        }.toString(2)
    }

    fun importBackupJson(jsonText: String): Pair<List<ManagedShopDto>, List<SubscriptionPlanDto>> {
        val root = JSONObject(jsonText)
        val shops = root.optJSONArray("shops")?.let { parseShopsJson(it) } ?: emptyList()
        val plans = root.optJSONArray("plans")?.let { parsePlansJson(it) }?.ifEmpty { null }
            ?: DEFAULT_SUBSCRIPTION_PLANS
        saveShops(shops)
        savePlans(plans)
        return Pair(shops, plans)
    }

    private fun serializeShopsJson(shops: List<ManagedShopDto>): JSONArray {
        val arr = JSONArray()
        shops.forEach { s ->
            arr.put(
                JSONObject().apply {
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
                    s.lastCloudCheckIso?.let { put("lastCloudCheckIso", it) }
                },
            )
        }
        return arr
    }

    private fun parseShopsJson(arr: JSONArray): List<ManagedShopDto> {
        val out = ArrayList<ManagedShopDto>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val name = o.optString("name", "").trim()
            if (name.isEmpty()) continue
            val id = o.optString("id", "").ifBlank { "shop-${i + 1}" }
            out.add(
                ManagedShopDto(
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
                    lastCloudCheckIso = o.optString("lastCloudCheckIso", "").ifBlank { null },
                ),
            )
        }
        return out
    }

    private fun parsePlansJson(arr: JSONArray): List<SubscriptionPlanDto> {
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

    fun loadPairedDevice(): PairedSuperAdminDevice? {
        val raw = prefs.getString(KEY_PAIRED_DEVICE, null) ?: return null
        return runCatching {
            val obj = JSONObject(raw)
            val token = obj.optString("deviceToken", "").trim()
            if (token.isBlank()) return null
            PairedSuperAdminDevice(
                deviceToken = token,
                deviceId = obj.optString("deviceId", ""),
                deviceName = obj.optString("deviceName", "Android Phone"),
                ownerEmail = obj.optString("ownerEmail", ""),
                lastSyncedAtIso = obj.optString("lastSyncedAtIso", ""),
            )
        }.getOrNull()
    }

    fun savePairedDevice(device: PairedSuperAdminDevice) {
        val obj = JSONObject().apply {
            put("deviceToken", device.deviceToken)
            put("deviceId", device.deviceId)
            put("deviceName", device.deviceName)
            put("ownerEmail", device.ownerEmail)
            put("lastSyncedAtIso", device.lastSyncedAtIso)
        }
        prefs.edit().putString(KEY_PAIRED_DEVICE, obj.toString()).apply()
    }

    fun updateLastSyncedAt(iso: String) {
        val current = loadPairedDevice() ?: return
        savePairedDevice(current.copy(lastSyncedAtIso = iso))
    }

    fun clearPairedDevice() {
        prefs.edit().remove(KEY_PAIRED_DEVICE).apply()
    }

    companion object {
        private const val PREFS_NAME = "printsetu_super_admin_prefs"
        private const val KEY_CLOUD_URL = "cloud_url"
        private const val KEY_SHOPS = "shops_json"
        private const val KEY_PLANS = "plans_json"
        private const val KEY_SIGNING_BUNDLE = "signing_key_bundle"
        private const val KEY_PAIRED_DEVICE = "paired_device_token"
    }
}
