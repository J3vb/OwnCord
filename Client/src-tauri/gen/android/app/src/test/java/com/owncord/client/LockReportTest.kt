package com.owncord.client

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LockReportTest {
  private val lock = LockReport()

  @Test
  fun aLockAndroidCannotReadCountsAsLocked() {
    assertTrue(lock.read(null, true, false).locked)
    assertTrue(lock.read(true, true, false).locked)
    assertFalse(lock.read(false, true, false).locked)
  }

  @Test
  fun theScreenOffCountsAsLockedUntilItIsOnAgain() {
    assertTrue(lock.screenOff(false).locked)
    // Inside the phone's lock delay the keyguard is not up yet: the screen
    // being off still holds the lock.
    assertTrue(lock.read(false, false, false).locked)
    assertTrue(lock.read(false, false, true).locked)
    // On again inside the delay: the keyguard says what holds.
    assertFalse(lock.read(false, true, false).locked)
  }

  @Test
  fun anUnlockOpensTheAppOnlyWithTheScreenOn() {
    assertTrue(lock.read(true, true, true).locked)
    assertFalse(lock.unlocked(true, true).locked)
    assertTrue(lock.unlocked(false, true).locked)
  }

  @Test
  fun eachReportSaysWhetherTheAppIsOverTheLockScreen() {
    assertTrue(lock.read(true, true, true).overLock)
    assertFalse(lock.read(true, true, false).overLock)
    assertTrue(lock.screenOff(true).overLock)
  }

  @Test
  fun eachReportIsNewerThanTheOneBefore() {
    val first = lock.read(false, true, false)
    val second = lock.screenOff(false)
    val third = lock.unlocked(true, false)
    assertTrue(first.seq < second.seq)
    assertTrue(second.seq < third.seq)
  }
}
