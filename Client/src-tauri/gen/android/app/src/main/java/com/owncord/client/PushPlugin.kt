package com.owncord.client

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.UnifiedPush
import org.unifiedpush.android.connector.data.PushEndpoint

@InvokeArg
class PushRegisterArgs {
  var instance: String = ""
  var vapid: String = ""
  var serverName: String = ""
  var title: String = ""
  var body: String = ""
  // The ring a call's push shows while no page runs.
  var ring: ShowRingArgs = ShowRingArgs()
}

@InvokeArg
class PushInstanceArgs {
  var instance: String = ""
}

@InvokeArg
class HostPushArgs {
  var host: String = ""
}

@InvokeArg
class PushChooseArgs {
  var distributor: String = ""
}

// Between the push app (the distributor, e.g. ntfy) and the page. A
// registration's answer comes back through OwnCordPushService, possibly after
// the page asked, so the page's call waits here for it. One registration per
// server (the instance is the server's host). Everything runs on the main
// thread.
object PushHub {
  private const val REGISTER_TIMEOUT_MS = 20_000L
  private val main = Handler(Looper.getMainLooper())
  private val pending = HashMap<String, Pair<Invoke, Runnable>>()

  // The plugin of the running page, if there is one, for events.
  var plugin: PushPlugin? = null

  fun await(instance: String, invoke: Invoke) {
    take(instance)?.reject(PushErrors.SUPERSEDED)
    val timeout = Runnable { take(instance)?.reject(PushErrors.TIMEOUT) }
    pending[instance] = invoke to timeout
    main.postDelayed(timeout, REGISTER_TIMEOUT_MS)
  }

  fun endpoint(instance: String, endpoint: PushEndpoint) = main.post {
    val keys = endpoint.pubKeySet
    val invoke = take(instance)
    if (invoke == null) {
      // The push app moved this server's registration by itself: the page
      // sends the new one to the server at its next sign-in, or now.
      plugin?.trigger("endpoint", JSObject().put("instance", instance))
      return@post
    }
    if (keys == null) {
      invoke.reject(PushErrors.NO_KEYS)
      return@post
    }
    invoke.resolve(
      JSObject()
        .put("endpoint", endpoint.url)
        .put("p256dh", keys.pubKey)
        .put("auth", keys.auth),
    )
  }

  fun failed(instance: String, reason: FailedReason) = main.post {
    take(instance)?.reject(PushErrors.FAILED_PREFIX + reason.name)
  }

  fun unregistered(instance: String) = main.post {
    take(instance)?.reject(PushErrors.UNREGISTERED)
    plugin?.trigger("unregistered", JSObject().put("instance", instance))
  }

  private fun take(instance: String): Invoke? {
    val entry = pending.remove(instance) ?: return null
    main.removeCallbacks(entry.second)
    return entry.first
  }
}

object PushErrors {
  const val NO_DISTRIBUTOR = "NO_DISTRIBUTOR"
  const val CHOOSE_DISTRIBUTOR = "CHOOSE_DISTRIBUTOR"
  const val SUPERSEDED = "SUPERSEDED"
  const val TIMEOUT = "TIMEOUT"
  const val NO_KEYS = "NO_KEYS"
  const val UNREGISTERED = "UNREGISTERED"
  const val BAD_KEY = "BAD_KEY"
  const val NO_SLOT = "NO_SLOT"
  const val FAILED_PREFIX = "FAILED_"
}

// Push for a closed app through UnifiedPush: the user's push app (ntfy, or any
// other distributor) holds the connection, and OwnCordPushService shows what
// arrives. No Google service is involved. The page registers each server it
// signs in to, sends the endpoint and keys to that server, and unregisters on
// sign-out.
@TauriPlugin
open class PushPlugin(private val activity: Activity) : Plugin(activity) {
  private val context: Context = activity.applicationContext
  // Notification tap that started the app: held until the webview registers
  // its "push" event listener.
  private var pendingOpenInstance: String? = null

  override fun load(webView: WebView) {
    super.load(webView)
    PushHub.plugin = this
    pendingOpenInstance = takeOpenIntent(activity)
  }

  @Command
  override fun registerListener(invoke: Invoke) {
    super.registerListener(invoke)
    flushPendingOpen()
  }

  internal open fun hasPushListener(): Boolean = hasListener(PUSH_EVENT)

  internal open fun emitPushEvent(data: JSObject) {
    trigger(PUSH_EVENT, data)
  }

  internal fun flushPendingOpen() {
    val instance = pendingOpenInstance ?: return
    if (!hasPushListener()) return
    pendingOpenInstance = null
    emitPushEvent(openPayload(instance))
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    val instance = openInstanceFrom(intent) ?: return
    emitOrQueueOpen(instance)
  }

  override fun onResume(activity: AppCompatActivity) {
    super.onResume(activity)
    val instance = takeOpenIntent(activity) ?: return
    emitOrQueueOpen(instance)
  }

