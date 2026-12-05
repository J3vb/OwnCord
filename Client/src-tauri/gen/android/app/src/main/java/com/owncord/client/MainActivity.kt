package com.owncord.client

import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.ViewGroup
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  // Rebuilt from saved state: its intent is the one that first started it.
  var restored = false
    private set

  override fun onCreate(savedInstanceState: Bundle?) {
    // First, so a crash anywhere after it leaves a line in the native log.
    NativeLog.installCrashHandler(this)
    restored = savedInstanceState != null
    // Before super.onCreate, so wry's Back handling is added after it.
    RootBack.install(onBackPressedDispatcher, Build.VERSION.SDK_INT) { moveTaskToBack(true) }
    // Started by a ring's full-screen intent on a locked phone: over the lock
    // screen, with the screen on, while the ring is up.
    RingOverLock.applyTo(this)
    // Light status and navigation bar icons whatever the phone's own light or
    // dark mode: the app draws under both bars, and its default theme is dark,
    // so the system's choice for a light phone (dark icons) would be unreadable.
    // Transparent: the page's own background shows through, with no scrim.
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)
  }

  // Brought back while a ring is up, or after it ended while away. Back from
  // the camera, too: older captures go.
  override fun onResume() {
    super.onResume()
    RingOverLock.applyTo(this)
    CaptureCleanup.startIn(this)
  }

  // The window has the focus back (after the power menu, a dialog, or the
  // keyguard): the page hears the phone's lock again.
  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) DeviceLock.recheck?.invoke()
  }

  // Tauri hands a new intent only to the plugins already loaded. A call
  // button pressed before they are (Accept on a ring, as the app comes back
  // from Recents) is kept for the call service plugin to take as it loads.
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    if (CallActions.names(intent.action)) CallRingState.earlyPresses.offer(intent)
  }

  // Each webview wry builds into this activity: the first, and the one it
  // builds again after the activity was rebuilt.
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    val republish = forwardInsets(webView)
    // The webview client is set just after this, in the same main-thread
    // step, so wrap it on the next one.
    webView.post { RenderGoneClient.wrap(webView, ::onRenderGone) { republish() } }
    HostScreen.shown(this, webView)
  }

  // The renderer died (a crash, or Android took its memory). The webview is
  // dead for good; rebuilding the activity has wry build a new one and load
  // the page again, the way it does on a configuration change. The process
  // and its notifications carry on, but a call ends with the page that held
  // it: the reloaded page tells the call service there is none. False leaves
  // it to Android, which then ends the process.
  private fun onRenderGone(webView: WebView): Boolean {
    if (!renderGone.take(SystemClock.elapsedRealtime())) return false
    (webView.parent as? ViewGroup)?.removeView(webView)
    webView.destroy()
    if (!isFinishing && !isDestroyed) recreate()
    return true
  }

  // System WebView before M136 leaves env(safe-area-inset-*) at 0 under
  // edge-to-edge, so the bars and the camera cutout go to the page as CSS
  // variables too (InsetCss). The webview's own handling still runs first.
  // Returns what sets them again: a reload clears the page's variables.
  private fun forwardInsets(webView: WebView): () -> Unit {
    var last: InsetCss.Insets? = null
    ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
      val result = ViewCompat.onApplyWindowInsets(view, insets)
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val next = InsetCss.Insets(bars.top, bars.right, bars.bottom, bars.left)
      last = next
      publishInsets(webView, next)
      result
    }
    ViewCompat.requestApplyInsets(webView)
    return { last?.let { publishInsets(webView, it) } }
  }

  private fun publishInsets(webView: WebView, insets: InsetCss.Insets) {
    try {
      webView.evaluateJavascript(InsetCss.script(insets, resources.displayMetrics.density), null)
    } catch (e: Exception) {
      NativeLog.warn("insets not forwarded: ${e.javaClass.simpleName}")
    }
  }

  private companion object {
    // Per process: a renderer that keeps dying is left to Android.
    val renderGone = RenderGoneBudget()
  }
}
