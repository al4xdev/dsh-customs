package com.al4xdev.dshcompanion

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : AppCompatActivity() {

    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private val baseUri: Uri by lazy { Uri.parse(BuildConfig.COMPANION_BASE_URL) }

    private var pendingUrl: String? = null
    private var showingOfflineScreen = false
    private var autoOpenedTailscaleOnce = false
    private var safeTopCssPx = 0
    private var safeBottomCssPx = 0

    private fun injectSafeAreaInsets() {
        val js = "document.documentElement.style.setProperty('--se-safe-top','${safeTopCssPx}px');" +
            "document.documentElement.style.setProperty('--se-safe-bottom','${safeBottomCssPx}px');"
        webView.post { webView.evaluateJavascript(js, null) }
    }

    private val filePickerLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val callback = filePathCallback
        filePathCallback = null
        if (callback == null) return@registerForActivityResult
        val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
        callback.onReceiveValue(uris)
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }

        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)

        rootContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#080B0F"))
        }

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#080B0F"))
            overScrollMode = View.OVER_SCROLL_NEVER
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
            cookieManager.setAcceptThirdPartyCookies(this, true)
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                cacheMode = WebSettings.LOAD_DEFAULT
                mediaPlaybackRequiresUserGesture = false
            }
            addJavascriptInterface(NativeBridge(), "CompanionNative")
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest
                ): Boolean {
                    val uri = request.url
                    if (uri.host == baseUri.host) return false
                    openExternal(uri.toString())
                    return true
                }

                override fun onPageFinished(view: WebView, url: String?) {
                    cookieManager.flush()
                    injectSafeAreaInsets()
                    if (url != null && url.startsWith("https://${baseUri.host}")) {
                        showingOfflineScreen = false
                        pendingUrl = null
                        autoOpenedTailscaleOnce = false
                    }
                }

                override fun onReceivedError(
                    view: WebView,
                    request: WebResourceRequest,
                    error: WebResourceError
                ) {
                    if (!request.isForMainFrame) return
                    val needsVpn = !isVpnActive()
                    showOfflineScreen(needsVpn = needsVpn, launchTailscale = needsVpn && !autoOpenedTailscaleOnce)
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    webView: WebView,
                    filePathCallback: ValueCallback<Array<Uri>>,
                    fileChooserParams: FileChooserParams
                ): Boolean {
                    this@MainActivity.filePathCallback?.onReceiveValue(null)
                    this@MainActivity.filePathCallback = filePathCallback
                    return runCatching {
                        filePickerLauncher.launch(fileChooserParams.createIntent())
                        true
                    }.getOrElse {
                        this@MainActivity.filePathCallback = null
                        false
                    }
                }
            }
        }

        rootContainer.addView(
            webView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )

        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, insets ->
            val sysBars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val density = resources.displayMetrics.density
            safeTopCssPx = (sysBars.top / density).toInt()
            safeBottomCssPx = if (ime.bottom > 0) 0 else (sysBars.bottom / density).toInt()
            view.setPadding(0, 0, 0, ime.bottom)
            injectSafeAreaInsets()
            insets
        }

        setContentView(rootContainer)
        loadFromIntent(intent, fallbackToBase = true)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (showingOfflineScreen) {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                    isEnabled = true
                    return
                }
                webView.evaluateJavascript(
                    "(window.__dshCompanionBack && window.__dshCompanionBack()) ? '1' : '0'"
                ) { result ->
                    if (result != "\"1\"") {
                        if (webView.canGoBack()) {
                            webView.goBack()
                        } else {
                            isEnabled = false
                            onBackPressedDispatcher.onBackPressed()
                            isEnabled = true
                        }
                    }
                }
            }
        })
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        autoOpenedTailscaleOnce = false
        loadFromIntent(intent, fallbackToBase = false)
    }

    override fun onResume() {
        super.onResume()
        if (showingOfflineScreen && isVpnActive()) {
            showingOfflineScreen = false
            val target = pendingUrl ?: BuildConfig.COMPANION_BASE_URL
            webView.loadUrl(target)
        }
    }

    override fun onPause() {
        CookieManager.getInstance().flush()
        super.onPause()
    }

    override fun onDestroy() {
        CookieManager.getInstance().flush()
        filePathCallback?.onReceiveValue(null)
        filePathCallback = null
        webView.destroy()
        super.onDestroy()
    }

    private fun isVpnActive(): Boolean {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return false
        val active = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(active) ?: return false
        return caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
    }

    private fun loadFromIntent(intent: Intent?, fallbackToBase: Boolean) {
        val token = intent?.getStringExtra("token")?.trim()
        val target = when {
            !token.isNullOrEmpty() -> baseUri.buildUpon()
                .appendQueryParameter("token", token)
                .build()
                .toString()
            fallbackToBase -> BuildConfig.COMPANION_BASE_URL
            else -> return
        }
        pendingUrl = target
        if (!isVpnActive()) {
            showOfflineScreen(needsVpn = true, launchTailscale = !autoOpenedTailscaleOnce)
            return
        }
        showingOfflineScreen = false
        webView.loadUrl(target)
    }

    private fun showOfflineScreen(needsVpn: Boolean, launchTailscale: Boolean) {
        showingOfflineScreen = true
        val title = if (needsVpn) "Tailscale disconnected" else "Server unreachable"
        val subtitle = if (needsVpn) {
            "Turn on Tailscale to reach Companion on your tailnet. Returning to this app reconnects automatically."
        } else {
            "Could not reach Companion at dsh.tail37b3d7.ts.net. Make sure the service is running on your PC."
        }
        val html = """
            <!doctype html>
            <html lang="en"><head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
            <style>
              * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
              body {
                margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px;
                background:
                  radial-gradient(circle at 88% 10%, rgba(255,106,26,.22), transparent 44%),
                  radial-gradient(circle at 12% 90%, rgba(56,198,244,.14), transparent 46%),
                  #080B0F;
                color: #F3F6FA; font-family: system-ui, -apple-system, sans-serif;
              }
              .card {
                width: 100%; max-width: 380px; padding: 26px 22px; border-radius: 24px;
                border: 1px solid rgba(255,106,26,.32);
                background: linear-gradient(155deg, rgba(24,33,44,.96), rgba(12,17,24,.98));
                box-shadow: 0 24px 70px rgba(0,0,0,.5);
                display: grid; gap: 14px;
              }
              .orb {
                width: 38px; height: 38px; border-radius: 50%;
                background: radial-gradient(circle at 32% 28%, #E6FFF2 0%, #3DDC84 36%, #0C5F3B 74%, #081218 100%);
                box-shadow: 0 0 0 2px rgba(255,106,26,.65);
              }
              .eyebrow { color: #FF9B5E; font-size: 10px; font-weight: 700; letter-spacing: .16em; text-transform: uppercase; }
              h1 { margin: 0; font-size: 22px; letter-spacing: -.03em; }
              p { margin: 0; font-size: 13.5px; line-height: 1.5; color: #8E9DB0; }
              .actions { display: grid; gap: 10px; margin-top: 6px; }
              button {
                width: 100%; min-height: 50px; border-radius: 16px; font: inherit; font-weight: 700; font-size: 14px; cursor: pointer;
              }
              .primary { border: none; background: #FF6A1A; color: #1A0A02; }
              .secondary { border: 1px solid rgba(148,168,192,.26); background: rgba(16,22,29,.85); color: #F3F6FA; }
            </style></head><body>
              <div class="card">
                <div class="orb"></div>
                <div class="eyebrow">COMPANION • TAILNET</div>
                <h1>$title</h1>
                <p>$subtitle</p>
                <div class="actions">
                  <button class="primary" onclick="CompanionNative.openTailscale()">Open Tailscale</button>
                  <button class="secondary" onclick="CompanionNative.retry()">Try again</button>
                </div>
              </div>
            </body></html>
        """.trimIndent()
        webView.loadDataWithBaseURL("https://offline.local/", html, "text/html", "utf-8", null)

        if (launchTailscale) {
            autoOpenedTailscaleOnce = true
            openTailscaleApp()
        }
    }

    private fun openTailscaleApp() {
        runOnUiThread {
            val launch = packageManager.getLaunchIntentForPackage(TAILSCALE_PACKAGE)
            if (launch != null) {
                launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                runCatching { startActivity(launch) }
            }
        }
    }

    private fun openExternal(url: String) {
        runOnUiThread {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            runCatching { startActivity(intent) }
        }
    }

    inner class NativeBridge {
        @JavascriptInterface
        fun openTailscale() {
            openTailscaleApp()
        }

        @JavascriptInterface
        fun retry() {
            runOnUiThread {
                val target = pendingUrl ?: BuildConfig.COMPANION_BASE_URL
                if (!isVpnActive()) {
                    showOfflineScreen(needsVpn = true, launchTailscale = false)
                } else {
                    showingOfflineScreen = false
                    webView.loadUrl(target)
                }
            }
        }
    }

    companion object {
        private const val TAILSCALE_PACKAGE = "com.tailscale.ipn"
    }
}
