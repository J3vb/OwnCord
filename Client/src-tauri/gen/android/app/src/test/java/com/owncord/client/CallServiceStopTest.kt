package com.owncord.client

import android.Manifest
import android.app.Application
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

// Leave pressed right after Join: the stop must wait for the start Android
// has already been asked for, or Android ends the app.
@RunWith(RobolectricTestRunner::class)
class CallServiceStopTest {
  private val app: Application = RuntimeEnvironment.getApplication()

  @Before
  fun clean() {
    CallService.resetForTest()
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
  }

  @After
  fun reset() {
    CallService.resetForTest()
  }

  private fun deliver(startId: Int, camera: Boolean = false) =
    Robolectric.buildService(
      CallService::class.java,
      Intent(app, CallService::class.java).putExtra(CallService.EXTRA_CAMERA, camera),
    )
      .create()
      .startCommand(0, startId)

  @Test
  fun aStopBeforeTheStartArrivesReachesTheForegroundThenStops() {
    CallService.start(app, camera = false)
    CallService.stop(app)
    assertNull(shadowOf(app).nextStoppedService)

    val controller = deliver(1)
    val service = shadowOf(controller.get())
    assertEquals(CALL_NOTIFICATION, service.lastForegroundNotificationId)
    assertTrue(service.isForegroundStopped)
    assertTrue(service.isStoppedBySelf)
    controller.destroy()
  }

  @Test
  fun aStopAfterTheStartArrivedStopsTheServiceDirectly() {
    CallService.start(app, camera = false)
    val controller = deliver(1)
    assertFalse(shadowOf(controller.get()).isStoppedBySelf)

    CallService.stop(app)
    assertEquals(CallService::class.java.name, shadowOf(app).nextStoppedService.component!!.className)
    controller.destroy()
  }

  @Test
  fun aStartAfterAWaitingStopCancelsTheStop() {
    CallService.start(app, camera = false)
    CallService.stop(app)
    CallService.start(app, camera = false)

    val first = deliver(1)
    assertFalse(shadowOf(first.get()).isStoppedBySelf)
    first.destroy()
  }

  // Mic denied, camera on: the held stop still reaches the foreground, as a
  // camera service from Android 10 on; Android 9 has no service types
  // (CallService.startForegroundWith's SDK_INT < Q branch).
  @Test
  fun aHeldStopOnACameraOnlyCallReachesTheForegroundAsACameraService() {
    shadowOf(app).denyPermissions(Manifest.permission.RECORD_AUDIO)
    shadowOf(app).grantPermissions(Manifest.permission.CAMERA)
    CallService.start(app, camera = true)
    CallService.stop(app)

    val controller = deliver(1, camera = true)
    val service = shadowOf(controller.get())
    assertEquals(CALL_NOTIFICATION, service.lastForegroundNotificationId)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA, controller.get().foregroundServiceType)
    }
    assertTrue(service.isForegroundStopped)
    assertTrue(service.isStoppedBySelf)
    controller.destroy()
  }

  // A rejoin right after Leave asks for the next start before the old
  // service is gone: its end must not forget that start.
  @Test
  fun theOldServiceEndingKeepsARejoinsStart() {
    CallService.start(app, camera = false)
    val first = deliver(1)
    CallService.stop(app)
    assertEquals(CallService::class.java.name, shadowOf(app).nextStoppedService.component!!.className)

    CallService.start(app, camera = false)
    first.destroy()
    CallService.stop(app)

    assertNull(shadowOf(app).nextStoppedService)
  }

  // Two starts on their way and one stop: each start reaches the foreground,
  // and each stops only for its own id, so the last one ends the service.
  @Test
  fun aHeldStopWaitsForEveryStartOnItsWay() {
    CallService.start(app, camera = false)
    CallService.start(app, camera = false)
    CallService.stop(app)

    val controller = deliver(1)
    val service = shadowOf(controller.get())
    assertEquals(CALL_NOTIFICATION, service.lastForegroundNotificationId)
    assertEquals(1, service.stopSelfResultId)

    controller.startCommand(0, 2)
    assertTrue(service.isForegroundStopped)
    assertEquals(2, service.stopSelfResultId)
    controller.destroy()
  }

  // A refused start (no permission yet) stops only for itself: a later start
  // on its way still arrives, and the count of starts on their way ends at
  // zero, so the next Leave stops the service. Android 10 on: Android 9 has
  // no service types, so it never refuses this start (covered by
  // CallServicePluginTest.onAndroid9AServiceStartedWithoutPermissionStillReachesTheForeground).
  @Test
  @Config(sdk = [TestSdks.ANDROID_14, TestSdks.TARGET])
  fun aRefusedStartLeavesALaterStartToArrive() {
    shadowOf(app).denyPermissions(Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA)
    CallService.start(app, camera = false)
    CallService.start(app, camera = false)

    val controller = deliver(1)
    val service = shadowOf(controller.get())
    assertTrue(service.isStoppedBySelf)
    assertEquals(1, service.stopSelfResultId)

    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    controller.startCommand(0, 2)
    assertEquals(CALL_NOTIFICATION, service.lastForegroundNotificationId)
    assertFalse(CallService.isStarting())
    assertTrue(CallService.isLive())

    CallService.stop(app)
    assertEquals(CallService::class.java.name, shadowOf(app).nextStoppedService.component!!.className)
    controller.destroy()
  }

  private companion object {
    const val CALL_NOTIFICATION = 4101
  }
}
