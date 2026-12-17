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
class PushHostArgs {
  var host: String = ""
}

@InvokeArg
class PushLiveArgs {
  // Empty: the page is signed in nowhere.
  var instance: String = ""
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

  // The registration the page is signed in to now, or null. The page talks
  // to one server at a time, so while the app is on screen only this one's
  // pushes are the page's to show; another server's still show as when the
  // app is closed. Read off the main thread, by the push service.
  @Volatile var live: String? = null

  fun await(instance: String, invoke: Invoke) {
    take(instance)?.reject(PushErrors.SUPERSEDED)
    val timeout = Runnable { take(instance)?.reject(PushErrors.TIMEOUT) }
    pending[instance] = invoke to timeout
    main.postDelayed(timeout, REGISTER_TIMEOUT_MS)
  }

  // The endpoint and keys each registration last reported, so a push app
  // that answers one registration more than once is heard only once.
  private val lastEndpoint = HashMap<String, String>()

  fun endpoint(instance: String, endpoint: PushEndpoint) = main.post {
    val keys = endpoint.pubKeySet
    val seen = "${endpoint.url}\n${keys?.pubKey}\n${keys?.auth}"
    val repeat = lastEndpoint.put(instance, seen) == seen
    val invoke = take(instance)
    if (invoke == null) {
      if (repeat) return@post
      // The push app moved this server's registration by itself: the page
      // sends the new endpoint and keys to the server.
      val event = JSObject().put("instance", instance)
      if (keys != null) {
        event.put("endpoint", endpoint.url).put("p256dh", keys.pubKey).put("auth", keys.auth)
      }
      plugin?.trigger("endpoint", event)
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

  // The page dropped the registration: its next endpoint is news again.
  fun forget(instance: String) = main.post { lastEndpoint.remove(instance) }

  fun unregistered(instance: String) = main.post {
    lastEndpoint.remove(instance)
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
class PushPlugin(private val activity: Activity) : Plugin(activity) {
  private val context: Context = activity.applicationContext

  // A tap on a push notification that started or reached the app before the
  // page listened: the server it was for, told once the page listens. Taps
  // arrive on the main thread and the page starts listening on a command
  // thread, so it is only touched under this plugin's lock.
  private var heldOpen: String? = null

  // Holds the tap when the page is not listening yet; false when it is, and
  // the caller tells it now. Checked and held under one lock, so a listener
  // that starts meanwhile always takes the held tap.
  @Synchronized
  private fun holdOpenUnlessHeard(instance: String): Boolean {
    if (hasListener(OPEN_EVENT)) return false
    heldOpen = instance
    return true
  }

  @Synchronized
  private fun takeHeldOpen(): String? {
    val held = heldOpen
    heldOpen = null
    return held
  }

  override fun load(webView: WebView) {
    super.load(webView)
    PushHub.plugin = this
    // A new activity after the last one ended: events go to the page again,
    // and a tap that started it is heard.
    HostScreen.follow { shown, _ ->
      PushHub.plugin = this
      if (shown !== activity && LaunchIntent.isNew(shown.intent, HostScreen.restored(shown))) {
        opened(shown.intent)
      }
    }
    // Reopened from recents, or rebuilt from saved state, the activity gets
    // the intent that first started it again: that tap was acted on then.
    if (LaunchIntent.isNew(activity.intent, HostScreen.restored(activity as? AppCompatActivity))) {
      opened(activity.intent)
    }
  }

  @Command
  override fun registerListener(invoke: Invoke) {
    super.registerListener(invoke)
    if (!hasListener(OPEN_EVENT)) return
    val held = takeHeldOpen() ?: return
    trigger(OPEN_EVENT, JSObject().put("instance", held))
  }

  // A tap on a push notification while the app runs.
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    opened(intent)
  }

  // The page switches to the tapped server. Only a tap on this phone's own
  // notice for a server it still registers for: the activity is exported, so
  // any app can send this action, but only the notice holds its secret.
  private fun opened(intent: Intent?) {
    val instance = PushOpen.instanceOf(intent?.action, intent?.getStringExtra(PushAlerts.EXTRA_INSTANCE))
      ?: return
    if (!PushStore.isOwnTap(context, instance, intent?.getStringExtra(PushAlerts.EXTRA_TAP))) return
    if (!holdOpenUnlessHeard(instance)) trigger(OPEN_EVENT, JSObject().put("instance", instance))
  }

  // Back from the push app's install page, or from choosing one: the page
  // looks again and registers by itself. The app is on screen now, so the
  // push notifications of the server the page is on go: the page shows what
  // is new there. Other servers' stay.
  override fun onResume() {
    PushHub.live?.let { PushAlerts.clear(context, it) }
    trigger("resume", JSObject())
  }

  // A configuration change rebuilds the activity at once: keep the events.
  override fun onDestroy(activity: AppCompatActivity) {
    if (activity.isChangingConfigurations || HostScreen.superseded(activity)) return
    if (PushHub.plugin === this) PushHub.plugin = null
  }

  // The page signed in to a server (its registration), or out of it.
  @Command
  fun setLive(invoke: Invoke) {
    val args = invoke.parseArgs(PushLiveArgs::class.java)
    val live = args.instance.ifEmpty { null }
    PushHub.live = live
    if (live != null && PushAlerts.appOnScreen()) PushAlerts.clear(context, live)
    invoke.resolve()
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
    drop(args.instance)
    invoke.resolve()
  }

  // A saved server removed, or its sign-in refused: every account's
  // registration on it goes, so none holds a slot or the push app's endpoint.
  @Command
  fun unregisterHost(invoke: Invoke) {
    val args = invoke.parseArgs(PushHostArgs::class.java)
    for (instance in PushStore.instancesForHost(context, args.host)) drop(instance)
    invoke.resolve()
  }

  private fun drop(instance: String) {
    PushHub.forget(instance)
    PushAlerts.clear(context, instance)
    PushAttention.clear(context, instance)
    PushJoinAlarm.clear(context, instance)
    PushStore.forget(context, instance)
    try {
      UnifiedPush.unregister(context, instance)
    } catch (error: Exception) {
      NativeLog.warn("push unregister failed: ${error.javaClass.simpleName}")
    }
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
    const val OPEN_EVENT = "open"
  }
}
