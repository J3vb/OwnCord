package com.owncord.client

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LockReportTest {
  private val lock = LockReport()

  @Test
  fun aLockAndroidCannotReadCountsAsLocked() {
    assertTrue(lock.read(null).locked)
    assertTrue(lock.read(true).locked)
    assertFalse(lock.read(false).locked)
  }

  @Test
  fun theScreenGoingOffCountsAsLockedBeforeTheKeyguardSaysSo() {
    assertFalse(lock.read(false).locked)
    assertTrue(lock.screenOff().locked)
    // On again inside the phone's lock delay: the keyguard says what holds.
    assertFalse(lock.read(false).locked)
  }

  @Test
  fun onlyAnUnlockTheUserFinishedOpensTheApp() {
    assertTrue(lock.read(true).locked)
    assertFalse(lock.dismissed().locked)
  }

  @Test
  fun eachReportIsNewerThanTheOneBefore() {
    val first = lock.read(false)
    val second = lock.screenOff()
    val third = lock.dismissed()
    assertTrue(first.seq < second.seq)
    assertTrue(second.seq < third.seq)
  }
}
