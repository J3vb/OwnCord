package com.owncord.client

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.PowerManager
import android.util.Log
import android.view.WindowManager
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.Lifecycle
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

  // The service is started (again) for what it has to know: a call, a camera
  // it does not cover yet, or a start that did not take. A picture coming on
  // screen or leaving it changes the screen only, and a running service is
  // left alone: a restart goes through Android's foreground-service rules
  // once more.
  //
  // A camera that goes off needs no restart to keep the call: a service that
  // covers the camera covers a call without one. It is narrowed only with the
  // app in front. From the background (the camera paused as the user left)
  // Android may refuse the start, or let it through and then refuse the
  // microphone, and either is worse than keeping the wider service.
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
    inFront: Boolean = true,
    runningCamera: Boolean = false,
  ): Step {
    val callChanged = active != this.active
    val cameraOn = camera && !this.camera
    val cameraOff = !camera && this.camera
    val newFace = face != this.face
    this.active = active
    this.camera = camera
    this.face = face
    val service = when {
      active && (callChanged || !running) -> Service.START
      active && cameraOn && !runningCamera -> Service.START
      active && cameraOff && runningCamera && inFront -> Service.START
      !active && (callChanged || cameraOn || cameraOff) -> Service.STOP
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
// join, and Android refuses a microphone service without it. The wanted
// state is kept, and the service starts or widens when the app comes back
// from the permission dialog (onResume), still in front.
//
// It also keeps the screen on while the call shows a camera or a stream.
//
// And it is where the call notifications' buttons come in: the service's own
// (Mute, Unmute, Leave) and the incoming call's (CallRing: Accept, Decline, a
// tap on it). Each reaches the webview as an `action` event, and the webview
// acts on it: this side only shows and takes down, and holds no call.
//
// And it tells the webview whether the phone is locked (`lock` events,
// DeviceLock), and asks Android for the unlock when the webview wants out of
// its call screen.
@TauriPlugin
class CallServicePlugin(private val activity: Activity) : Plugin(activity) {
  private var askedForCallPermissions = false
  private val wants = CallWants()
  private val buttons = CallRingState.buttons
  // Accept or a tap on a ring that started the app, or that reached it
  // before this plugin loaded: held until the webview listens for actions,
  // which it does only after this plugin loaded.
  private val launchActions = ArrayList<JSObject>()
  // Until load() runs, MainActivity keeps the presses (earlyPresses): read
  // here as well, a press would be used up with no one to hear it.
  private var loaded = false
  private var started = false
  private var startedWithCamera = false
  private var startedWithMic = false
  private var startedInFront = false
  private var screenKeptOn = false
  private val lock = LockReport()

  // The activity on screen, whose window holds the screen flag and which
  // starts the service and asks for permissions. Android builds a new one
  // (HostScreen), and this plugin stays.
  private var shownIn: Activity = activity

  override fun load(webView: WebView) {
    super.load(webView)
    loaded = true
    CallActionReceiver.sink = { intent -> pressed(intent, throughActivity = false) }
    HostScreen.follow { shown, _ -> onShown(shown) }
    // The page shows the call screen alone while the phone is locked: it
    // hears the lock as it changes, and again whenever the app may have come
    // over the lock screen or gone back behind it.
    RingOverLock.onChange = { reportLock() }
    DeviceLock.recheck = { reportLock() }
    DeviceLock.watch(activity.applicationContext) { event -> reportLock(event) }
    // Started by a press on a ring an earlier process put up: take that ring
    // back first, so its Accept counts.
    CallRingState.restore(activity.applicationContext)
    // Reopened from recents, or rebuilt from saved state, the activity gets
    // the intent that first started it again: that press was acted on then.
    val launch = activity.intent
    if (LaunchIntent.isNew(launch, HostScreen.restored(activity as? AppCompatActivity))) {
      actionOf(launch, throughActivity = true)?.let(::hold)
    }
    // Pressed on the open app before this plugin loaded: after the launch's.
    for (early in CallRingState.earlyPresses.open()) {
      actionOf(early, throughActivity = true)?.let(::hold)
    }
  }

  // A new activity after the last one ended: it holds the window and, unless
  // it was rebuilt from saved state, a press it was started with.
  private fun onShown(shown: AppCompatActivity) {
    if (shown !== shownIn) {
      shownIn = shown
      if (screenKeptOn) applyScreenFlag()
    }
    if (LaunchIntent.isNew(shown.intent, HostScreen.restored(shown))) {
      pressed(shown.intent, throughActivity = true)
    }
  }

  // The webview starts listening: an action that started the app goes now.
  @Command
  override fun registerListener(invoke: Invoke) {
    super.registerListener(invoke)
    if (!hasListener(ACTION_EVENT)) return
    for (action in takeHeld()) trigger(ACTION_EVENT, action)
  }

  // Accept, and a tap on the ring, open the app and arrive here.
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    if (loaded) pressed(intent, throughActivity = true)
  }

  // A page that is not listening yet (still loading, or loading again) hears
  // the press when it starts to.
  private fun pressed(intent: Intent, throughActivity: Boolean) {
    val payload = actionOf(intent, throughActivity) ?: return
    if (hasListener(ACTION_EVENT)) trigger(ACTION_EVENT, payload) else hold(payload)
  }

  @Synchronized
  private fun hold(action: JSObject) {
    launchActions.add(action)
  }

  @Synchronized
  private fun takeHeld(): List<JSObject> {
    val held = launchActions.toList()
    launchActions.clear()
    return held
  }

  // What the webview hears of a press, or null for an intent that is no call
  // button of ours. A decline takes the ring down here.
  private fun actionOf(intent: Intent?, throughActivity: Boolean): JSObject? {
    // Every intent that reaches the activity comes by here: one that is not a
    // call button is not this plugin's to read.
    if (intent == null || !CallActions.names(intent.action)) return null
    // A press can come before load() (through MainActivity's early intents)
    // in a process that has not taken the ring an earlier one put up: its
    // token would not match. Once per process; a no-op after.
    CallRingState.restore(activity.applicationContext)
    val channelId =
      if (intent.hasExtra(CallActions.EXTRA_CHANNEL)) intent.getLongExtra(CallActions.EXTRA_CHANNEL, 0)
      else null
    val token = intent.getStringExtra(CallActions.EXTRA_TOKEN)
    val event = buttons.read(intent.action, channelId, token, throughActivity) ?: return null
    // Answered: the app stays over the lock screen until its call joins and
    // ends, whatever takes the ring down next.
    if (event.kind == CallEvent.ACCEPT) RingOverLock.answered(inCall = wants.active)
    // Declined: it stops ringing at once, whatever the webview is doing. An
    // accepted ring stays up until the webview has joined or said why not.
    if (event.kind == CallEvent.DECLINE && event.channelId != null && buttons.ringDown(event.channelId)) {
      CallRing.cancel(activity.applicationContext)
    }
    // Accepted from a push the page never heard: the page joins once it is
    // signed in, which can take seconds, and must not do so under a ringtone.
    val pushed = intent.hasExtra(CallActions.EXTRA_INSTANCE)
    if (pushed && event.kind == CallEvent.ACCEPT && event.channelId != null && buttons.ringDown(event.channelId)) {
      CallRing.cancel(activity.applicationContext)
    }
    NativeLog.info(ExitInfo.callButton(event.kind))
    val payload = JSObject()
    payload.put("kind", event.kind)
    if (event.channelId != null) payload.put("channelId", event.channelId)
    intent.getStringExtra(CallActions.EXTRA_INSTANCE)?.let { payload.put("instance", it) }
    return payload
  }

  private fun lockPayload(report: LockReport.Report): JSObject {
    val payload = JSObject()
    payload.put("locked", report.locked)
    payload.put("overLock", report.overLock)
    payload.put("seq", report.seq)
    return payload
  }

  private fun readLock(): LockReport.Report =
    lock.read(DeviceLock.keyguardLocked(shownIn), DeviceLock.interactive(shownIn), RingOverLock.isUp)

  private fun reportLock(event: DeviceLock.Event? = null) {
    val report = when (event) {
      DeviceLock.Event.SCREEN_OFF -> lock.screenOff(RingOverLock.isUp)
      DeviceLock.Event.USER_PRESENT -> lock.unlocked(DeviceLock.interactive(shownIn), RingOverLock.isUp)
      else -> readLock()
    }
    trigger(LOCK_EVENT, lockPayload(report))
  }

  // The phone's lock now, for a page that may have missed an event.
  @Command
  fun lockState(invoke: Invoke) {
    invoke.resolve(lockPayload(readLock()))
  }

  // The page's way out of the call screen while the phone is locked: Android
  // asks for the unlock, and the page hears "unlocked" only once it is done.
  // Answers with the lock as it then stands.
  @Command
  fun unlock(invoke: Invoke) {
    val shown = shownIn
    shown.runOnUiThread {
      if (DeviceLock.keyguardLocked(shown) == false && DeviceLock.interactive(shown) != false) {
        val report = readLock()
        trigger(LOCK_EVENT, lockPayload(report))
        invoke.resolve(lockPayload(report))
        return@runOnUiThread
      }
      DeviceLock.dismiss(shown) { unlocked ->
        val report =
          if (unlocked) lock.unlocked(DeviceLock.interactive(shown), RingOverLock.isUp) else readLock()
        trigger(LOCK_EVENT, lockPayload(report))
        invoke.resolve(lockPayload(report))
      }
    }
  }

  @Command
  fun showRing(invoke: Invoke) {
    val args = invoke.parseArgs(ShowRingArgs::class.java)
    val context = activity.applicationContext
    val refusal = try {
      val channel = CallRing.channel(context, args)
      if (args.screenOnOnly && !screenOn(context)) {
        "the screen is off"
      } else if (CallRing.shows(context, channel)) {
        CallRing.post(context, args, channel, buttons.ringUp(args.channelId))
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
    if (buttons.ringDown(args.channelId)) CallRing.cancel(context)
    invoke.reject("call ring: $refusal")
  }

  @Command
  fun clearRing(invoke: Invoke) {
    val args = invoke.parseArgs(ClearRingArgs::class.java)
    if (args.answered && buttons.isUp(args.channelId)) RingOverLock.answered(inCall = wants.active)
    if (buttons.ringDown(args.channelId)) CallRing.cancel(activity.applicationContext)
    invoke.resolve()
  }

  @Command
  fun setCall(invoke: Invoke) {
    val args = invoke.parseArgs(SetCallArgs::class.java)
    val face = CallFace(args.mic, args.text, args.micLabel, args.leaveLabel)
    val wasActive = wants.active
    val step = wants.take(
      args.active,
      args.camera,
      args.videoOnScreen,
      started,
      face,
      inFront = inFront(),
      runningCamera = started && startedWithCamera,
    )
    keepScreenOn(step.screenOn)
    if (args.active && !wasActive) RingOverLock.callJoined()
    if (!args.active && wasActive) RingOverLock.callEnded()
    CallService.face = face
    if (step.renotify) CallService.refresh()
    try {
      when (step.service) {
        CallWants.Service.START -> startIfAllowed(force = true)
        CallWants.Service.STOP -> {
          started = false
          startedWithCamera = false
          startedWithMic = false
          startedInFront = false
          CallService.stop(shownIn)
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
    if (activity === shownIn) return
    shownIn = activity
    if (screenKeptOn) applyScreenFlag()
  }

  override fun onResume() {
    super.onResume()
    reportLock()
    if (!wants.active) return
    // Back in front, the service starts again when that gets it more than
    // it has: a mic or camera granted since (Android adds a type only on a
    // new start), or a start made from the background, which Android may
    // have refused inside the service or let run without the mic.
    val cameraGained = wants.camera && !startedWithCamera && granted(Manifest.permission.CAMERA)
    val micGained = !startedWithMic && granted(Manifest.permission.RECORD_AUDIO)
    val onItsWay = CallService.isStarting()
    val notInFront = started && !startedInFront && !onItsWay
    val lost = started && !CallService.isLive() && !onItsWay
    if (started && !cameraGained && !micGained && !notInFront && !lost) return
    try {
      startIfAllowed(force = notInFront || lost)
    } catch (e: Exception) {
      // Same as above: the call goes on without the background keep-alive.
      Log.w("OwnCordCall", "call service start after resume refused: $e")
    }
  }

  private fun startIfAllowed(force: Boolean) {
    val mic = granted(Manifest.permission.RECORD_AUDIO)
    val camera = wants.camera && granted(Manifest.permission.CAMERA)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && !mic && !camera) {
      // Nothing Android lets the service cover yet: wait for onResume.
      started = false
      return
    }
    if (!force && started && startedWithCamera == camera && startedWithMic == mic) return
    CallService.start(shownIn, wants.camera)
    started = true
    startedWithCamera = camera
    startedWithMic = mic
    startedInFront = inFront()
    askForCallPermissionsOnce()
  }

  private fun granted(permission: String): Boolean =
    shownIn.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

  private fun screenOn(context: Context): Boolean =
    context.getSystemService(PowerManager::class.java)?.isInteractive ?: true

  // Whether the activity is visible, so Android lets a foreground service
  // start (or start again) from here.
  private fun inFront(): Boolean =
    (shownIn as? AppCompatActivity)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.STARTED) ?: true

  // Asked together, once, only after the mic is granted, so they never cut
  // across the webview's own mic prompt (Android drops one of two
  // overlapping asks). Without notifications the service still runs, but
  // its notification is hidden; without Bluetooth (Android 12+) the
  // webview leaves a Bluetooth headset's mic out of the call.
  private fun askForCallPermissionsOnce() {
    if (askedForCallPermissions) return
    askedForCallPermissions = true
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
    private const val LOCK_EVENT = "lock"
  }
}
