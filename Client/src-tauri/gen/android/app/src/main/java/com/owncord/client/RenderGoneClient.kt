package com.owncord.client

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.graphics.Bitmap
import android.net.http.SslError
import android.os.Message
import android.view.KeyEvent
import android.view.ViewGroup
import android.webkit.ClientCertRequest
import android.webkit.HttpAuthHandler
import android.webkit.RenderProcessGoneDetail
import android.webkit.SafeBrowsingResponse
import android.webkit.SslErrorHandler
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner

// Logs and recovers when the webview's render process goes away (a crash, or
// Android killing it for memory). Every other call goes to the client the app
// set (the generated RustWebViewClient), unchanged. Returning true from
// onRenderProcessGone stops Chromium from killing the whole app process; the
// dead WebView is detached and destroyed and the activity finishes or restarts.
class RenderGoneClient internal constructor(
  private val inner: WebViewClient,
  private val onGone: ((WebView, Boolean) -> Unit)? = null,
) : WebViewClient() {
  companion object {
    fun wrap(webView: WebView, onGone: ((WebView, Boolean) -> Unit)? = null) {
      val current = webView.webViewClient
      if (current is RenderGoneClient) return
      webView.webViewClient = RenderGoneClient(current, onGone)
    }

    private tailrec fun findActivity(context: Context): Activity? = when (context) {
      is Activity -> context
      is ContextWrapper -> findActivity(context.baseContext)
      else -> null
    }
  }

  override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
    val didCrash = detail.didCrash()
    val priority = detail.rendererPriorityAtExit()
    val appContext = view.context.applicationContext ?: view.context
    NativeLog.load(view.context)
    NativeLog.warn(ExitInfo.renderGoneMessage(didCrash, priority))
    CallService.stop(appContext)
    (view.parent as? ViewGroup)?.removeView(view)
    view.destroy()
    if (onGone != null) {
      onGone.invoke(view, didCrash)
    } else {
      recoverActivity(view)
    }
    return true
  }

  private fun recoverActivity(view: WebView) {
    val context = view.context
    val activity = findActivity(context)
    val visible = try {
      ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
    } catch (_: Throwable) {
      false
    }
    if (visible) {
      val component = context.packageManager.getLaunchIntentForPackage(context.packageName)?.component
      if (component != null) {
        context.startActivity(Intent.makeRestartActivityTask(component))
      }
    }
    activity?.finish()
  }

  override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
    inner.shouldInterceptRequest(view, request)

  @Deprecated("Deprecated in Android")
  override fun shouldInterceptRequest(view: WebView, url: String): WebResourceResponse? =
    @Suppress("DEPRECATION") inner.shouldInterceptRequest(view, url)

  override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
    inner.shouldOverrideUrlLoading(view, request)

  @Deprecated("Deprecated in Android")
  override fun shouldOverrideUrlLoading(view: WebView, url: String): Boolean =
    @Suppress("DEPRECATION") inner.shouldOverrideUrlLoading(view, url)

  override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) =
    inner.onPageStarted(view, url, favicon)

  override fun onPageFinished(view: WebView, url: String) = inner.onPageFinished(view, url)

  override fun onLoadResource(view: WebView, url: String) = inner.onLoadResource(view, url)

  override fun onPageCommitVisible(view: WebView, url: String) = inner.onPageCommitVisible(view, url)

  @Deprecated("Deprecated in Android")
  override fun onTooManyRedirects(view: WebView, cancelMsg: Message, continueMsg: Message) =
    @Suppress("DEPRECATION") inner.onTooManyRedirects(view, cancelMsg, continueMsg)

  override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) =
    inner.onReceivedError(view, request, error)

  @Deprecated("Deprecated in Android")
  override fun onReceivedError(view: WebView, errorCode: Int, description: String, failingUrl: String) =
    @Suppress("DEPRECATION") inner.onReceivedError(view, errorCode, description, failingUrl)

  override fun onReceivedHttpError(
    view: WebView,
    request: WebResourceRequest,
    errorResponse: WebResourceResponse,
  ) = inner.onReceivedHttpError(view, request, errorResponse)

  override fun onFormResubmission(view: WebView, dontResend: Message, resend: Message) =
    inner.onFormResubmission(view, dontResend, resend)

  override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) =
    inner.doUpdateVisitedHistory(view, url, isReload)

  override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) =
    inner.onReceivedSslError(view, handler, error)

  override fun onReceivedClientCertRequest(view: WebView, request: ClientCertRequest) =
    inner.onReceivedClientCertRequest(view, request)

  override fun onReceivedHttpAuthRequest(
    view: WebView,
    handler: HttpAuthHandler,
    host: String,
    realm: String,
  ) = inner.onReceivedHttpAuthRequest(view, handler, host, realm)

  override fun shouldOverrideKeyEvent(view: WebView, event: KeyEvent): Boolean =
    inner.shouldOverrideKeyEvent(view, event)

  override fun onUnhandledKeyEvent(view: WebView, event: KeyEvent) = inner.onUnhandledKeyEvent(view, event)

  override fun onScaleChanged(view: WebView, oldScale: Float, newScale: Float) =
    inner.onScaleChanged(view, oldScale, newScale)

  override fun onReceivedLoginRequest(view: WebView, realm: String, account: String?, args: String) =
    inner.onReceivedLoginRequest(view, realm, account, args)

  override fun onSafeBrowsingHit(
    view: WebView,
    request: WebResourceRequest,
    threatType: Int,
    callback: SafeBrowsingResponse,
  ) = inner.onSafeBrowsingHit(view, request, threatType, callback)
}
