package com.printsetu.superadmin

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.printsetu.core.common.DEFAULT_SUBSCRIPTION_PLANS
import com.printsetu.core.common.ManagedShopDto
import com.printsetu.core.common.OfflineLicensePayload
import com.printsetu.core.common.ShopEffectiveStatus
import com.printsetu.core.common.SubscriptionLicenseSigner
import com.printsetu.core.common.SubscriptionPlanDto
import com.printsetu.core.common.SuperAdminCalculator
import com.printsetu.core.common.SuperAdminKeyBundle
import com.printsetu.core.designsystem.PrintSetuColors
import com.printsetu.core.designsystem.PrintSetuSheet
import com.printsetu.core.designsystem.PrintSetuTheme
import com.printsetu.core.designsystem.StatusPill
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.NumberFormat
import java.util.Locale
import java.util.UUID

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val storage = SuperAdminStorage(applicationContext)
        setContent {
            PrintSetuTheme {
                SuperAdminScreen(storage = storage)
            }
        }
    }
}

private fun formatInr(amount: Int): String =
    NumberFormat.getCurrencyInstance(Locale("en", "IN")).apply { maximumFractionDigits = 0 }.format(amount)

private fun copyToClipboard(context: Context, label: String, text: String) {
    val cb = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    cb.setPrimaryClip(ClipData.newPlainText(label, text))
}

private fun shareText(context: Context, subject: String, body: String) {
    val intent = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_SUBJECT, subject)
        putExtra(Intent.EXTRA_TEXT, body)
    }
    context.startActivity(Intent.createChooser(intent, subject))
}

private fun openInBrowser(context: Context, url: String) {
    val safeUrl = SuperAdminCalculator.validateHttpsCloudUrl(url)
    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(safeUrl)))
}

