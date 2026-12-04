package com.owncord.client

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import android.view.WindowManager
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class SetCallArgs {
  var active: Boolean = false
  var camera: Boolean = false
  var videoOnScreen: Boolean = false
  var mic: String = CallFace.LIVE
  var text: String = ""
  var micLabel: String? = null
  var leaveLabel: String = ""
}

// What the webview last asked for, and what a new ask changes. Apart from the
// plugin so the rules run in a JVM test.
class CallWants {
  enum class Service { KEEP, START, STOP }

  class Step(val service: Service, val screenOn: Boolean, val renotify: Boolean)

  var active = false
    private set
  var camera = false
    private set
  var face = CallFace.PLAIN
    private set

  // The service is started (again) for what it has to know: a call, its
  // camera, or a start that did not take. A picture coming on screen or
  // leaving it changes the screen only, and a running service is left alone:
  // a restart goes through Android's foreground-service rules once more.
  //
  // New words or buttons for the notification (the microphone was muted) are
  // not a reason to start it again either: a service left running writes its
  // notification again, and one that starts reads them as it starts.
  fun take(
    active: Boolean,
    camera: Boolean,
    videoOnScreen: Boolean,
    running: Boolean,
    face: CallFace = this.face,
  ): Step {
    val changed = active != this.active || camera != this.camera
    val newFace = face != this.face
    this.active = active
    this.camera = camera
    this.face = face
    val service = when {
      active && (changed || !running) -> Service.START
      !active && (changed || running) -> Service.STOP
      else -> Service.KEEP
    }
    return Step(service, active && videoOnScreen, active && newFace && service == Service.KEEP)
  }
}

// The webview's half of CallService: starts it when a call begins (the user
// just tapped Join, so the app is in front, which Android requires), updates
// it when the camera goes on or off, and stops it when the call ends.
//
// On a first call the mic (or camera) permission is asked only after the
// join, and Android refuses a microphone service without it (falling back to
// mediaPlayback for listen-only or pre-permission calls). The wanted state is
// kept, and the service upgrades when the app comes back from the permission
// dialog (onResume), still in front.
//
// It also keeps the screen on while the call shows a camera or a stream.
//
// And it is where the call notifications' buttons come in: the service's own
// (Mute, Unmute, Leave) and the incoming call's (CallRing: Accept, Decline, a
// tap on it). Each reaches the webview as an `action` event, and the webview
// acts on it: this side only shows and takes down, and holds no call.
@TauriPlugin
class CallServicePlugin(private val activity: Activity) : Plugin(activity) {
  private val wants = CallWants()
  private val buttons = CallRingState.buttons
  // Accept or a tap on a ring that started the app: held until the webview
  // listens for actions, which it does only after this plugin loaded.
  private var launchAction: JSObject? = null
  private var started = false
  private var startedWithMic = false
  private var startedWithCamera = false
  private var screenKeptOn = false

  // The activity on screen, whose window holds the screen flag. Android
  // builds a new one when a system setting changes that the app does not
  // take in place, and this plugin stays.
  private var shownIn: Activity = activity

  internal var appVisible: () -> Boolean = {
    ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
  }

  override fun load(webView: WebView) {
    super.load(webView)
    CallActionReceiver.sink = { intent -> pressed(intent, throughActivity = false) }
    // Reopened from recents, the activity gets the intent that first started it
    // again: that press was acted on then.
    val launch = shownIn.intent
    val fromHistory = launch != null && (launch.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0
    launchAction = if (fromHistory) null else actionOf(launch, throughActivity = true)
  }

  // The webview starts listening: an action that started the app goes now.
  @Command
  override fun registerListener(invoke: Invoke) {
    super.registerListener(invoke)
    val held = launchAction ?: return
    if (!hasListener(ACTION_EVENT)) return
    launchAction = null
    trigger(ACTION_EVENT, held)
  }

  // Accept, and a tap on the ring, open the app and arrive here.
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    pressed(intent, throughActivity = true)
  }

  private fun pressed(intent: Intent, throughActivity: Boolean) {
    val payload = actionOf(intent, throughActivity) ?: return
    trigger(ACTION_EVENT, payload)
  }

