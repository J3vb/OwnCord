package com.owncord.client

import android.app.Application
import android.content.Intent
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.appcompat.app.AppCompatActivity
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

@RunWith(RobolectricTestRunner::class)
class RenderGoneClientTest {
  private fun goneDetail(didCrash: Boolean, priority: Int): RenderProcessGoneDetail =
    object : RenderProcessGoneDetail() {
      override fun didCrash(): Boolean = didCrash
      override fun rendererPriorityAtExit(): Int = priority
    }

  @Test
  fun handlesCrashByLoggingStoppingCallDestroyingWebViewAndFinishingActivity() {
    val activity = Robolectric.buildActivity(AppCompatActivity::class.java).get()
    val logFile = File(activity.cacheDir, "render-gone-crash.log").apply { delete() }
    NativeLog.setPath(activity, logFile.absolutePath)

    val container = FrameLayout(activity)
    val webView = WebView(activity)
    container.addView(webView)
    webView.webViewClient = WebViewClient()
    RenderGoneClient.wrap(webView)

    val handled = webView.webViewClient.onRenderProcessGone(webView, goneDetail(didCrash = true, priority = 2))

    assertTrue(handled)
    assertNull(webView.parent)
    assertTrue(shadowOf(webView).wasDestroyCalled())
    assertTrue(activity.isFinishing)

    val stopped: Intent = shadowOf(activity.application as Application).nextStoppedService
    assertEquals(CallService::class.java.name, stopped.component?.className)

    val logged = logFile.readText()
    assertTrue(
      logged,
      logged.contains("[webview] render process gone: process=renderer reason=crashed priority=important"),
    )
  }

  @Test
  fun invokesCustomRecoveryCallbackAndReturnsTrueOnOomKill() {
    val activity = Robolectric.buildActivity(AppCompatActivity::class.java).get()
    val logFile = File(activity.cacheDir, "render-gone-kill.log").apply { delete() }
    NativeLog.setPath(activity, logFile.absolutePath)

    val webView = WebView(activity)
    webView.webViewClient = WebViewClient()
    var callbackView: WebView? = null
    var callbackCrash: Boolean? = null
    RenderGoneClient.wrap(webView) { view, didCrash ->
      callbackView = view
      callbackCrash = didCrash
    }

    val handled = webView.webViewClient.onRenderProcessGone(webView, goneDetail(didCrash = false, priority = 0))

    assertTrue(handled)
    assertTrue(shadowOf(webView).wasDestroyCalled())
    assertEquals(webView, callbackView)
    assertEquals(false, callbackCrash)
    assertTrue(
      logFile.readText().contains("[webview] render process gone: process=renderer reason=killed priority=waived"),
    )
  }
}