@Composable
private fun SuperAdminScreen(storage: SuperAdminStorage) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var selectedTab by remember { mutableIntStateOf(0) }
    var shops by remember { mutableStateOf(storage.loadShops()) }
    var plans by remember { mutableStateOf(storage.loadPlans()) }
    var cloudUrl by remember { mutableStateOf(storage.loadCloudUrl()) }
    var keyBundle by remember { mutableStateOf(storage.loadKeyBundle()) }
    var pairedDevice by remember { mutableStateOf(storage.loadPairedDevice()) }

    var searchQuery by remember { mutableStateOf("") }
    var filterMode by remember { mutableStateOf("all") }
    var bannerMsg by remember { mutableStateOf<Pair<Boolean, String>?>(null) } // isError to msg
    var busy by remember { mutableStateOf(false) }

    // Pairing form state
    var pairingCodeInput by remember { mutableStateOf("") }
    var phoneNameInput by remember {
        mutableStateOf(
            listOfNotNull(Build.MANUFACTURER?.trim()?.takeIf { it.isNotBlank() }, Build.MODEL?.trim()?.takeIf { it.isNotBlank() })
                .joinToString(" ")
                .ifBlank { "Android Phone" }
                .take(80),
        )
    }

    // Shop editor dialog state
    var showEditor by remember { mutableStateOf(false) }
    var editingShop by remember { mutableStateOf<ManagedShopDto?>(null) }

    // License verifier state
    var verifyInput by remember { mutableStateOf("") }
    var verifyResult by remember { mutableStateOf<String?>(null) }

    // Backup import state
    var backupJsonInput by remember { mutableStateOf("") }

    fun persistShops(next: List<ManagedShopDto>) {
        shops = next
        storage.saveShops(next)
    }

    fun persistPlans(next: List<SubscriptionPlanDto>) {
        val safe = next.ifEmpty { DEFAULT_SUBSCRIPTION_PLANS }
        plans = safe
        storage.savePlans(safe)
    }

    fun handleUnauthorized(ex: CloudUnauthorizedException) {
        storage.clearPairedDevice()
        pairedDevice = null
        bannerMsg = true to (ex.message ?: "Phone disconnected. Re-pair from the Web Console.")
    }

    suspend fun syncWithCloud(silent: Boolean) {
        val device = pairedDevice ?: return
        if (!silent) busy = true
        try {
            val state = withContext(Dispatchers.IO) {
                CloudStatusClient.fetchState(cloudUrl, device.deviceToken)
            }
            persistShops(state.shops)
            if (state.plans.isNotEmpty()) persistPlans(state.plans)
            val syncedAt = state.syncedAtIso.ifBlank { java.time.Instant.now().toString() }
            storage.updateLastSyncedAt(syncedAt)
            pairedDevice = device.copy(lastSyncedAtIso = syncedAt)
            if (!silent) {
                bannerMsg = false to "Synced ${state.shops.size} shop(s) from Cloud."
            }
        } catch (ex: CloudUnauthorizedException) {
            handleUnauthorized(ex)
        } catch (ex: Exception) {
            if (!silent) {
                bannerMsg = true to (ex.message ?: "Could not sync from Cloud.")
            }
        } finally {
            if (!silent) busy = false
        }
    }

    LaunchedEffect(Unit) {
        if (pairedDevice != null) {
            syncWithCloud(silent = true)
        }
    }

    fun ensureKey(): SuperAdminKeyBundle {
        keyBundle?.let { return it }
        val generated = SubscriptionLicenseSigner.generateKeyBundle()
        storage.saveKeyBundle(generated)
        keyBundle = generated
        return generated
    }

    val planMap = remember(plans) { plans.associateBy { it.code } }
    val stats = remember(shops, plans) { SuperAdminCalculator.computeStats(shops, plans) }

    val visibleShops = remember(shops, searchQuery, filterMode) {
        val q = searchQuery.trim().lowercase()
        shops.filter { s ->
            val st = SuperAdminCalculator.getShopStatus(s)
            val passFilter = when (filterMode) {
                "active" -> st == ShopEffectiveStatus.ACTIVE
                "expiring" -> st == ShopEffectiveStatus.EXPIRING_SOON
                "issues" -> st == ShopEffectiveStatus.GRACE_PERIOD || st == ShopEffectiveStatus.EXPIRED || st == ShopEffectiveStatus.SUSPENDED
                else -> true
            }
            val passQuery = q.isEmpty() ||
                s.name.lowercase().contains(q) ||
                s.ownerName.lowercase().contains(q) ||
                s.city.lowercase().contains(q) ||
                s.phone.lowercase().contains(q) ||
                s.slug.lowercase().contains(q)
            passFilter && passQuery
        }.sortedBy { it.expiresAtIso }
    }

    Scaffold { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            // Top bar
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        "PrintMantra Super Admin",
                        style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        if (pairedDevice != null) {
                            val ts = SuperAdminCalculator.formatIstTimestamp(pairedDevice?.lastSyncedAtIso.orEmpty())
                            if (ts.isNotBlank()) "Cloud synced • $ts IST" else "Cloud synced"
                        } else {
                            "Local only • Pair in Cloud tab to sync"
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = if (pairedDevice != null) PrintSetuColors.Accent else PrintSetuColors.InkSecondary,
                    )
                }
                OutlinedButton(
                    onClick = {
                        runCatching { openInBrowser(context, cloudUrl) }
                            .onFailure { bannerMsg = true to (it.message ?: "Could not open browser.") }
                    },
                ) {
                    Text("Cloud Login")
                }
            }

            TabRow(selectedTabIndex = selectedTab) {
                Tab(selected = selectedTab == 0, onClick = { selectedTab = 0 }, text = { Text("Shops (${shops.size})") })
                Tab(selected = selectedTab == 1, onClick = { selectedTab = 1 }, text = { Text("Keys") })
                Tab(selected = selectedTab == 2, onClick = { selectedTab = 2 }, text = { Text("Cloud") })
            }

            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                bannerMsg?.let { (isErr, text) ->
                    PrintSetuSheet {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            StatusPill(if (isErr) "Error" else "Saved", isError = isErr)
                            TextButton(onClick = { bannerMsg = null }) { Text("Dismiss") }
                        }
                        Text(text, color = if (isErr) PrintSetuColors.Danger else PrintSetuColors.Ink)
                    }
                }

                when (selectedTab) {
                    0 -> ShopsTab(
                        stats = stats,
                        shops = visibleShops,
                        totalShopCount = shops.size,
                        isPaired = pairedDevice != null,
                        planMap = planMap,
                        searchQuery = searchQuery,
                        onSearchChange = { searchQuery = it },
                        filterMode = filterMode,
                        onFilterChange = { filterMode = it },
                        busy = busy,
                        onSyncNow = { scope.launch { syncWithCloud(silent = false) } },
                        onOpenCloudTab = { selectedTab = 2 },
                        onAddShop = {
                            editingShop = null
                            showEditor = true
                        },
                        onEditShop = {
                            editingShop = it
                            showEditor = true
                        },
                        onExtend = { shop, days ->
                            val device = pairedDevice
                            if (device == null) {
                                val nextDate = SuperAdminCalculator.addDaysIso(shop.expiresAtIso, days)
                                persistShops(shops.map { if (it.id == shop.id) it.copy(expiresAtIso = nextDate) else it })
                                bannerMsg = false to "${shop.name} extended +${days}d (local only — expires $nextDate)."
                            } else {
                                scope.launch {
                                    busy = true
                                    try {
                                        val updated = withContext(Dispatchers.IO) {
                                            CloudStatusClient.extendShop(cloudUrl, device.deviceToken, shop.id, days)
                                        }
                                        persistShops(shops.map { if (it.id == shop.id) updated else it })
                                        bannerMsg = false to "${shop.name} extended +${days}d in Cloud (expires ${updated.expiresAtIso})."
                                    } catch (ex: CloudUnauthorizedException) {
                                        handleUnauthorized(ex)
                                    } catch (ex: Exception) {
                                        bannerMsg = true to (ex.message ?: "Could not extend shop in Cloud.")
                                    } finally {
                                        busy = false
                                    }
                                }
                            }
                        },
                        onToggleSuspend = { shop ->
                            val nextSuspended = !shop.suspended
                            val device = pairedDevice
                            if (device == null) {
                                persistShops(shops.map { if (it.id == shop.id) it.copy(suspended = nextSuspended) else it })
                                bannerMsg = false to if (nextSuspended) "${shop.name} suspended (local)." else "${shop.name} reactivated (local)."
                            } else {
                                scope.launch {
                                    busy = true
                                    try {
                                        val updated = withContext(Dispatchers.IO) {
                                            CloudStatusClient.setShopSuspended(cloudUrl, device.deviceToken, shop.id, nextSuspended)
                                        }
                                        persistShops(shops.map { if (it.id == shop.id) updated else it })
                                        bannerMsg = false to if (nextSuspended) "${shop.name} suspended in Cloud." else "${shop.name} reactivated in Cloud."
                                    } catch (ex: CloudUnauthorizedException) {
                                        handleUnauthorized(ex)
                                    } catch (ex: Exception) {
                                        bannerMsg = true to (ex.message ?: "Could not update shop status in Cloud.")
                                    } finally {
                                        busy = false
                                    }
                                }
                            }
                        },
                        onDelete = { shop ->
                            val device = pairedDevice
                            if (device == null) {
                                persistShops(shops.filterNot { it.id == shop.id })
                                bannerMsg = false to "Deleted ${shop.name} (local)."
                            } else {
                                scope.launch {
                                    busy = true
                                    try {
                                        withContext(Dispatchers.IO) {
                                            CloudStatusClient.deleteShop(cloudUrl, device.deviceToken, shop.id)
                                        }
                                        persistShops(shops.filterNot { it.id == shop.id })
                                        bannerMsg = false to "Deleted ${shop.name} from Cloud."
                                    } catch (ex: CloudUnauthorizedException) {
                                        handleUnauthorized(ex)
                                    } catch (ex: Exception) {
                                        bannerMsg = true to (ex.message ?: "Could not delete shop from Cloud.")
                                    } finally {
                                        busy = false
                                    }
                                }
                            }
                        },
                        onIssueKey = { shop ->
                            val kb = ensureKey()
                            val plan = planMap[shop.planCode] ?: DEFAULT_SUBSCRIPTION_PLANS.first()
                            val issuedMs = System.currentTimeMillis()
                            val expiresMs = runCatching {
                                java.time.LocalDate.parse(shop.expiresAtIso)
                                    .plusDays(1).atStartOfDay().toInstant(java.time.ZoneOffset.UTC).toEpochMilli() - 1L
                            }.getOrDefault(issuedMs + 30L * 86_400_000L)
                            val licId = "LIC-${SuperAdminCalculator.todayIso().replace("-", "")}-${shop.slug.take(6).uppercase()}-${(100..999).random()}"
                            val payload = OfflineLicensePayload(
                                version = 1,
                                licenseId = licId,
                                shopId = shop.id,
                                shopSlug = shop.slug,
                                shopName = shop.name,
                                planCode = shop.planCode,
                                planName = plan.name,
                                maxCounters = shop.maxCounters,
                                maxPrinters = shop.maxPrinters,
                                features = plan.features,
                                issuedAtMs = issuedMs,
                                expiresAtMs = expiresMs,
                                graceDays = shop.graceDays,
                                issuerKeyId = kb.keyId,
                            )
                            val token = SubscriptionLicenseSigner.signToken(payload, kb)
                            persistShops(
                                shops.map {
                                    if (it.id == shop.id) it.copy(lastLicenseId = licId, lastLicenseToken = token) else it
                                },
                            )
                            copyToClipboard(context, "PrintMantra License", token)
                            verifyInput = token
                            bannerMsg = false to "Issued key $licId (copied to clipboard)."
                            val device = pairedDevice
                            if (device != null) {
                                scope.launch {
                                    try {
                                        val updated = withContext(Dispatchers.IO) {
                                            CloudStatusClient.recordLicense(cloudUrl, device.deviceToken, shop.id, licId, token)
                                        }
                                        persistShops(shops.map { if (it.id == shop.id) updated else it })
                                    } catch (ex: CloudUnauthorizedException) {
                                        handleUnauthorized(ex)
                                    } catch (_: Exception) {
                                        // Local key issuance still succeeded.
                                    }
                                }
                            }
                            shareText(
                                context,
                                "PrintMantra License for ${shop.name}",
                                "Shop: ${shop.name}\nPlan: ${plan.name}\nExpires: ${shop.expiresAtIso}\n\nLicense Key:\n$token",
                            )
                        },
                        onCheckCloud = { shop ->
                            scope.launch {
                                busy = true
                                try {
                                    val result = withContext(Dispatchers.IO) {
                                        CloudStatusClient.fetchShopStatus(cloudUrl, shop.id.ifBlank { shop.slug })
                                    }
                                    val isSusp = result.status.equals("suspended", ignoreCase = true)
                                    persistShops(
                                        shops.map {
                                            if (it.id == shop.id) {
                                                it.copy(
                                                    planCode = result.planCode,
                                                    expiresAtIso = result.expiresAtIso.ifBlank { it.expiresAtIso },
                                                    graceDays = result.graceDays,
                                                    maxCounters = result.maxCounters,
                                                    maxPrinters = result.maxPrinters,
                                                    suspended = isSusp,
                                                    lastCloudCheckIso = result.checkedAtIso,
                                                )
                                            } else {
                                                it
                                            }
                                        },
                                    )
                                    bannerMsg = false to "Cloud status for ${shop.name}: ${result.status} (expires ${result.expiresAtIso})."
                                } catch (ex: Exception) {
                                    bannerMsg = true to (ex.message ?: "Cloud status check failed.")
                                } finally {
                                    busy = false
                                }
                            }
                        },
                    )

                    1 -> KeysTab(
                        keyBundle = keyBundle,
                        verifyInput = verifyInput,
                        onVerifyInputChange = { verifyInput = it },
                        verifyResult = verifyResult,
                        onGenerateKey = {
                            val kb = ensureKey()
                            bannerMsg = false to "Signing key ready (${kb.keyId}). Export a backup and keep it private."
                        },
                        onCopyPublicKey = {
                            keyBundle?.let {
                                copyToClipboard(context, "PrintMantra Public Key", it.publicKeySpkiBase64)
                                bannerMsg = false to "Copied public verification key (SPKI base64)."
                            }
                        },
                        onShareKeyBackup = {
                            keyBundle?.let {
                                val json = """{"keyId":"${it.keyId}","publicKeySpkiBase64":"${it.publicKeySpkiBase64}","privateKeyPkcs8Base64":"${it.privateKeyPkcs8Base64}","createdAtIso":"${it.createdAtIso}"}"""
                                shareText(context, "PrintMantra Private Signing Key Backup", json)
                            }
                        },
                        onVerify = {
                            val kb = keyBundle
                            if (kb == null) {
                                bannerMsg = true to "Generate a signing key first."
                            } else {
                                val res = SubscriptionLicenseSigner.verifyToken(verifyInput, kb.publicKeySpkiBase64)
                                verifyResult = "${res.status}: ${res.message}"
                            }
                        },
                    )

                    2 -> CloudBackupTab(
                        cloudUrl = cloudUrl,
                        onCloudUrlChange = { cloudUrl = it },
                        pairedDevice = pairedDevice,
                        pairingCodeInput = pairingCodeInput,
                        onPairingCodeChange = { pairingCodeInput = SuperAdminCalculator.formatPairingCode(it) },
                        phoneNameInput = phoneNameInput,
                        onPhoneNameChange = { phoneNameInput = it },
                        busy = busy,
                        backupJsonInput = backupJsonInput,
                        onBackupJsonChange = { backupJsonInput = it },
                        onPairDevice = {
                            if (!SuperAdminCalculator.isValidPairingCode(pairingCodeInput)) {
                                bannerMsg = true to "Enter the 8-character pairing code from Web Console → Connect Phone."
                                return@CloudBackupTab
                            }
                            scope.launch {
                                busy = true
                                try {
                                    val cleanUrl = SuperAdminCalculator.validateHttpsCloudUrl(cloudUrl)
                                    storage.saveCloudUrl(cleanUrl)
                                    cloudUrl = cleanUrl
                                    val result = withContext(Dispatchers.IO) {
                                        CloudStatusClient.pairDevice(cleanUrl, pairingCodeInput, phoneNameInput)
                                    }
                                    val device = PairedSuperAdminDevice(
                                        deviceToken = result.deviceToken,
                                        deviceId = result.deviceId,
                                        deviceName = result.deviceName,
                                        ownerEmail = result.ownerEmail,
                                        lastSyncedAtIso = result.syncedAtIso,
                                    )
                                    storage.savePairedDevice(device)
                                    pairedDevice = device
                                    persistShops(result.shops)
                                    if (result.plans.isNotEmpty()) persistPlans(result.plans)
                                    pairingCodeInput = ""
                                    bannerMsg = false to "Connected! Synced ${result.shops.size} shop(s) from Cloud."
                                    selectedTab = 0
                                } catch (ex: Exception) {
                                    bannerMsg = true to (ex.message ?: "Pairing failed.")
                                } finally {
                                    busy = false
                                }
                            }
                        },
                        onSyncNow = { scope.launch { syncWithCloud(silent = false) } },
                        onDisconnect = {
                            val device = pairedDevice ?: return@CloudBackupTab
                            scope.launch {
                                busy = true
                                try {
                                    withContext(Dispatchers.IO) {
                                        runCatching { CloudStatusClient.unlinkDevice(cloudUrl, device.deviceToken) }
                                    }
                                    storage.clearPairedDevice()
                                    pairedDevice = null
                                    bannerMsg = false to "Disconnected from live Cloud sync."
                                } finally {
                                    busy = false
                                }
                            }
                        },
                        onSaveAndTestCloud = {
                            scope.launch {
                                busy = true
                                try {
                                    val clean = SuperAdminCalculator.validateHttpsCloudUrl(cloudUrl)
                                    storage.saveCloudUrl(clean)
                                    cloudUrl = clean
                                    val status = withContext(Dispatchers.IO) { CloudStatusClient.checkHealth(clean) }
                                    bannerMsg = false to "Connected! ($status)"
                                } catch (ex: Exception) {
                                    bannerMsg = true to (ex.message ?: "Cloud check failed.")
                                } finally {
                                    busy = false
                                }
                            }
                        },
                        onOpenWebCloud = {
                            runCatching { openInBrowser(context, cloudUrl) }
                                .onFailure { bannerMsg = true to (it.message ?: "Could not open browser.") }
                        },
                        onExportBackup = {
                            val json = storage.exportBackupJson(shops, plans)
                            shareText(context, "PrintMantra Super Admin Backup", json)
                        },
                        onImportBackup = {
                            runCatching {
                                val (newShops, newPlans) = storage.importBackupJson(backupJsonInput)
                                shops = newShops
                                plans = newPlans
                                backupJsonInput = ""
                                bannerMsg = false to "Imported ${newShops.size} shop(s) and ${newPlans.size} plan(s)."
                            }.onFailure {
                                bannerMsg = true to "Invalid backup JSON: ${it.message}"
                            }
                        },
                    )
                }

                if (selectedTab == 2) {
                    AppUpdateSection()
                }
            }
        }
    }

    if (showEditor) {
        ShopEditorDialog(
            initial = editingShop,
            plans = plans,
            onDismiss = { showEditor = false },
            onSave = { saved ->
                val exists = shops.any { it.id == saved.id }
                val device = pairedDevice
                if (device == null) {
                    val next = if (exists) shops.map { if (it.id == saved.id) saved else it } else shops + saved
                    persistShops(next)
                    showEditor = false
                    bannerMsg = false to if (exists) "Updated ${saved.name} (local)." else "Added ${saved.name} (local)."
                } else {
                    scope.launch {
                        busy = true
                        try {
                            val remote = withContext(Dispatchers.IO) {
                                if (exists) {
                                    CloudStatusClient.updateShop(cloudUrl, device.deviceToken, saved)
                                } else {
                                    CloudStatusClient.createShop(cloudUrl, device.deviceToken, saved)
                                }
                            }
                            val next = if (exists) shops.map { if (it.id == saved.id) remote else it } else shops + remote
                            persistShops(next)
                            showEditor = false
                            bannerMsg = false to if (exists) "Updated ${remote.name} in Cloud." else "Added ${remote.name} to Cloud."
                        } catch (ex: CloudUnauthorizedException) {
                            showEditor = false
                            handleUnauthorized(ex)
                        } catch (ex: Exception) {
                            bannerMsg = true to (ex.message ?: "Could not save shop to Cloud.")
                        } finally {
                            busy = false
                        }
                    }
                }
            },
        )
    }
}

