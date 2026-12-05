package com.owncord.client

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import app.tauri.annotation.InvokeArg
import java.util.UUID

@InvokeArg
class ShowRingArgs {
  var channelId: Long = 0
  var title: String = ""
  var text: String = ""
  var acceptLabel: String = ""
  var declineLabel: String = ""
  var channelName: String = ""
  var channelDescription: String = ""
  var quiet: Boolean = false
  var timeoutMs: Long = 35_000
  // Handed over from the app as the user left it: shown only while the
  // screen is on, so a ring is never moved to the lock screen by the Power
  // button with the phone on its way into a pocket.
  var screenOnOnly: Boolean = false
}

@InvokeArg
class ClearRingArgs {
  var channelId: Long = 0
  // The ring ended because the user answered it in the app.
  var answered: Boolean = false
}

// The ring the process has up, whoever showed it: the page (CallServicePlugin)
// or a push with no page running (PushRing).
object CallRingState {
  val buttons = CallButtons { UUID.randomUUID().toString() }

  // The push registration (server and account) whose push put the ring up,
  // or null for a ring the page showed. Channel ids are per server, so a push
  // matches the ring up only when it comes for the same registration.
  @Volatile var pushOwner: String? = null

  @Volatile private var restoreTried = false

  // Call buttons pressed on an open app before its plugins loaded (a task
  // brought back from Recents, still building its page). Tauri hands such an
  // intent to no plugin, so MainActivity keeps it here for CallServicePlugin.
  val earlyPresses = Handoff<Intent>()

  // The notification outlives the process: Android may end a cached app
  // while its ring is still up. A new process takes that ring back once, from
  // CallRingStore, before it reads a press or a push for it.
  fun restore(context: Context) {
    if (restoreTried) return
    restoreTried = true
    val saved = CallRingStore.load(context) ?: return
    if (!CallRing.isUp(context)) {
      CallRingStore.clear(context)
      return
    }
    if (buttons.restore(saved.channelId, saved.token)) pushOwner = saved.instance
  }
}

// The ring that is up, on disk: its channel, its buttons' token and, for a
// ring from push, its registration. Written as it goes up and removed as it
// comes down (CallRing).
object CallRingStore {
  data class Saved(val channelId: Long, val token: String, val instance: String?)

  private const val FILE = "owncord_ring"
  private const val CHANNEL = "channel"
  private const val TOKEN = "token"
  private const val INSTANCE = "instance"

  private fun prefs(context: Context): SharedPreferences =
    context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

  fun save(context: Context, saved: Saved) {
    prefs(context).edit()
      .putLong(CHANNEL, saved.channelId)
      .putString(TOKEN, saved.token)
      .putString(INSTANCE, saved.instance)
      .apply()
  }

  fun load(context: Context): Saved? {
    val prefs = prefs(context)
    val token = prefs.getString(TOKEN, null) ?: return null
    val channelId = prefs.getLong(CHANNEL, 0L).takeIf { it > 0 } ?: return null
    return Saved(channelId, token, prefs.getString(INSTANCE, null))
  }

  fun clear(context: Context) {
    prefs(context).edit().clear().apply()
  }
}

// The incoming call's notification: who calls, with Accept and Decline, over
// whatever is on screen and on the lock screen. It rings by itself, through
// its channel: the phone's own ringtone, for as long as it is up, so the ring
// volume, silent mode and Do Not Disturb all apply. A quiet one (the ring
// sound is off in the app's settings) goes on a second channel that makes no
// sound.
//
// Android takes it down by itself after `timeoutMs`: a ring must never
// outlast a webview that is gone.
//
// Shown again (the call was rung again), it must alert again: Android stops
// the ringtone of a ring whose update makes no sound. So it never sets "only
// alert once". Android 13 and newer then let the ringtone play on. Android 12
// and older mute what is posted while a ringtone loops, the ring's own update
// included, so there the ring that is up comes down first and the new one
// starts the ringtone over.
object CallRing {
  private const val NOTIFICATION_ID = 4102
  private const val CHANNEL = "ring"
  private const val QUIET_CHANNEL = "ring-quiet"

  // Where tauri-plugin-notification showed the ring before this did.
  private const val OLD_CHANNEL = "incoming-calls"
  private const val REQUEST_FRONT = 10

  // The channel this ring goes on, made if it is not there yet. Android keeps
  // what the user changed on a channel: making it again only renames it.
  fun channel(context: Context, args: ShowRingArgs): NotificationChannel {
    val manager = manager(context)
    manager.deleteNotificationChannel(OLD_CHANNEL)
    val id = if (args.quiet) QUIET_CHANNEL else CHANNEL
    val made = NotificationChannel(id, args.channelName, NotificationManager.IMPORTANCE_HIGH).apply {
      description = args.channelDescription
      setShowBadge(false)
      if (args.quiet) {
        setSound(null, null)
        enableVibration(false)
      } else {
        setSound(
          RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build(),
        )
        enableVibration(true)
        vibrationPattern = longArrayOf(0, 1000, 1000)
      }
    }
    manager.createNotificationChannel(made)
    return manager.getNotificationChannel(id) ?: made
  }

  // Whether Android shows it at all: the app's notifications and each
  // channel can be switched off in the system settings.
  fun shows(context: Context, channel: NotificationChannel): Boolean =
    manager(context).areNotificationsEnabled() &&
      channel.importance != NotificationManager.IMPORTANCE_NONE

