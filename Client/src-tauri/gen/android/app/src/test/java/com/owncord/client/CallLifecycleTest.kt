package com.owncord.client

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import androidx.appcompat.app.AppCompatActivity
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf

@RunWith(RobolectricTestRunner::class)
class CallLifecycleTest {
  private val app: Application = RuntimeEnvironment.getApplication()

  class BlockedMicCallService : CallService() {
    override fun beginForeground(notification: Notification, types: Int) {
      if (types and ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE != 0) {
        throw SecurityException("while-in-use mic blocked")
      }
      super.beginForeground(notification, types)
    }
  }

  class RecordingCallService : CallService() {
    var foregroundCalls = 0
    var lastTypes = 0
    override fun beginForeground(notification: Notification, types: Int) {
      foregroundCalls += 1
      lastTypes = types
      super.beginForeground(notification, types)
    }
  }

  @Before
  fun setUp() {
    CallService.resetForTest()
    CallRingState.buttons.clearAll()
    CallRingState.pushOwner = null
    CallActionReceiver.sink = null
    app.getSharedPreferences("owncord_call", Context.MODE_PRIVATE).edit().clear().commit()
  }

  @After
  fun tearDown() {
    CallService.resetForTest()
    CallRingState.buttons.clearAll()
    CallRingState.pushOwner = null
    CallActionReceiver.sink = null
  }