@Composable
private fun ShopsTab(
    stats: com.printsetu.core.common.SuperAdminDashboardStats,
    shops: List<ManagedShopDto>,
    totalShopCount: Int,
    isPaired: Boolean,
    planMap: Map<String, SubscriptionPlanDto>,
    searchQuery: String,
    onSearchChange: (String) -> Unit,
    filterMode: String,
    onFilterChange: (String) -> Unit,
    busy: Boolean,
    onSyncNow: () -> Unit,
    onOpenCloudTab: () -> Unit,
    onAddShop: () -> Unit,
    onEditShop: (ManagedShopDto) -> Unit,
    onExtend: (ManagedShopDto, Long) -> Unit,
    onToggleSuspend: (ManagedShopDto) -> Unit,
    onDelete: (ManagedShopDto) -> Unit,
    onIssueKey: (ManagedShopDto) -> Unit,
    onCheckCloud: (ManagedShopDto) -> Unit,
) {
    // KPI Grid
    PrintSetuSheet {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            KpiCell("Total", stats.total.toString(), Modifier.weight(1f))
            KpiCell("Active", stats.active.toString(), Modifier.weight(1f))
            KpiCell("≤7d", stats.expiringSoon.toString(), Modifier.weight(1f))
            KpiCell("Issues", (stats.grace + stats.expired + stats.suspended).toString(), Modifier.weight(1f))
        }
        HorizontalDivider(color = PrintSetuColors.Border)
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Est. Monthly Revenue (MRR)", style = MaterialTheme.typography.bodySmall, color = PrintSetuColors.InkSecondary)
            Text(formatInr(stats.estimatedMrrInr), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, color = PrintSetuColors.Accent)
        }
    }

    OutlinedTextField(
        value = searchQuery,
        onValueChange = onSearchChange,
        label = { Text("Search shop, owner, phone, city…") },
        singleLine = true,
        modifier = Modifier.fillMaxWidth(),
    )

    Row(
        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        listOf("all" to "All", "active" to "Active", "expiring" to "Expiring", "issues" to "Grace/Exp/Susp").forEach { (code, label) ->
            FilterChip(
                selected = filterMode == code,
                onClick = { onFilterChange(code) },
                label = { Text(label) },
            )
        }
    }

    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Button(enabled = !busy, onClick = onAddShop, modifier = Modifier.weight(1f)) {
            Text("+ Add New Shop")
        }
        if (isPaired) {
            OutlinedButton(enabled = !busy, onClick = onSyncNow) {
                Text(if (busy) "Syncing…" else "Sync")
            }
        }
    }

    if (shops.isEmpty()) {
        PrintSetuSheet {
            Text(
                if (totalShopCount == 0) {
                    if (isPaired) {
                        "No shops in Cloud Firestore yet. Tap '+ Add New Shop' above to create your first shop."
                    } else {
                        "This phone is not paired to your Cloud Console yet. Go to the Cloud tab and enter a pairing code from Web Console → Connect Phone."
                    }
                } else {
                    "No shops match your search/filter."
                },
                style = MaterialTheme.typography.bodyMedium,
                color = PrintSetuColors.InkSecondary,
            )
            if (totalShopCount == 0 && !isPaired) {
                OutlinedButton(onClick = onOpenCloudTab, modifier = Modifier.fillMaxWidth()) {
                    Text("Pair Phone in Cloud Tab")
                }
            }
        }
    } else {
        shops.forEach { shop ->
            val st = SuperAdminCalculator.getShopStatus(shop)
            val days = SuperAdminCalculator.getDaysRemaining(shop.expiresAtIso)
            val plan = planMap[shop.planCode]
            val isBad = st == ShopEffectiveStatus.EXPIRED || st == ShopEffectiveStatus.SUSPENDED

            PrintSetuSheet {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(shop.name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                        val meta = listOfNotNull(
                            shop.ownerName.takeIf { it.isNotBlank() },
                            shop.city.takeIf { it.isNotBlank() },
                            shop.phone.takeIf { it.isNotBlank() },
                        ).joinToString(" • ")
                        if (meta.isNotBlank()) {
                            Text(meta, style = MaterialTheme.typography.bodySmall, color = PrintSetuColors.InkSecondary)
                        }
                    }
                    StatusPill(st.label, isError = isBad)
                }

                Text(
                    "${plan?.name ?: shop.planCode} (${formatInr(plan?.priceMonthlyInr ?: 0)}/mo) • Expires ${shop.expiresAtIso} (${if (days >= 0) "${days}d left" else "${-days}d overdue"})",
                    style = MaterialTheme.typography.bodySmall,
                )
                Text(
                    "${shop.maxCounters} ctr • ${shop.maxPrinters} prt • ID: ${shop.id}",
                    style = MaterialTheme.typography.labelSmall,
                    color = PrintSetuColors.InkSecondary,
                )

                Row(
                    modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    OutlinedButton(onClick = { onExtend(shop, 30) }) { Text("+30d") }
                    OutlinedButton(onClick = { onExtend(shop, 90) }) { Text("+90d") }
                    OutlinedButton(onClick = { onExtend(shop, 365) }) { Text("+1yr") }
                    Button(onClick = { onIssueKey(shop) }) { Text("Key") }
                    OutlinedButton(enabled = !busy, onClick = { onCheckCloud(shop) }) { Text("Cloud") }
                    OutlinedButton(onClick = { onEditShop(shop) }) { Text("Edit") }
                    OutlinedButton(onClick = { onToggleSuspend(shop) }) { Text(if (shop.suspended) "Activate" else "Suspend") }
                    TextButton(onClick = { onDelete(shop) }) { Text("Delete", color = PrintSetuColors.Danger) }
                }
            }
        }
    }
}

