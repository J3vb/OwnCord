package com.owncord.client

import android.Manifest
import android.app.Application
import android.app.Notification
import android.content.Intent
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

// The call notification below Android 12, where Android has no ongoing-call
// look: a plain ongoing notification that carries Leave as an ordinary button.
@RunWith(RobolectricTestRunner::class)
class CallNotificationTest {
  private val app: Application = RuntimeEnvironment.getApplication()

  @After
  fun reset() {
    CallService.resetForTest()
  }

  @Test
  @Config(sdk = [TestSdks.ANDROID_9])
  fun onAndroid9TheCallNotificationIsPlainWithBothButtons() {
    CallService.resetForTest()
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    CallService.face = CallFace(CallFace.LIVE, "In a call", "Mute", "Leave")

    val controller = Robolectric.buildService(CallService::class.java, Intent(app, CallService::class.java))
      .create()
      .startCommand(0, 1)
    val notification = shadowOf(controller.get()).lastForegroundNotification

    assertNull(notification.extras.getString(Notification.EXTRA_TEMPLATE))
    assertEquals(listOf("Mute", "Leave"), notification.actions.map { it.title.toString() })
    assertEquals(Notification.FLAG_ONGOING_EVENT, notification.flags and Notification.FLAG_ONGOING_EVENT)
    controller.destroy()
  }
}