  @Test
  fun rapidStartAndStopBeforeOnStartCommandCallsStartForegroundBeforeStopSelf() {
    CallService.start(app, false)
    assertTrue(CallService.isRunning)

    // Stopping before onStartCommand runs must not call stopService prematurely;
    // it records stopRequested so onStartCommand satisfies fgRequired first.
    CallService.stop(app)
    assertFalse(CallService.isRunning)
    assertNull(shadowOf(app).nextStoppedService)

    val intent = Intent(app, RecordingCallService::class.java).putExtra(CallService.EXTRA_CAMERA, false)
    val controller = Robolectric.buildService(RecordingCallService::class.java, intent).create()
    controller.startCommand(0, 1)
    val service = controller.get()
    val shadowService = shadowOf(service)

    assertEquals(1, service.foregroundCalls)
    assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK, service.lastTypes)
    assertTrue(shadowService.isForegroundStopped)
    assertTrue(shadowService.isStoppedBySelf)
    assertFalse(CallService.isRunning)
  }

  @Test
  fun listenOnlyCallWithoutMicOrCameraPermissionStartsWithMediaPlayback() {
    shadowOf(app).denyPermissions(Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA)
    val intent = Intent(app, CallService::class.java).putExtra(CallService.EXTRA_CAMERA, false)
    val controller = Robolectric.buildService(CallService::class.java, intent).create().startCommand(0, 1)
    val service = controller.get()
    val shadowService = shadowOf(service)

    assertTrue(CallService.isRunning)
    assertNotNull(shadowService.lastForegroundNotification)
    assertEquals(
      ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK,
      service.foregroundServiceType,
    )
    assertFalse(shadowService.isStoppedBySelf)
    controller.destroy()
    assertFalse(CallService.isRunning)
  }

  @Test
  fun securityExceptionOnMicStartFallsBackToMediaPlayback() {
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    val intent = Intent(app, BlockedMicCallService::class.java).putExtra(CallService.EXTRA_CAMERA, false)
    val controller = Robolectric.buildService(BlockedMicCallService::class.java, intent)
      .create()
      .startCommand(0, 1)
    val service = controller.get()
    val shadowService = shadowOf(service)

    assertTrue(CallService.isRunning)
    assertEquals(
      ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK,
      service.foregroundServiceType,
    )
    assertFalse(shadowService.isStoppedBySelf)
    controller.destroy()
  }

  @Test
  fun actionReceiverLeaveStopsCallServiceEvenWhenSinkIsNull() {
    CallService.start(app, false)
    assertTrue(CallService.isRunning)
    CallActionReceiver.sink = null

    CallActionReceiver().onReceive(app, Intent(CallActions.LEAVE))
    assertFalse(CallService.isRunning)
  }

  @Test
  fun actionReceiverDeclineWithNullSinkRepostsEarlierOverlappingRing() {
    val argsA = ShowRingArgs().apply {
      channelId = 10
      title = "Alice"
      text = "Incoming call"
      acceptLabel = "Accept"
      declineLabel = "Decline"
      channelName = "Incoming calls"
      channelDescription = "Calls"
      quiet = true
    }
    val argsB = ShowRingArgs().apply {
      channelId = 20
      title = "Bob"
      text = "Incoming call"
      acceptLabel = "Accept"
      declineLabel = "Decline"
      channelName = "Incoming calls"
      channelDescription = "Calls"
      quiet = true
    }
    val channel = CallRing.channel(app, argsA)
    CallRing.post(app, argsA, channel, CallRingState.buttons.ringUp(10, argsA))
    CallRing.post(app, argsB, channel, CallRingState.buttons.ringUp(20, argsB))

    CallActionReceiver.sink = null
    CallActionReceiver().onReceive(
      app,
      Intent(CallActions.DECLINE).putExtra(CallActions.EXTRA_CHANNEL, 20L),
    )

    assertFalse(CallRingState.buttons.isUp(20))
    assertTrue(CallRingState.buttons.isUp(10))
    val manager = app.getSystemService(NotificationManager::class.java)
    val shown = manager.activeNotifications.firstOrNull { it.id == 4102 }?.notification
    assertNotNull(shown)
    assertEquals("Alice", shown!!.extras.getString(Notification.EXTRA_TITLE))
  }

  private fun buildAttachedActivity(): AppCompatActivity {
    val activity = Robolectric.buildActivity(AppCompatActivity::class.java).get()
    val attach = android.content.ContextWrapper::class.java.getDeclaredMethod(
      "attachBaseContext",
      Context::class.java,
    ).apply { isAccessible = true }
    if (activity.baseContext == null) {
      attach.invoke(activity, app)
    }
    return activity
  }

  @Test
  fun pluginOnDestroyStopsServiceAndClearsSinkWhenNotChangingConfig() {
    val activity = buildAttachedActivity()
    val plugin = CallServicePlugin(activity)
    plugin.appVisible = { true }
    CallActionReceiver.sink = { }

    val join = RecordedInvoke(
      JSONObject()
        .put("active", true)
        .put("camera", false)
        .put("videoOnScreen", false)
        .put("mic", "locked")
        .put("text", "In a call")
        .put("leaveLabel", "Leave")
        .toString(),
    )
    plugin.setCall(join.invoke)
    val answer = join.awaitAnswer()
    assertTrue(answer.second.toString(), answer.first)
    assertTrue(CallService.isRunning)

    val startedIntent = shadowOf(app).nextStartedService
    assertNotNull(startedIntent)
    Robolectric.buildService(CallService::class.java, startedIntent).create().startCommand(0, 1)
    assertTrue(CallService.isRunning)

    plugin.onDestroy(activity)
    assertNotNull(shadowOf(app).nextStoppedService)
    assertNull(CallActionReceiver.sink)
  }

  @Test
  fun pluginSkipsBackgroundStartAllowsBackgroundCameraStepDownAndUpgradesMicOnResume() {
    val activity = buildAttachedActivity()
    shadowOf(app).denyPermissions(Manifest.permission.RECORD_AUDIO)
    shadowOf(app).grantPermissions(Manifest.permission.CAMERA)

    val plugin = CallServicePlugin(activity)
    var visible = false
    plugin.appVisible = { visible }

    // Background start when not yet started is deferred until onResume.
    val bgJoin = RecordedInvoke(
      JSONObject()
        .put("active", true)
        .put("camera", true)
        .put("videoOnScreen", false)
        .put("mic", "live")
        .put("text", "In a call")
        .put("leaveLabel", "Leave")
        .toString(),
    )
    plugin.setCall(bgJoin.invoke)
    assertTrue(bgJoin.awaitAnswer().first)
    assertFalse(CallService.isRunning)

    // Returning to foreground starts CallService via onResume().
    visible = true
    plugin.onResume()
    assertTrue(CallService.isRunning)
    val firstIntent = shadowOf(app).nextStartedService
    assertNotNull(firstIntent)
    assertTrue(firstIntent.getBooleanExtra(CallService.EXTRA_CAMERA, false))

    // Asking for call permissions is persisted once across cold starts.
    assertTrue(
      app.getSharedPreferences("owncord_call", Context.MODE_PRIVATE)
        .getBoolean("asked_call_permissions", false),
    )

    // Camera turning off while backgrounded still steps down FGS camera type.
    visible = false
    val camOff = RecordedInvoke(
      JSONObject()
        .put("active", true)
        .put("camera", false)
        .put("videoOnScreen", false)
        .put("mic", "live")
        .put("text", "In a call")
        .put("leaveLabel", "Leave")
        .toString(),
    )
    plugin.setCall(camOff.invoke)
    assertTrue(camOff.awaitAnswer().first)
    val stepDownIntent = shadowOf(app).nextStartedService
    assertNotNull(stepDownIntent)
    assertFalse(stepDownIntent.getBooleanExtra(CallService.EXTRA_CAMERA, true))

    // Granting mic permission while away upgrades CallService on resume.
    visible = true
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    plugin.onResume()
    val upgradeIntent = shadowOf(app).nextStartedService
    assertNotNull(upgradeIntent)
  }
}
