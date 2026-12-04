package com.owncord.client

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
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
// written again when the webview says the microphone's state changed.
open class CallService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val camera = intent?.getBooleanExtra(EXTRA_CAMERA, false) ?: false
    val shouldStop: Boolean
    synchronized(Companion) {
      pendingStart = false
      shouldStop = stopRequested
      stopRequested = false
    }
    if (shouldStop) {
      // Rapid Join then Leave before onStartCommand ran: satisfy Android's
      // fgRequired contract first so stopSelf() does not crash ActiveServices.
      try {
        promoteMediaPlayback(buildNotification())
        stopForeground(STOP_FOREGROUND_REMOVE)
      } catch (e: Exception) {
        Log.w(TAG, "foreground start before stop refused: $e")
      }
      stopSelf()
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
      stopSelf()
      return START_NOT_STICKY
    }
    synchronized(Companion) { live = this }
    holdWakeLock()
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    synchronized(Companion) {
      if (live === this) live = null
      pendingStart = false
      stopRequested = false
    }
    NativeLog.info(ExitInfo.callServiceStopped())
    wakeLock?.let { if (it.isHeld) it.release() }
    wakeLock = null
    super.onDestroy()
  }

  protected open fun beginForeground(notification: Notification, types: Int) {
    startForeground(NOTIFICATION_ID, notification, types)
  }

  private fun promoteMediaPlayback(notification: Notification) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      startForeground(NOTIFICATION_ID, notification)
    } else {
      beginForeground(notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
    }
  }

  private fun goForeground(camera: Boolean) {
    val notification = buildNotification()
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      startForeground(NOTIFICATION_ID, notification)
      NativeLog.info(ExitInfo.callServiceStarted(granted(Manifest.permission.RECORD_AUDIO), camera))
      return
    }
    var types = 0
    if (granted(Manifest.permission.RECORD_AUDIO)) {
      types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
    }
    if (camera && granted(Manifest.permission.CAMERA)) {
      types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
    }
    if (types == 0) {
      types = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
    }
    var actualTypes = types
    try {
      beginForeground(notification, types)
    } catch (e: SecurityException) {
      if (types == ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK) throw e
      Log.w(TAG, "foreground start with types=$types refused, falling back to mediaPlayback: $e")
      actualTypes = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
      beginForeground(notification, actualTypes)
    }
    NativeLog.info(
      ExitInfo.callServiceStarted(
        mic = actualTypes and ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE != 0,
        camera = actualTypes and ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA != 0,
      )
    )
  }

  private fun granted(permission: String): Boolean =
    checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

  private fun buildNotification(): Notification {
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
    if (shown.leaveLabel.isNotEmpty()) {
      builder.addAction(
        CallActionReceiver.button(this, shown.leaveLabel, CallActionReceiver.press(this, CallActions.LEAVE))
      )
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      // With buttons to press it shows at once, not after Android's wait.
      builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    }
    return builder.build()
  }

  private fun renotify() {
    getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, buildNotification())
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
    @Volatile
    private var live: CallService? = null
    @Volatile
    private var pendingStart = false
    @Volatile
    private var stopRequested = false

    val isRunning: Boolean
      get() = live != null || (pendingStart && !stopRequested)

    // The words or the buttons changed while the service runs.
    fun refresh() {
      live?.renotify()
    }

    @Synchronized
    fun start(context: Context, camera: Boolean) {
      stopRequested = false
      val wasLive = live != null
      if (!wasLive) pendingStart = true
      val intent = Intent(context, CallService::class.java).putExtra(EXTRA_CAMERA, camera)
      try {
        context.startForegroundService(intent)
      } catch (e: Exception) {
        if (!wasLive) pendingStart = false
        throw e
      }
    }

    @Synchronized
    fun stop(context: Context) {
      if (pendingStart && live == null) {
        stopRequested = true
        return
      }
      stopRequested = false
      pendingStart = false
      context.stopService(Intent(context, CallService::class.java))
    }

    @Synchronized
    internal fun resetForTest() {
      live = null
      pendingStart = false
      stopRequested = false
      face = CallFace.PLAIN
    }
  }
}