@Composable
private fun KpiCell(label: String, value: String, modifier: Modifier = Modifier) {
    Column(modifier = modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        Text(value, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        Text(label, style = MaterialTheme.typography.labelSmall, color = PrintSetuColors.InkSecondary)
    }
}

@Composable
private fun KeysTab(
    keyBundle: SuperAdminKeyBundle?,
    verifyInput: String,
    onVerifyInputChange: (String) -> Unit,
    verifyResult: String?,
    onGenerateKey: () -> Unit,
    onCopyPublicKey: () -> Unit,
    onShareKeyBackup: () -> Unit,
    onVerify: () -> Unit,
) {
    PrintSetuSheet {
        Text("Offline License Signing Key", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        Text(
            "ECDSA P-256 (IEEE P1363) keys are generated strictly on this phone and compatible with Windows PrintMantra and Web Super Admin.",
            style = MaterialTheme.typography.bodySmall,
            color = PrintSetuColors.InkSecondary,
        )
        if (keyBundle == null) {
            Button(onClick = onGenerateKey, modifier = Modifier.fillMaxWidth()) { Text("Generate Signing Key") }
        } else {
            StatusPill("Key ID: ${keyBundle.keyId}")
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = onCopyPublicKey, modifier = Modifier.weight(1f)) { Text("Copy Public Key") }
                OutlinedButton(onClick = onShareKeyBackup, modifier = Modifier.weight(1f)) { Text("Backup Key") }
            }
        }
    }

    PrintSetuSheet {
        Text("Verify PSETU1 Token Offline", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        OutlinedTextField(
            value = verifyInput,
            onValueChange = onVerifyInputChange,
            label = { Text("Paste PSETU1.xxx.yyy token") },
            minLines = 3,
            modifier = Modifier.fillMaxWidth(),
        )
        Button(onClick = onVerify, modifier = Modifier.fillMaxWidth()) { Text("Verify Token") }
        verifyResult?.let {
            Text(it, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun CloudBackupTab(
    cloudUrl: String,
    onCloudUrlChange: (String) -> Unit,
    pairedDevice: PairedSuperAdminDevice?,
    pairingCodeInput: String,
    onPairingCodeChange: (String) -> Unit,
    phoneNameInput: String,
    onPhoneNameChange: (String) -> Unit,
    busy: Boolean,
    backupJsonInput: String,
    onBackupJsonChange: (String) -> Unit,
    onPairDevice: () -> Unit,
    onSyncNow: () -> Unit,
    onDisconnect: () -> Unit,
    onSaveAndTestCloud: () -> Unit,
    onOpenWebCloud: () -> Unit,
    onExportBackup: () -> Unit,
    onImportBackup: () -> Unit,
) {
    PrintSetuSheet {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Live Cloud Sync", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            StatusPill(
                if (pairedDevice != null) "Paired" else "Not Paired",
                isError = false,
            )
        }

        if (pairedDevice != null) {
            val ts = SuperAdminCalculator.formatIstTimestamp(pairedDevice.lastSyncedAtIso, includeSeconds = true)
                .ifBlank { "Just now" }
            Text(
                "Connected as ${pairedDevice.deviceName} (${pairedDevice.ownerEmail.ifBlank { "Super Admin" }})",
                style = MaterialTheme.typography.bodySmall,
                color = PrintSetuColors.Ink,
            )
            Text(
                "Last synced: $ts IST • Device ID: ${pairedDevice.deviceId}",
                style = MaterialTheme.typography.labelSmall,
                color = PrintSetuColors.InkSecondary,
            )
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(enabled = !busy, onClick = onSyncNow, modifier = Modifier.weight(1f)) {
                    Text(if (busy) "Syncing…" else "Sync Now")
                }
                OutlinedButton(enabled = !busy, onClick = onDisconnect, modifier = Modifier.weight(1f)) {
                    Text("Disconnect")
                }
            }
        } else {
            Text(
                "1. Open the Web Cloud Console and tap 'Connect Phone' to get a 5-minute code.\n2. Enter the code below to sync all shops & plans live.",
                style = MaterialTheme.typography.bodySmall,
                color = PrintSetuColors.InkSecondary,
            )
            OutlinedTextField(
                value = pairingCodeInput,
                onValueChange = onPairingCodeChange,
                label = { Text("Pairing Code (XXXX-XXXX)") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedTextField(
                value = phoneNameInput,
                onValueChange = onPhoneNameChange,
                label = { Text("Phone Name") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Button(
                enabled = !busy && pairingCodeInput.isNotBlank(),
                onClick = onPairDevice,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(if (busy) "Connecting…" else "Connect & Sync")
            }
        }
    }

    PrintSetuSheet {
        Text("Cloud Server & Console", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        Text(
            "Verify HTTPS connectivity or open the full Web Console in your browser.",
            style = MaterialTheme.typography.bodySmall,
            color = PrintSetuColors.InkSecondary,
        )
        OutlinedTextField(
            value = cloudUrl,
            onValueChange = onCloudUrlChange,
            label = { Text("Cloud API URL (HTTPS)") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(enabled = !busy, onClick = onSaveAndTestCloud, modifier = Modifier.weight(1f)) {
                Text(if (busy) "Testing…" else "Test Cloud API")
            }
            OutlinedButton(onClick = onOpenWebCloud, modifier = Modifier.weight(1f)) {
                Text("Open Console")
            }
        }
    }

    PrintSetuSheet {
        Text("Backup & Import JSON", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        Text(
            "Offline backup fallback. Private signing keys and pairing tokens are never included in JSON backups.",
            style = MaterialTheme.typography.bodySmall,
            color = PrintSetuColors.InkSecondary,
        )
        OutlinedButton(onClick = onExportBackup, modifier = Modifier.fillMaxWidth()) { Text("Export & Share JSON Backup") }
        Spacer(Modifier.height(4.dp))
        OutlinedTextField(
            value = backupJsonInput,
            onValueChange = onBackupJsonChange,
            label = { Text("Paste JSON backup to import") },
            minLines = 3,
            modifier = Modifier.fillMaxWidth(),
        )
        Button(
            enabled = backupJsonInput.isNotBlank(),
            onClick = onImportBackup,
            modifier = Modifier.fillMaxWidth(),
        ) { Text("Import JSON into Phone") }
    }
}

@Composable
private fun ShopEditorDialog(
    initial: ManagedShopDto?,
    plans: List<SubscriptionPlanDto>,
    onDismiss: () -> Unit,
    onSave: (ManagedShopDto) -> Unit,
) {
    var name by remember { mutableStateOf(initial?.name ?: "") }
    var owner by remember { mutableStateOf(initial?.ownerName ?: "") }
    var phone by remember { mutableStateOf(initial?.phone ?: "") }
    var city by remember { mutableStateOf(initial?.city ?: "") }
    var planCode by remember { mutableStateOf(initial?.planCode ?: (plans.firstOrNull { it.code == "pro" }?.code ?: "basic")) }
    var expires by remember {
        mutableStateOf(initial?.expiresAtIso ?: SuperAdminCalculator.addDaysIso(SuperAdminCalculator.todayIso(), 30))
    }
    var grace by remember { mutableStateOf((initial?.graceDays ?: 7).toString()) }
    var counters by remember { mutableStateOf((initial?.maxCounters ?: 3).toString()) }
    var printers by remember { mutableStateOf((initial?.maxPrinters ?: 8).toString()) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (initial == null) "Add New Shop" else "Edit ${initial.name}") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedTextField(name, { name = it }, label = { Text("Shop Name *") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(owner, { owner = it }, label = { Text("Owner Name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(phone, { phone = it }, label = { Text("Phone") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(city, { city = it }, label = { Text("City") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Row(
                    modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    plans.forEach { p ->
                        FilterChip(
                            selected = planCode == p.code,
                            onClick = {
                                planCode = p.code
                                if (initial == null) {
                                    grace = p.graceDays.toString()
                                    counters = p.maxCounters.toString()
                                    printers = p.maxPrinters.toString()
                                }
                            },
                            label = { Text("${p.name} ₹${p.priceMonthlyInr}") },
                        )
                    }
                }
                OutlinedTextField(expires, { expires = it }, label = { Text("Expiry (YYYY-MM-DD)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(grace, { grace = it }, label = { Text("Grace") }, singleLine = true, modifier = Modifier.weight(1f))
                    OutlinedTextField(counters, { counters = it }, label = { Text("Ctr") }, singleLine = true, modifier = Modifier.weight(1f))
                    OutlinedTextField(printers, { printers = it }, label = { Text("Prt") }, singleLine = true, modifier = Modifier.weight(1f))
                }
            }
        },
        confirmButton = {
            Button(
                enabled = name.isNotBlank(),
                onClick = {
                    val trimmedName = name.trim()
                    val shop = ManagedShopDto(
                        id = initial?.id ?: "shop-${UUID.randomUUID().toString().replace("-", "").take(10)}",
                        slug = initial?.slug ?: SuperAdminCalculator.slugify(trimmedName),
                        name = trimmedName,
                        ownerName = owner.trim(),
                        phone = phone.trim(),
                        email = initial?.email ?: "",
                        city = city.trim(),
                        planCode = planCode,
                        startedAtIso = initial?.startedAtIso ?: SuperAdminCalculator.todayIso(),
                        expiresAtIso = expires.trim().ifBlank { SuperAdminCalculator.addDaysIso(SuperAdminCalculator.todayIso(), 30) },
                        graceDays = grace.toIntOrNull()?.coerceIn(0, 90) ?: 7,
                        maxCounters = counters.toIntOrNull()?.coerceIn(1, 100) ?: 1,
                        maxPrinters = printers.toIntOrNull()?.coerceIn(1, 200) ?: 3,
                        suspended = initial?.suspended ?: false,
                        notes = initial?.notes ?: "",
                        lastLicenseId = initial?.lastLicenseId,
                        lastLicenseToken = initial?.lastLicenseToken,
                        lastCloudCheckIso = initial?.lastCloudCheckIso,
                    )
                    onSave(shop)
                },
            ) { Text("Save") }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Cancel") }
        },
    )
}