  // What the webview hears of a press, or null for an intent that is no call
  // button of ours. A decline takes the ring down here.
  private fun actionOf(intent: Intent?, throughActivity: Boolean): JSObject? {
    // Every intent that reaches the activity comes by here: one that is not a
    // call button is not this plugin's to read.
    if (intent == null || !CallActions.names(intent.action)) return null
    val channelId =
      if (intent.hasExtra(CallActions.EXTRA_CHANNEL)) intent.getLongExtra(CallActions.EXTRA_CHANNEL, 0)
      else null
    val token = intent.getStringExtra(CallActions.EXTRA_TOKEN)
    val event = buttons.read(intent.action, channelId, token, throughActivity) ?: return null
    if (event.kind == CallEvent.LEAVE) {
      started = false
      startedWithCamera = false
      startedWithMic = false
      CallService.stop(shownIn.applicationContext)
    }
    val instance = intent.getStringExtra(CallActions.EXTRA_INSTANCE)
    // Declined: it stops ringing at once, whatever the webview is doing. An
    // accepted ring stays up until the webview has joined or said why not.
    if (event.kind == CallEvent.DECLINE && event.channelId != null) {
      CallRing.applyDismissal(
        shownIn.applicationContext,
        buttons.ringDismiss(event.channelId, instance),
      )
    }
    // Accepted from a push the page never heard: the page joins once it is
    // signed in, which can take seconds, and must not do so under a ringtone.
    val pushed = instance != null
    if (pushed && event.kind == CallEvent.ACCEPT && event.channelId != null) {
      CallRing.applyDismissal(
        shownIn.applicationContext,
        buttons.ringDismiss(event.channelId, instance),
      )
    }
    NativeLog.info(ExitInfo.callButton(event.kind))
    val payload = JSObject()
    payload.put("kind", event.kind)
    if (event.channelId != null) payload.put("channelId", event.channelId)
    if (instance != null) payload.put("instance", instance)
    return payload
  }

  @Command
  fun showRing(invoke: Invoke) {
    val args = invoke.parseArgs(ShowRingArgs::class.java)
    val context = shownIn.applicationContext
    val refusal = try {
      val channel = CallRing.channel(context, args)
      if (CallRing.shows(context, channel)) {
        CallRing.post(context, args, channel, buttons.ringUp(args.channelId, args, instance = null))
        CallRingState.pushOwner = null
        null
      } else {
        "notifications are off"
      }
    } catch (e: Exception) {
      e.toString()
    }
    if (refusal == null) {
      NativeLog.info(ExitInfo.callRingShown(args.quiet))
      invoke.resolve()
      return
    }
    // Refused: the webview rings by itself then, as it does with the app in
    // front, so nothing of this ring may stay up here (it was shown before
    // and could not be shown again).
    CallRing.applyDismissal(context, buttons.ringDismiss(args.channelId, instance = null))
    invoke.reject("call ring: $refusal")
  }

  @Command
  fun clearRing(invoke: Invoke) {
    val args = invoke.parseArgs(ClearRingArgs::class.java)
    CallRing.applyDismissal(
      shownIn.applicationContext,
      buttons.ringDismiss(args.channelId, instance = null),
    )
    invoke.resolve()
  }

  @Command
  fun setCall(invoke: Invoke) {
    val args = invoke.parseArgs(SetCallArgs::class.java)
    val face = CallFace(args.mic, args.text, args.micLabel, args.leaveLabel)
    val running = if (args.active) started && CallService.isRunning else started || CallService.isRunning
    val step = wants.take(args.active, args.camera, args.videoOnScreen, running, face)
    keepScreenOn(step.screenOn)
    CallService.face = face
    if (step.renotify) CallService.refresh()
    try {
      when (step.service) {
        CallWants.Service.START -> startIfAllowed(force = true)
        CallWants.Service.STOP -> {
          started = false
          startedWithCamera = false
          startedWithMic = false
          CallService.stop(shownIn.applicationContext)
        }
        CallWants.Service.KEEP -> {}
      }
      invoke.resolve()
    } catch (e: Exception) {
      // Android 12+ refuses a start from the background (a reconnect while
      // the app is hidden); the call itself carries on.
      invoke.reject("call service: $e", e)
    }
  }