  // `instance` names the push registration of a ring shown from push, so the
  // page acts on it only while signed in to that server and account.
  fun post(
    context: Context,
    args: ShowRingArgs,
    channel: NotificationChannel,
    token: String,
    instance: String? = null,
  ) {
    val accept = intoApp(context, CallActions.ACCEPT, args.channelId, token, instance)
    val decline = CallActionReceiver.press(context, CallActions.DECLINE, args.channelId, instance)
    val builder = Notification.Builder(context, channel.id)
      .setSmallIcon(R.drawable.ic_call_notification)
      .setContentTitle(args.title)
      .setContentText(args.text)
      .setCategory(Notification.CATEGORY_CALL)
      .setOngoing(true)
      .setContentIntent(intoApp(context, CallActions.OPEN, args.channelId, token, instance))
      // Screen off: Android lights it and brings the app up, over the lock
      // screen while the ring is up (RingOverLock), where the app's own ring
      // screen answers without an unlock. The notification's own Accept
      // still asks for one first. Screen on: the notification stays on top.
      .setFullScreenIntent(toFront(context), true)
      .setTimeoutAfter(args.timeoutMs)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      // Android's own incoming-call look, with its Answer and Decline.
      val caller = Person.Builder().setName(args.title.ifBlank { "OwnCord" }).setImportant(true).build()
      builder.setStyle(Notification.CallStyle.forIncomingCall(caller, decline, accept))
    } else {
      builder.addAction(CallActionReceiver.button(context, args.declineLabel, decline))
      builder.addAction(CallActionReceiver.button(context, args.acceptLabel, accept))
    }
    val notification = builder.build()
    // Rings until it is answered or taken down, as a phone call does.
    if (!args.quiet) notification.flags = notification.flags or Notification.FLAG_INSISTENT
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) manager(context).cancel(NOTIFICATION_ID)
    manager(context).notify(NOTIFICATION_ID, notification)
    CallRingStore.save(context, CallRingStore.Saved(args.channelId, token, instance))
    RingOverLock.up(args.timeoutMs)
  }

  fun cancel(context: Context) {
    manager(context).cancel(NOTIFICATION_ID)
    CallRingStore.clear(context)
    RingOverLock.down()
  }

  // Whether the ring is on screen: Android takes it down by itself when its
  // time is up, and says nothing to the app.
  fun isUp(context: Context): Boolean =
    manager(context).activeNotifications.any { it.id == NOTIFICATION_ID }

  private fun manager(context: Context): NotificationManager =
    context.getSystemService(NotificationManager::class.java)

  // Accept, and a tap on the ring itself, open the app. Android does not let
  // a receiver do that for a notification, so these two go to the activity,
  // with the ring's token (see CallButtons). Each conversation's ring keeps
  // intents of its own (CallActions.requestCode).
  private fun intoApp(
    context: Context,
    action: String,
    channelId: Long,
    token: String,
    instance: String?,
  ): PendingIntent {
    val intent = Intent(action)
      .setClass(context, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      .putExtra(CallActions.EXTRA_CHANNEL, channelId)
      .putExtra(CallActions.EXTRA_TOKEN, token)
    if (instance != null) intent.putExtra(CallActions.EXTRA_INSTANCE, instance)
    return PendingIntent.getActivity(
      context,
      CallActions.requestCode(channelId),
      intent,
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
  }

  private fun toFront(context: Context): PendingIntent {
    val intent = Intent(context, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(
      context, REQUEST_FRONT, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )
  }
}

// The app's activity over the lock screen while a ring is up, and through the
// call answered from it (OverLock).
object RingOverLock {
  // How long an answer waits for its call to join before the lock screen
  // comes back: as long as a ring lasts.
  private const val JOIN_WAIT_MS = 30_000L

  private val state = OverLock()
  private val main = Handler(Looper.getMainLooper())

  // Whether the app shows over the lock screen now.
  val isUp: Boolean
    get() = state.up

  fun up(timeoutMs: Long) {
    val ring = state.ringUp()
    show()
    if (ring != null) expireAfter(ring, timeoutMs)
  }

  fun down() {
    state.ringDown()
    show()
  }

  // `inCall`: a call is already joined, so the answer holds the screen for
  // it at once, with no wait for a join that may never come.
  fun answered(inCall: Boolean = false) {
    val wait = state.answered(inCall)
    show()
    if (wait != null) expireAfter(wait, JOIN_WAIT_MS)
  }

  fun callJoined() {
    state.callJoined()
    show()
  }

  fun callEnded() {
    state.callEnded()
    show()
  }

  private fun expireAfter(number: Long, ms: Long) {
    main.postDelayed({ if (state.expired(number)) show() }, ms)
  }

  // An activity as it is created or comes back: before its window shows.
  fun applyTo(activity: Activity) {
    val on = state.up
    try {
      activity.setShowWhenLocked(on)
      activity.setTurnScreenOn(on)
    } catch (e: Exception) {
      NativeLog.warn("ring over the lock screen not set: ${e.javaClass.simpleName}")
    }
  }

  // Heard after each change, on the main thread: the call service plugin
  // reads the phone's lock again for the page.
  @Volatile var onChange: (() -> Unit)? = null

  private fun show() {
    main.post {
      HostScreen.shownNow()?.let(::applyTo)
      onChange?.invoke()
    }
  }
}
