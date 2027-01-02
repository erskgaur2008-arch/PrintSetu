package com.printsetu.admin

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.printsetu.core.common.AuditLogSummary
import com.printsetu.core.common.PairedDeviceSummary
import com.printsetu.core.designsystem.PrintSetuSheet
import com.printsetu.core.designsystem.PrintSetuTheme
import com.printsetu.core.designsystem.StatusPill
import com.printsetu.core.network.PairResult
import com.printsetu.core.network.PrintSetuApiClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            PrintSetuTheme {
                AdminScreen()
            }
        }
    }
}

@Composable
private fun AdminScreen() {
    val scope = rememberCoroutineScope()
    var serverUrl by remember { mutableStateOf("https://") }
    var pinHex by remember { mutableStateOf("") }
    var pairingCode by remember { mutableStateOf("") }
    var paired by remember { mutableStateOf<PairResult?>(null) }
    var devices by remember { mutableStateOf<List<PairedDeviceSummary>>(emptyList()) }
    var audits by remember { mutableStateOf<List<AuditLogSummary>>(emptyList()) }
    var message by remember { mutableStateOf<String?>(null) }
    var errorMsg by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }

    val client = remember(serverUrl, pinHex) {
        PrintSetuApiClient(serverUrl.trim(), pinHex.trim().ifBlank { null })
    }

    fun refreshAll() {
        val token = paired?.accessToken ?: return
        scope.launch {
            busy = true
            errorMsg = null
            try {
                val (d, a) = withContext(Dispatchers.IO) {
                    Pair(client.listDevices(token), client.listAudit(token, 25))
                }
                devices = d
                audits = a
            } catch (ex: Exception) {
                errorMsg = ex.message ?: "Admin refresh failed."
            } finally {
                busy = false
            }
        }
    }

    Scaffold { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(16.dp)
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("PrintMantra Admin", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text("Role-based checks are enforced strictly on the Windows print server.", style = MaterialTheme.typography.bodySmall)

            errorMsg?.let { PrintSetuSheet { StatusPill("Error", isError = true); Text(it, color = MaterialTheme.colorScheme.error) } }
            message?.let { PrintSetuSheet { StatusPill("Update"); Text(it) } }

            if (paired == null) {
                PrintSetuSheet {
                    Text("Pair Admin Device", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                    OutlinedTextField(serverUrl, { serverUrl = it }, label = { Text("Shop HTTPS URL") }, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(pinHex, { pinHex = it }, label = { Text("Shop Cert Pin (SHA-256 hex)") }, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(pairingCode, { pairingCode = it }, label = { Text("Admin Pairing Code") }, modifier = Modifier.fillMaxWidth())
                    Button(
                        enabled = !busy && serverUrl.startsWith("https://") && pairingCode.length >= 6,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = {
                            scope.launch {
                                busy = true
                                errorMsg = null
                                try {
                                    paired = withContext(Dispatchers.IO) { client.pairDevice(pairingCode, "Admin Tablet") }
                                    refreshAll()
                                } catch (ex: Exception) {
                                    errorMsg = ex.message ?: "Pairing failed."
                                } finally {
                                    busy = false
                                }
                            }
                        },
                    ) { Text(if (busy) "Pairing…" else "Pair Admin Device") }
                }
            } else {
                PrintSetuSheet {
                    Button(onClick = { refreshAll() }, modifier = Modifier.fillMaxWidth()) { Text("Refresh Admin Data") }
                    OutlinedButton(
                        onClick = {
                            scope.launch {
                                try {
                                    val res = withContext(Dispatchers.IO) { client.runRetentionSweep(paired!!.accessToken) }
                                    message = "Retention sweep: $res"
                                } catch (ex: Exception) {
                                    errorMsg = ex.message ?: "Retention sweep failed."
                                }
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text("Run Retention Purge Sweep") }
                }

                PrintSetuSheet {
                    Text("Paired Devices (${devices.size})", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                    devices.forEach { d ->
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text("${d.deviceName} (${d.roleCode})", fontWeight = FontWeight.SemiBold)
                            StatusPill(if (d.revokedAtMs == null) "Active" else "Revoked", isError = d.revokedAtMs != null)
                            if (d.revokedAtMs == null && d.id != paired?.deviceId) {
                                OutlinedButton(
                                    onClick = {
                                        scope.launch {
                                            try {
                                                withContext(Dispatchers.IO) { client.revokeDevice(paired!!.accessToken, d.id) }
                                                message = "Revoked ${d.deviceName}."
                                                refreshAll()
                                            } catch (ex: Exception) {
                                                errorMsg = ex.message ?: "Revoke failed."
                                            }
                                        }
                                    },
                                ) { Text("Revoke Access") }
                            }
                        }
                    }
                }

                PrintSetuSheet {
                    Text("Recent Audit Log (${audits.size})", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                    audits.forEach { a ->
                        Text("${a.action} • ${a.targetType}/${a.targetId} by ${a.actorId}", style = MaterialTheme.typography.bodySmall)
                    }
                }
            }

            AppUpdateSection()
        }
    }
}
