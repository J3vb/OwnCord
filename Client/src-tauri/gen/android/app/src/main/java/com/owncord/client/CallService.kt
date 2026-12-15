package com.owncord.client

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log

// Keeps a call alive while the app is in the background or the screen is off.
// Android silences the mic of a background app and may freeze its process
// unless a foreground service with a visible notification says the app is in
// use. The camera type is added only while the camera is on, and only when
// its permission is granted: Android refuses the whole start otherwise.
//
// Its notification has the call's buttons: Mute or Unmute, and Leave. They
// reach the webview through CallActionReceiver, and the notification is
// written again when the webview says the microphone's state changed. On
// Android 12+ it is Android's own ongoing-call notification (CallStyle), with
// Leave as its hang-up button: Android 14+ lets the user swipe away any other
// ongoing notification, buttons and all, but not that one.

// Whether the notification takes that look: only once the webview has given
// the call its buttons, since the hang-up button needs Leave's label.
object CallNotice {
  fun callStyle(wanted: Boolean, sdk: Int, leaveLabel: String): Boolean =
    wanted && sdk >= Build.VERSION_CODES.S && leaveLabel.isNotEmpty()

  // What a refused start leaves. A service that was already in the
  // foreground keeps the types it had (0 for none known): stopping it would
  // silence the call in the background, which a refusal must never do. Only
  // a service that never got there stops.
  fun afterRefusal(wasLive: Boolean, liveTypes: Int): Int? = if (wasLive) liveTypes else null

  // Android 11 constants, copied into this class when it is built. The service
  // asks for them from Android 10 on: Android 10 only checks that they are
  // among the manifest's foregroundServiceType, which the build stored as
  // these same bits, and gives them no other meaning. Android 9 is never
  // asked for types.
  @SuppressLint("InlinedApi")
  const val TYPE_MICROPHONE = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE

  @SuppressLint("InlinedApi")
  const val TYPE_CAMERA = ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
}

