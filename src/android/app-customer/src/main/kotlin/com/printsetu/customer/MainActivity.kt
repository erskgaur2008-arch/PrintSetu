package com.printsetu.customer

import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.printsetu.core.common.JobReceipt
import com.printsetu.core.common.PrintSetuFormatters
import com.printsetu.core.common.PublicShop
import com.printsetu.core.common.UploadedDoc
import com.printsetu.core.designsystem.PrintSetuSheet
import com.printsetu.core.designsystem.PrintSetuTheme
import com.printsetu.core.designsystem.StatusPill
import com.printsetu.core.network.PrintSetuApiClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.UUID

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            PrintSetuTheme {
                CustomerAppScreen(this)
            }
        }
    }
}

@Composable
private fun CustomerAppScreen(activity: ComponentActivity) {
    val scope = rememberCoroutineScope()
    var serverUrl by remember { mutableStateOf("https://") }
    var shopSlug by remember { mutableStateOf("demo") }
    var pinHex by remember { mutableStateOf("") }
    var shop by remember { mutableStateOf<PublicShop?>(null) }
    var uploadedDoc by remember { mutableStateOf<UploadedDoc?>(null) }
    var isColour by remember { mutableStateOf(false) }
    var copies by remember { mutableIntStateOf(1) }
    var pageRange by remember { mutableStateOf("all") }
    var receipt by remember { mutableStateOf<JobReceipt?>(null) }
    var liveStatus by remember { mutableStateOf<String?>(null) }
    var errorMsg by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }

    val apiClient = remember(serverUrl, pinHex) {
        PrintSetuApiClient(serverUrl.trim(), pinHex.trim().ifBlank { null })
    }

    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
        if (uri == null || shop == null) return@rememberLauncherForActivityResult
        scope.launch {
            busy = true
            errorMsg = null
            try {
                val (name, mime, bytes) = withContext(Dispatchers.IO) { readPickedFile(activity, uri) }
                val uploaded = withContext(Dispatchers.IO) {
                    apiClient.uploadDocument(shop!!.slug, name, mime, bytes)
                }
                uploadedDoc = uploaded
            } catch (ex: Exception) {
                errorMsg = ex.message ?: "Upload failed."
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
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Text("PrintSetu Customer", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
            Text(
                "Basic printing works in your browser too — no registration required.",
                style = MaterialTheme.typography.bodySmall,
            )

            errorMsg?.let { msg ->
                PrintSetuSheet {
                    StatusPill("Error", isError = true)
                    Text(msg, color = MaterialTheme.colorScheme.error)
                }
            }

            if (shop == null) {
                PrintSetuSheet {
                    Text("Connect to Shop", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                    OutlinedTextField(serverUrl, { serverUrl = it }, label = { Text("Shop HTTPS URL") }, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(shopSlug, { shopSlug = it }, label = { Text("Shop Slug / QR ID") }, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(pinHex, { pinHex = it }, label = { Text("Optional Cert Pin (SHA-256 hex)") }, modifier = Modifier.fillMaxWidth())
                    Button(
                        enabled = !busy && serverUrl.startsWith("https://"),
                        modifier = Modifier.fillMaxWidth(),
                        onClick = {
                            scope.launch {
                                busy = true
                                errorMsg = null
                                try {
                                    shop = withContext(Dispatchers.IO) { apiClient.fetchPublicShop(shopSlug.trim()) }
                                } catch (ex: Exception) {
                                    errorMsg = ex.message ?: "Could not load shop."
                                } finally {
                                    busy = false
                                }
                            }
                        },
                    ) {
                        Text(if (busy) "Connecting…" else "Load Shop Profile")
                    }
                }
            } else if (receipt == null) {
                PrintSetuSheet {
                    Text(shop!!.name, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                    Text(shop!!.address, style = MaterialTheme.typography.bodySmall)
                    OutlinedButton(
                        enabled = !busy,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = { filePicker.launch(arrayOf("application/pdf", "image/jpeg", "image/png")) },
                    ) {
                        Text(uploadedDoc?.let { "${it.fileName} (${it.pageCount} pg)" } ?: "Choose PDF / JPG / PNG")
                    }

                    if (uploadedDoc != null) {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (!isColour) {
                                Button(onClick = { isColour = false }, modifier = Modifier.weight(1f)) { Text("B&W") }
                                OutlinedButton(onClick = { isColour = true }, modifier = Modifier.weight(1f)) { Text("Colour") }
                            } else {
                                OutlinedButton(onClick = { isColour = false }, modifier = Modifier.weight(1f)) { Text("B&W") }
                                Button(onClick = { isColour = true }, modifier = Modifier.weight(1f)) { Text("Colour") }
                            }
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedButton(onClick = { copies = maxOf(1, copies - 1) }) { Text("−") }
                            Text("Copies: $copies", modifier = Modifier.padding(top = 12.dp))
                            OutlinedButton(onClick = { copies = minOf(500, copies + 1) }) { Text("+") }
                        }
                        OutlinedTextField(pageRange, { pageRange = it }, label = { Text("Pages (all or 1-3, 5)") }, modifier = Modifier.fillMaxWidth())

                        Button(
                            enabled = !busy,
                            modifier = Modifier.fillMaxWidth(),
                            onClick = {
                                scope.launch {
                                    busy = true
                                    errorMsg = null
                                    try {
                                        receipt = withContext(Dispatchers.IO) {
                                            apiClient.createQuotedJob(
                                                slug = shop!!.slug,
                                                counterId = null,
                                                idempotencyKey = UUID.randomUUID().toString(),
                                                doc = uploadedDoc!!,
                                                serviceCode = "print",
                                                paperSize = "A4",
                                                colorMode = if (isColour) "colour" else "bw",
                                                duplexMode = "simplex",
                                                copies = copies,
                                                pageRange = pageRange,
                                            )
                                        }
                                    } catch (ex: Exception) {
                                        errorMsg = ex.message ?: "Quote failed."
                                    } finally {
                                        busy = false
                                    }
                                }
                            },
                        ) {
                            Text(if (busy) "Quoting…" else "Get Authoritative Server Quote")
                        }
                    }
                }
            } else {
                PrintSetuSheet {
                    Text("Order ${receipt!!.jobNumber}", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                    StatusPill(PrintSetuFormatters.formatJobStatus(liveStatus ?: receipt!!.status))
                    Text("Total: ${PrintSetuFormatters.formatPaise(receipt!!.quotedAmountPaise, receipt!!.currencyCode)}")
                    if (liveStatus == null && receipt!!.statusToken != null) {
                        Button(
                            enabled = !busy,
                            modifier = Modifier.fillMaxWidth(),
                            onClick = {
                                scope.launch {
                                    busy = true
                                    errorMsg = null
                                    try {
                                        liveStatus = withContext(Dispatchers.IO) {
                                            apiClient.acceptQuote(
                                                receipt!!.jobId,
                                                receipt!!.statusToken!!,
                                                receipt!!.quoteVersion,
                                                receipt!!.quotedAmountPaise,
                                            )
                                        }
                                    } catch (ex: Exception) {
                                        errorMsg = ex.message ?: "Could not confirm order."
                                    } finally {
                                        busy = false
                                    }
                                }
                            },
                        ) {
                            Text("Confirm & Send to Counter")
                        }
                    } else if (receipt!!.statusToken != null) {
                        OutlinedButton(
                            enabled = !busy,
                            modifier = Modifier.fillMaxWidth(),
                            onClick = {
                                scope.launch {
                                    try {
                                        liveStatus = withContext(Dispatchers.IO) {
                                            apiClient.fetchJobStatus(receipt!!.jobId, receipt!!.statusToken!!)
                                        }
                                    } catch (ex: Exception) {
                                        errorMsg = ex.message ?: "Status refresh failed."
                                    }
                                }
                            },
                        ) {
                            Text("Refresh Status")
                        }
                    }
                    OutlinedButton(
                        onClick = {
                            receipt = null
                            uploadedDoc = null
                            liveStatus = null
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text("Print Another File")
                    }
                }
            }
        }
    }
}

private fun readPickedFile(activity: ComponentActivity, uri: Uri): Triple<String, String, ByteArray> {
    val resolver = activity.contentResolver
    val mime = resolver.getType(uri) ?: "application/pdf"
    var name = "document.pdf"
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
            name = cursor.getString(0) ?: name
        }
    }
    val bytes = resolver.openInputStream(uri)?.use { it.readBytes() } ?: ByteArray(0)
    return Triple(name, mime, bytes)
}