  // Back from the push app's install page, or from choosing one: the page
  // looks again and registers by itself. Do NOT clear all notifications here:
  // signing into or resuming Server A must leave Server B's unread alert up.
  public override fun onResume() {
    super.onResume()
    trigger("resume", JSObject())
  }

  override fun onDestroy(activity: AppCompatActivity) {
    if (PushHub.plugin === this) PushHub.plugin = null
  }

  private fun emitOrQueueOpen(instance: String) {
    if (hasPushListener()) {
      emitPushEvent(openPayload(instance))
    } else {
      pendingOpenInstance = instance
    }
  }

  private fun takeOpenIntent(target: Activity): String? {
    val instance = openInstanceFrom(target.intent) ?: return null
    target.intent = Intent(Intent.ACTION_MAIN)
    return instance
  }

  private fun openInstanceFrom(intent: Intent?): String? {
    if (intent == null) return null
    if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return null
    if (intent.action != PushAlerts.ACTION_OPEN) return null
    return intent.getStringExtra(PushAlerts.EXTRA_INSTANCE)?.takeIf { it.isNotEmpty() }
  }

  private fun openPayload(instance: String): JSObject = JSObject().apply {
    put("kind", "open")
    put("instance", instance)
  }

  @Command
  fun status(invoke: Invoke) {
    val list = JSArray()
    UnifiedPush.getDistributors(context).forEach { pkg ->
      list.put(JSObject().put("id", pkg).put("name", label(pkg)))
    }
    invoke.resolve(
      JSObject()
        .put("distributors", list)
        .put("current", UnifiedPush.getSavedDistributor(context)),
    )
  }

  @Command
  fun choose(invoke: Invoke) {
    val args = invoke.parseArgs(PushChooseArgs::class.java)
    if (args.distributor !in UnifiedPush.getDistributors(context)) {
      invoke.reject(PushErrors.NO_DISTRIBUTOR)
      return
    }
    UnifiedPush.saveDistributor(context, args.distributor)
    invoke.resolve()
  }

  @Command
  fun register(invoke: Invoke) {
    val args = invoke.parseArgs(PushRegisterArgs::class.java)
    val problem = ensureDistributor()
    if (problem != null) {
      invoke.reject(problem)
      return
    }
    if (!PushStore.save(context, args.instance, args.title, args.body)) {
      invoke.reject(PushErrors.NO_SLOT)
      return
    }
    PushStore.saveRing(context, args.instance, args.ring)
    PushHub.await(args.instance, invoke)
    try {
      UnifiedPush.register(context, args.instance, args.serverName, args.vapid)
    } catch (error: Exception) {
      // A key the connector refuses: the server's, not the user's, to fix.
      PushHub.failed(args.instance, FailedReason.VAPID_REQUIRED)
      NativeLog.warn("push register refused: ${error.javaClass.simpleName}")
    }
  }

  @Command
  fun unregister(invoke: Invoke) {
    val args = invoke.parseArgs(PushInstanceArgs::class.java)
    PushAlerts.clear(context, args.instance)
    PushStore.forget(context, args.instance)
    try {
      UnifiedPush.unregister(context, args.instance)
    } catch (error: Exception) {
      NativeLog.warn("push unregister failed: ${error.javaClass.simpleName}")
    }
    invoke.resolve()
  }

  @Command
  fun clearInstance(invoke: Invoke) {
    val args = invoke.parseArgs(PushInstanceArgs::class.java)
    PushAlerts.clear(context, args.instance)
    invoke.resolve()
  }

  @Command
  fun unregisterHost(invoke: Invoke) {
    val args = invoke.parseArgs(HostPushArgs::class.java)
    for (instance in PushStore.instancesForHost(context, args.host)) {
      PushAlerts.clear(context, instance)
      PushStore.forget(context, instance)
      try {
        UnifiedPush.unregister(context, instance)
      } catch (error: Exception) {
        NativeLog.warn("push unregisterHost failed: ${error.javaClass.simpleName}")
      }
    }
    invoke.resolve()
  }

  // The saved push app, else the only one installed; null when it is set.
  private fun ensureDistributor(): String? {
    if (UnifiedPush.getSavedDistributor(context) != null) return null
    val all = UnifiedPush.getDistributors(context)
    return when (all.size) {
      0 -> PushErrors.NO_DISTRIBUTOR
      1 -> {
        UnifiedPush.saveDistributor(context, all.first())
        null
      }
      else -> PushErrors.CHOOSE_DISTRIBUTOR
    }
  }

  private fun label(pkg: String): String =
    try {
      val pm = context.packageManager
      pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
    } catch (_: PackageManager.NameNotFoundException) {
      pkg
    }

  private companion object {
    const val PUSH_EVENT = "push"
  }
}