  // On the window, not on the web view: the web view sets its own view's
  // keep-screen-on for a playing video by rules that differ between its
  // versions, and Android adds the two up.
  private fun keepScreenOn(on: Boolean) {
    if (on == screenKeptOn) return
    screenKeptOn = on
    NativeLog.info(ExitInfo.screenKeptOn(on))
    applyScreenFlag()
  }

  private fun applyScreenFlag() {
    val on = screenKeptOn
    val window = shownIn.window
    shownIn.runOnUiThread {
      val flag = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
      if (on) window.addFlags(flag) else window.clearFlags(flag)
    }
  }

  // A new activity starts with a window that holds no flag.
  override fun onResume(activity: AppCompatActivity) {
    CallActionReceiver.sink = { intent -> pressed(intent, throughActivity = false) }
    if (activity === shownIn) return
    shownIn = activity
    if (screenKeptOn) applyScreenFlag()
  }

  override fun onResume() {
    super.onResume()
    CallActionReceiver.sink = { intent -> pressed(intent, throughActivity = false) }
    if (!wants.active) return
    val micNowAllowed = granted(Manifest.permission.RECORD_AUDIO)
    val cameraNowAllowed = wants.camera && granted(Manifest.permission.CAMERA)
    if (started && startedWithMic == micNowAllowed && startedWithCamera == cameraNowAllowed) return
    try {
      startIfAllowed(force = false)
    } catch (e: Exception) {
      // Same as above: the call goes on without the background keep-alive.
      Log.w("OwnCordCall", "call service start after resume refused: $e")
    }
  }

  override fun onDestroy(activity: AppCompatActivity) {
    if (activity === shownIn && !activity.isChangingConfigurations) {
      wants.take(
        active = false,
        camera = false,
        videoOnScreen = false,
        running = started,
        face = CallFace.PLAIN,
      )
      keepScreenOn(false)
      started = false
      startedWithCamera = false
      startedWithMic = false
      CallActionReceiver.sink = null
      CallService.stop(activity.applicationContext)
    }
  }

  private fun startIfAllowed(force: Boolean) {
    val mic = granted(Manifest.permission.RECORD_AUDIO)
    val camera = wants.camera && granted(Manifest.permission.CAMERA)
    val visible = appVisible()
    // Never start a brand-new foreground service from the background (Android 12+
    // throws ForegroundServiceStartNotAllowedException). Wait for onResume().
    if (!visible && !started) {
      started = false
      startedWithMic = false
      startedWithCamera = false
      return
    }
    // If already running while hidden and camera turned off, step down FGS types
    // immediately so CAMERA attribution is released (A9).
    if (!visible && started) {
      if (!wants.camera && startedWithCamera) {
        CallService.start(shownIn.applicationContext, false)
        startedWithCamera = false
      }
      return
    }
    if (!force && started && startedWithMic == mic && startedWithCamera == camera) return
    CallService.start(shownIn.applicationContext, wants.camera)
    started = true
    startedWithMic = mic
    startedWithCamera = camera
    askForCallPermissionsOnce()
  }

  private fun granted(permission: String): Boolean =
    shownIn.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

  // Asked together, once, so they never cut across the webview's own mic
  // prompt (Android drops one of two overlapping asks). Persisted so denied
  // prompts are not repeated on every cold start. Without notifications the
  // service still runs, but its notification is hidden; without Bluetooth
  // (Android 12+) the webview leaves a Bluetooth headset's mic out of the call.
  private fun askForCallPermissionsOnce() {
    val prefs = shownIn.applicationContext.getSharedPreferences(PREFS_FILE, Context.MODE_PRIVATE)
    if (prefs.getBoolean(PREF_ASKED_CALL_PERMISSIONS, false)) return
    prefs.edit().putBoolean(PREF_ASKED_CALL_PERMISSIONS, true).apply()
    val wanted = mutableListOf<String>()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      wanted += Manifest.permission.POST_NOTIFICATIONS
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      wanted += Manifest.permission.BLUETOOTH_CONNECT
    }
    val missing = wanted.filter { !granted(it) }
    if (missing.isNotEmpty()) {
      shownIn.requestPermissions(missing.toTypedArray(), 41)
    }
  }

  companion object {
    private const val ACTION_EVENT = "action"
    private const val PREFS_FILE = "owncord_call"
    private const val PREF_ASKED_CALL_PERMISSIONS = "asked_call_permissions"
  }
}