class CallService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null
  // The foreground types Android last granted this service.
  private var liveTypes = 0

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val camera = intent?.getBooleanExtra(EXTRA_CAMERA, false) ?: false
    if (takeStop()) {
      // Left before this start arrived. Android ends the app for a start
      // that never reached the foreground, so get there, then leave; a
      // later start still on its way takes the same path.
      try {
        goForeground(camera)
      } catch (e: Exception) {
        NativeLog.warn("call service start before stop refused: ${e.javaClass.simpleName}")
      }
      stopForeground(STOP_FOREGROUND_REMOVE)
      stopSelfResult(startId)
      return START_NOT_STICKY
    }
    try {
      goForeground(camera)
    } catch (e: Exception) {
      // A refused start (no permission, or the app was not in front) must not
      // take the call down: the call goes on, it just may stop in background.
      Log.w(TAG, "foreground start refused: $e")
      NativeLog.load(this)
      NativeLog.warn(ExitInfo.callServiceRefused(e))
      val keep = CallNotice.afterRefusal(wasLive = live === this, liveTypes = liveTypes)
      if (keep == null) {
        // Only if no later start is on its way: that one may succeed.
        stopSelfResult(startId)
      } else {
        keepForeground(keep)
      }
      return START_NOT_STICKY
    }
    live = this
    holdWakeLock()
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    // The start count stays: a rejoin can already have asked for the next
    // instance's start.
    if (live === this) live = null
    NativeLog.info(ExitInfo.callServiceStopped())
    wakeLock?.let { if (it.isHeld) it.release() }
    wakeLock = null
    super.onDestroy()
  }

  // Already in the foreground when a new start was refused: answer this start
  // with the types the service had, which Android granted before. Whatever
  // happens, the running service stays.
  private fun keepForeground(types: Int) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || types == 0) return
    try {
      try {
        startForeground(NOTIFICATION_ID, buildNotification(callStyle = true), types)
      } catch (e: IllegalArgumentException) {
        startForeground(NOTIFICATION_ID, buildNotification(callStyle = false), types)
      }
    } catch (e: Exception) {
      NativeLog.warn("call service kept as it was: ${e.javaClass.simpleName}")
    }
  }

  private fun goForeground(camera: Boolean) {
    try {
      startForegroundWith(buildNotification(callStyle = true), camera)
    } catch (e: IllegalArgumentException) {
      // Android refused the call look: the plain notification still keeps
      // the call alive.
      NativeLog.warn("call notification style refused: ${e.javaClass.simpleName}")
      startForegroundWith(buildNotification(callStyle = false), camera)
    }
  }

  private fun startForegroundWith(notification: Notification, camera: Boolean) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      startForeground(NOTIFICATION_ID, notification)
      NativeLog.info(ExitInfo.callServiceStarted(granted(Manifest.permission.RECORD_AUDIO), camera))
      return
    }
    var types = 0
    if (granted(Manifest.permission.RECORD_AUDIO)) {
      types = types or CallNotice.TYPE_MICROPHONE
    }
    if (camera && granted(Manifest.permission.CAMERA)) {
      types = types or CallNotice.TYPE_CAMERA
    }
    if (types == 0) {
      throw SecurityException("no microphone or camera permission")
    }
    startForeground(NOTIFICATION_ID, notification, types)
    liveTypes = types
    NativeLog.info(
      ExitInfo.callServiceStarted(
        mic = types and CallNotice.TYPE_MICROPHONE != 0,
        camera = types and CallNotice.TYPE_CAMERA != 0,
      )
    )
  }

  private fun granted(permission: String): Boolean =
    checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

  private fun buildNotification(callStyle: Boolean): Notification {
    val manager = getSystemService(NotificationManager::class.java)
    manager.createNotificationChannel(
      NotificationChannel(CHANNEL_ID, "Calls", NotificationManager.IMPORTANCE_LOW).apply {
        description = "Shown while you are in a call"
        setShowBadge(false)
      }
    )
    val open = Intent(this, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
    }
    val tap = PendingIntent.getActivity(
      this, 0, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )
    val shown = face
    val builder = Notification.Builder(this, CHANNEL_ID)
      .setContentTitle("OwnCord")
      .setContentText(shown.text.ifEmpty { "In a call" })
      .setSmallIcon(R.drawable.ic_call_notification)
      .setContentIntent(tap)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setCategory(Notification.CATEGORY_CALL)
    val micAction = shown.micAction()
    if (micAction != null) {
      builder.addAction(
        CallActionReceiver.button(this, shown.micLabel.orEmpty(), CallActionReceiver.press(this, micAction))
      )
    }
    val leave = CallActionReceiver.press(this, CallActions.LEAVE)
    val sdk = Build.VERSION.SDK_INT
    val callLook = CallNotice.callStyle(callStyle, sdk, shown.leaveLabel)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && callLook) {
      val self = Person.Builder().setName("OwnCord").build()
      builder.setStyle(Notification.CallStyle.forOngoingCall(self, leave))
    } else if (shown.leaveLabel.isNotEmpty()) {
      builder.addAction(CallActionReceiver.button(this, shown.leaveLabel, leave))
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      // With buttons to press it shows at once, not after Android's wait.
      builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    }
    return builder.build()
  }

  private fun renotify() {
    val manager = getSystemService(NotificationManager::class.java)
    try {
      manager.notify(NOTIFICATION_ID, buildNotification(callStyle = true))
    } catch (e: IllegalArgumentException) {
      manager.notify(NOTIFICATION_ID, buildNotification(callStyle = false))
    }
  }

  // Screen off: the CPU may sleep between audio buffers on some phones, which
  // drops the connection. Held only while the service runs.
  private fun holdWakeLock() {
    if (wakeLock?.isHeld == true) return
    val power = getSystemService(PowerManager::class.java)
    wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "OwnCord:call").apply {
      setReferenceCounted(false)
      acquire()
    }
  }

  companion object {
    private const val TAG = "OwnCordCall"
    private const val CHANNEL_ID = "calls"
    private const val NOTIFICATION_ID = 4101
    const val EXTRA_CAMERA = "camera"

    // What the notification says and offers, as the webview last gave it. A
    // service that starts reads it as it starts.
    var face: CallFace = CallFace.PLAIN

    // The service while it is in the foreground: only then is there a
    // notification to write again.
    private var live: CallService? = null

    // Starts asked of Android that the service has not received yet, and
    // whether a stop came in while any were on their way. A stop then has to
    // wait for them: stopping a service before it reached the foreground
    // makes Android end the app.
    private var pendingStarts = 0
    private var stopPending = false

    // This start arrived: whether a stop is waiting for it. The stop stays
    // waiting while further starts are still on their way.
    @Synchronized
    private fun takeStop(): Boolean {
      if (pendingStarts > 0) pendingStarts--
      val stop = stopPending
      if (pendingStarts == 0) stopPending = false
      return stop
    }

    // The words or the buttons changed while the service runs.
    fun refresh() {
      live?.renotify()
    }

    // In the foreground: set only once Android let it get there.
    fun isLive(): Boolean = live != null

    // A start Android has taken that the service has not received yet.
    @Synchronized
    fun isStarting(): Boolean = pendingStarts > 0

    @Synchronized
    fun start(context: Context, camera: Boolean) {
      val intent = Intent(context, CallService::class.java).putExtra(EXTRA_CAMERA, camera)
      context.startForegroundService(intent)
      // Only a start Android took cancels a waiting stop.
      stopPending = false
      pendingStarts++
    }

    @Synchronized
    fun stop(context: Context) {
      if (pendingStarts > 0) {
        stopPending = true
        return
      }
      context.stopService(Intent(context, CallService::class.java))
    }

    @Synchronized
    internal fun resetForTest() {
      live = null
      pendingStarts = 0
      stopPending = false
      face = CallFace.PLAIN
    }
  }
}
