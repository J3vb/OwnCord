package com.owncord.client

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CallWantsTest {
  private val wants = CallWants()

  // A call that is joined with its service running, as the tests below start.
  private fun joined(camera: Boolean = false) {
    wants.take(active = true, camera = camera, videoOnScreen = false, running = false)
  }

  @Test
  fun aCallStartsTheServiceAndItsEndStopsIt() {
    val join = wants.take(active = true, camera = false, videoOnScreen = false, running = false)
    assertEquals(CallWants.Service.START, join.service)
    assertFalse(join.screenOn)

    val leave = wants.take(active = false, camera = false, videoOnScreen = false, running = true)
    assertEquals(CallWants.Service.STOP, leave.service)
    assertFalse(wants.active)
  }

  @Test
  fun theCameraGoingOnOrOffInFrontStartsTheServiceAgain() {
    joined()
    val on = wants.take(active = true, camera = true, videoOnScreen = false, running = true)
    assertEquals(CallWants.Service.START, on.service)
    assertTrue(wants.camera)

    val off = wants.take(
      active = true, camera = false, videoOnScreen = false, running = true, runningCamera = true,
    )
    assertEquals(CallWants.Service.START, off.service)
    assertFalse(wants.camera)
  }

  @Test
  fun aCameraPausedAsTheAppLeftKeepsTheRunningServiceAsItIs() {
    joined(camera = true)
    // The app went to the background and the webview paused the camera: a
    // start from there may be refused, or refuse the microphone.
    val off = wants.take(
      active = true, camera = false, videoOnScreen = false, running = true,
      inFront = false, runningCamera = true,
    )
    assertEquals(CallWants.Service.KEEP, off.service)
    assertFalse(wants.camera)

    // Back in front, the camera comes on again: the service still covers it.
    val on = wants.take(
      active = true, camera = true, videoOnScreen = false, running = true, runningCamera = true,
    )
    assertEquals(CallWants.Service.KEEP, on.service)
  }

  @Test
  fun aCameraOffWithAServiceThatNeverCoveredItChangesNothing() {
    joined(camera = true)
    // The camera permission was missing when the service started.
    val off = wants.take(
      active = true, camera = false, videoOnScreen = false, running = true, runningCamera = false,
    )
    assertEquals(CallWants.Service.KEEP, off.service)
  }

  @Test
  fun aRefusedStartKeepsAServiceThatWasAlreadyInTheForeground() {
    val mic = 128 // ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
    val micAndCamera = mic or 64 // | FOREGROUND_SERVICE_TYPE_CAMERA
    assertEquals(micAndCamera, CallNotice.afterRefusal(wasLive = true, liveTypes = micAndCamera))
    assertEquals(0, CallNotice.afterRefusal(wasLive = true, liveTypes = 0))
    // A first start that Android refused has nothing to keep: it stops.
    assertEquals(null, CallNotice.afterRefusal(wasLive = false, liveTypes = 0))
  }

  @Test
  fun aPictureOnScreenChangesTheScreenAndLeavesARunningServiceAlone() {
    joined(camera = true)
    val shown = wants.take(active = true, camera = true, videoOnScreen = true, running = true)
    assertEquals(CallWants.Service.KEEP, shown.service)
    assertTrue(shown.screenOn)

    val gone = wants.take(active = true, camera = true, videoOnScreen = false, running = true)
    assertEquals(CallWants.Service.KEEP, gone.service)
    assertFalse(gone.screenOn)
  }

  @Test
  fun aCallThatEndsWithAPictureStillUpLetsTheScreenSleep() {
    joined()
    wants.take(active = true, camera = false, videoOnScreen = true, running = true)
    val leave = wants.take(active = false, camera = false, videoOnScreen = true, running = true)
    assertEquals(CallWants.Service.STOP, leave.service)
    assertFalse(leave.screenOn)
  }

  @Test
  fun aPictureOutsideACallKeepsNothingOn() {
    val step = wants.take(active = false, camera = false, videoOnScreen = true, running = false)
    assertEquals(CallWants.Service.KEEP, step.service)
    assertFalse(step.screenOn)
  }

  @Test
  fun aStartThatDidNotTakeIsAskedAgainByTheNextUpdate() {
    joined()
    // The first start was refused or waits for the mic permission.
    val next = wants.take(active = true, camera = false, videoOnScreen = true, running = false)
    assertEquals(CallWants.Service.START, next.service)
    assertTrue(next.screenOn)
  }

  private val open = CallFace(CallFace.LIVE, "In a call", "Mute", "Leave")
  private val muted = CallFace(CallFace.MUTED, "In a call, muted", "Unmute", "Leave")

  @Test
  fun aMuteWritesTheNotificationAgainAndLeavesARunningServiceAlone() {
    wants.take(active = true, camera = false, videoOnScreen = false, running = false, face = open)
    val mute = wants.take(active = true, camera = false, videoOnScreen = false, running = true, face = muted)
    assertEquals(CallWants.Service.KEEP, mute.service)
    assertTrue(mute.renotify)
    assertEquals(muted, wants.face)

    // The same words again are nothing new.
    val same = wants.take(active = true, camera = false, videoOnScreen = true, running = true, face = muted)
    assertFalse(same.renotify)
  }

  @Test
  fun aServiceThatStartsReadsItsWordsAsItStarts() {
    val join = wants.take(active = true, camera = false, videoOnScreen = false, running = false, face = open)
    assertEquals(CallWants.Service.START, join.service)
    assertFalse(join.renotify)

    // Muted in the same breath as the camera went on: the start carries both.
    val both = wants.take(active = true, camera = true, videoOnScreen = false, running = true, face = muted)
    assertEquals(CallWants.Service.START, both.service)
    assertFalse(both.renotify)
  }

  @Test
  fun aCallThatEndsWritesNothing() {
    wants.take(active = true, camera = false, videoOnScreen = false, running = false, face = open)
    val leave = wants.take(active = false, camera = false, videoOnScreen = false, running = true, face = CallFace.PLAIN)
    assertEquals(CallWants.Service.STOP, leave.service)
    assertFalse(leave.renotify)
  }

  @Test
  fun theInCallNotificationTakesAndroidsCallLookOnTwelveAndNewer() {
    assertTrue(CallNotice.callStyle(wanted = true, sdk = 31, leaveLabel = "Leave"))
    assertTrue(CallNotice.callStyle(wanted = true, sdk = 36, leaveLabel = "Leave"))
    // Android 11 has no CallStyle; the plain notification and its buttons stay.
    assertFalse(CallNotice.callStyle(wanted = true, sdk = 30, leaveLabel = "Leave"))
    // Before the webview gave the call its buttons, there is no Leave to hang up with.
    assertFalse(CallNotice.callStyle(wanted = true, sdk = 34, leaveLabel = ""))
    // Android refused the look once: the plain one is built instead.
    assertFalse(CallNotice.callStyle(wanted = false, sdk = 34, leaveLabel = "Leave"))
  }
}
