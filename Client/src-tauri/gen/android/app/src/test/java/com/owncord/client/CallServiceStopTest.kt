package com.owncord.client

import android.Manifest
import android.app.Application
import android.content.Intent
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

  private fun deliver(startId: Int) =
    Robolectric.buildService(CallService::class.java, Intent(app, CallService::class.java))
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

  private companion object {
    const val CALL_NOTIFICATION = 4101
  }
}
