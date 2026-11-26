package org.lilfeelz.swole

import android.annotation.SuppressLint
import android.content.Intent
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors

// Thin shell: serves the bundled UI from app assets over https://appassets.androidplatform.net.
class MainActivity : ComponentActivity() {
    private lateinit var webView: WebView
    private var pendingSaveText: String? = null
    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val maxBundleBytes = 10 * 1024 * 1024

    private val createDocLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val text = pendingSaveText
        pendingSaveText = null
        if (result.resultCode != RESULT_OK || text == null) return@registerForActivityResult
        val uri = result.data?.data ?: return@registerForActivityResult
        ioExecutor.execute {
            try {
                val stream = try {
                    contentResolver.openOutputStream(uri, "wt")
                } catch (_: Exception) {
                    contentResolver.openOutputStream(uri)
                }
                stream?.use { it.write(text.toByteArray(Charsets.UTF_8)) }
            } catch (_: Exception) {
                runOnUiThread {
                    Toast.makeText(this, "Failed to save file", Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    private val openDocLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        if (result.resultCode != RESULT_OK) return@registerForActivityResult
        val uri = result.data?.data ?: return@registerForActivityResult
        ioExecutor.execute {
            try {
                val bytes = contentResolver.openInputStream(uri)?.use { input ->
                    val buf = ByteArray(8192)
                    val out = ByteArrayOutputStream()
                    var total = 0
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        total += n
                        if (total > maxBundleBytes) {
                            runOnUiThread {
                                Toast.makeText(this, "File too large to import", Toast.LENGTH_SHORT).show()
                            }
                            return@execute
                        }
                        out.write(buf, 0, n)
                    }
                    out.toByteArray()
                } ?: return@execute
                val text = bytes.toString(Charsets.UTF_8)
                val quoted = JSONObject.quote(text)
                    .replace("\u2028", "\\u2028")
                    .replace("\u2029", "\\u2029")
                runOnUiThread {
                    webView.evaluateJavascript(
                        "window.__swoleImport && window.__swoleImport($quoted)",
                        null,
                    )
                }
            } catch (_: Exception) {
                runOnUiThread {
                    Toast.makeText(this, "Failed to read file", Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    private inner class SwoleBridge {
        @JavascriptInterface
        fun saveFile(name: String, text: String) {
            runOnUiThread {
                pendingSaveText = text
                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "application/json"
                    putExtra(Intent.EXTRA_TITLE, name.ifBlank { "swole-backup.json" })
                }
                createDocLauncher.launch(intent)
            }
        }

        @JavascriptInterface
        fun openFile() {
            runOnUiThread {
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                }
                openDocLauncher.launch(intent)
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        webView = WebView(this)
        setContentView(webView)

        val assets = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        webView.settings.javaScriptEnabled = true
        webView.settings.domStorageEnabled = true
        webView.settings.allowFileAccess = false
        webView.settings.allowContentAccess = false
        webView.webChromeClient = WebChromeClient()
        webView.webViewClient = object : WebViewClientCompat() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
            ): WebResourceResponse? = assets.shouldInterceptRequest(request.url)
        }
        webView.addJavascriptInterface(SwoleBridge(), "SwoleAndroid")

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) webView.goBack() else finish()
            }
        })
        webView.loadUrl("https://appassets.androidplatform.net/assets/index.html")
    }

    override fun onDestroy() {
        ioExecutor.shutdown()
        super.onDestroy()
    }
}
