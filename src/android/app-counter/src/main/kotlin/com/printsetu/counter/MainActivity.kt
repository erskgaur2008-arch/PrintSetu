package com.printsetu.counter

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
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
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.printsetu.core.common.PrintSetuFormatters
import com.printsetu.core.common.PrinterSummary
import com.printsetu.core.common.StaffJobSummary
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
                CounterScreen()
            }
        }
    }
}

@Composable
private fun CounterScreen() {
    val scope = rememberCoroutineScope()
    var serverUrl by remember { mutableStateOf("https://") }
    var pinHex by remember { mutableStateOf("") }
    var pairingCode by remember { mutableStateOf("") }
    var deviceName by remember { mutableStateOf("Counter Phone") }
    var paired by remember { mutableStateOf<PairResult?>(null) }
    var jobs by remember { mutableStateOf<List<StaffJobSummary>>(emptyList()) }
    var printers by remember { mutableStateOf<List<PrinterSummary>>(emptyList()) }
    var autoPrintEnabled by remember { mutableStateOf(false) }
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
                val (j, p) = withContext(Dispatchers.IO) {
                    Pair(client.listStaffJobs(token), client.listPrinters(token))
                }
                jobs = j
                printers = p
            } catch (ex: Exception) {
                errorMsg = ex.message ?: "Refresh failed."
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
            Text("PrintMantra Counter", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text(
                "Controls the Windows print server through authenticated APIs (never directly drives Windows USB printers).",
                style = MaterialTheme.typography.bodySmall,
            )

            errorMsg?.let { PrintSetuSheet { StatusPill("Error", isError = true); Text(it, color = MaterialTheme.colorScheme.error) } }
            message?.let { PrintSetuSheet { StatusPill("Update"); Text(it) } }

            if (paired == null) {
                PrintSetuSheet {
                    Text("Pair Counter Device", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                    OutlinedTextField(serverUrl, { serverUrl = it }, label = { Text("Shop HTTPS URL") }, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(pinHex, { pinHex = it }, label = { Text("Shop Cert Pin (SHA-256 hex)") }, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(pairingCode, { pairingCode = it }, label = { Text("One-Time Pairing Code") }, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(deviceName, { deviceName = it }, label = { Text("Device Name") }, modifier = Modifier.fillMaxWidth())
                    Button(
                        enabled = !busy && serverUrl.startsWith("https://") && pairingCode.length >= 6,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = {
                            scope.launch {
                                busy = true
                                errorMsg = null
                                try {
                                    paired = withContext(Dispatchers.IO) { client.pairDevice(pairingCode, deviceName) }
                                    refreshAll()
                                } catch (ex: Exception) {
                                    errorMsg = ex.message ?: "Pairing failed."
                                } finally {
                                    busy = false
                                }
                            }
                        },
                    ) {
                        Text(if (busy) "Pairing…" else "Pair Device")
                    }
                }
            } else {
                PrintSetuSheet {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("Auto Print (validated jobs only)", fontWeight = FontWeight.Medium)
                        Switch(checked = autoPrintEnabled, onCheckedChange = { autoPrintEnabled = it })
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            enabled = !busy,
                            modifier = Modifier.weight(1f),
                            onClick = {
                                scope.launch {
                                    try {
                                        val res = withContext(Dispatchers.IO) { client.dispatchNextJob(paired!!.accessToken) }
                                        message = res
                                        refreshAll()
                                    } catch (ex: Exception) {
                                        errorMsg = ex.message ?: "Dispatch failed."
                                    }
                                }
                            },
                        ) { Text("Dispatch Next") }
                        OutlinedButton(enabled = !busy, onClick = { refreshAll() }, modifier = Modifier.weight(1f)) {
                            Text("Refresh")
                        }
                    }
                }

                PrintSetuSheet {
                    Text("Printers (${printers.size})", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                    if (printers.isEmpty()) Text("No printers reported by host.", style = MaterialTheme.typography.bodySmall)
                    printers.forEach { p ->
                        Text("${p.displayName} • ${p.availability} • Queue: ${p.queueLength} • Ink/Toner: ${p.consumablesStatus}")
                    }
                }

                PrintSetuSheet {
                    Text("Print Queue (${jobs.size})", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                    if (jobs.isEmpty()) Text("Queue is empty.", style = MaterialTheme.typography.bodySmall)
                    jobs.forEach { job ->
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text("${job.jobNumber} — ${PrintSetuFormatters.formatPaise(job.quotedAmountPaise, job.currencyCode)}", fontWeight = FontWeight.SemiBold)
                            StatusPill(PrintSetuFormatters.formatJobStatus(job.status), isError = job.status == "spooler_uncertain" || job.status == "failed")
                            if (job.status in setOf("awaiting_operator_confirmation", "spooler_submitted", "spooler_uncertain")) {
                                Button(
                                    onClick = {
                                        scope.launch {
                                            try {
                                                withContext(Dispatchers.IO) { client.confirmComplete(paired!!.accessToken, job.jobId) }
                                                message = "Confirmed physical completion for ${job.jobNumber}."
                                                refreshAll()
                                            } catch (ex: Exception) {
                                                errorMsg = ex.message ?: "Confirm failed."
                                            }
                                        }
                                    },
                                ) { Text("Confirm Printed") }
                            }
                            if (job.status !in setOf("completed", "cancelled", "expired")) {
                                OutlinedButton(
                                    onClick = {
                                        scope.launch {
                                            try {
                                                withContext(Dispatchers.IO) { client.cancelJob(paired!!.accessToken, job.jobId, "Cancelled at counter") }
                                                message = "Cancelled ${job.jobNumber}."
                                                refreshAll()
                                            } catch (ex: Exception) {
                                                errorMsg = ex.message ?: "Cancel failed."
                                            }
                                        }
                                    },
                                ) { Text("Cancel") }
                            }
                        }
                    }
                }
            }

            AppUpdateSection()
        }
    }
}
