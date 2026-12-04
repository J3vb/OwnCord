package com.owncord.client

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OverLockTest {
  private val lock = OverLock()

  @Test
  fun aRingThatEndsUnansweredTakesItDownAtOnce() {
    assertFalse(lock.up)
    lock.ringUp()
    assertTrue(lock.up)
    // Declined, missed, or replaced by another ring: the page takes it down.
    lock.ringDown()
    assertFalse(lock.up)
  }

  @Test
  fun aRingThatRunsOutTakesItDown() {
    val ring = lock.ringUp()!!
    assertTrue(lock.expired(ring))
    assertFalse(lock.up)
  }

  @Test
  fun anAnsweredRingStaysOverTheLockScreenUntilItsCallEnds() {
    lock.ringUp()
    lock.answered()
    // The ring comes down as the call is answered: the call is still to show.
    lock.ringDown()
    assertTrue(lock.up)
    lock.callJoined()
    assertEquals(OverLock.Phase.IN_CALL, lock.phase)
    lock.callEnded()
    assertFalse(lock.up)
  }

  @Test
  fun ringUpCallJoinedRingDeclinedComesDown() {
    lock.ringUp()
    // Some call joined while it rang: not yet known to be this ring's answer.
    lock.callJoined()
    assertEquals(OverLock.Phase.JOINED_WHILE_RINGING, lock.phase)
    assertTrue(lock.up)
    lock.ringDown()
    assertFalse(lock.up)
  }

  @Test
  fun ringUpCallJoinedThenAnsweredStays() {
    lock.ringUp()
    lock.callJoined()
    // The answer comes after the join: no wait for a join that already came.
    assertNull(lock.answered())
    assertEquals(OverLock.Phase.IN_CALL, lock.phase)
    lock.ringDown()
    assertTrue(lock.up)
    lock.callEnded()
    assertFalse(lock.up)
  }

  @Test
  fun aRingAnsweredDuringACallHoldsTheScreenForItAtOnce() {
    val ring = lock.ringUp()!!
    // Already in a call: no join will come, so no wait may run out mid-call.
    assertNull(lock.answered(inCall = true))
    assertEquals(OverLock.Phase.IN_CALL, lock.phase)
    lock.ringDown()
    assertFalse(lock.expired(ring))
    assertTrue(lock.up)
    lock.callEnded()
    assertFalse(lock.up)
  }

  @Test
  fun aProvisionalCallComesDownWhenItsRingRunsOut() {
    lock.ringUp()
    lock.callJoined()
    // Rung again: its time starts over, still provisional.
    val again = lock.ringUp()!!
    assertEquals(OverLock.Phase.JOINED_WHILE_RINGING, lock.phase)
    assertTrue(lock.expired(again))
    assertFalse(lock.up)
  }

  @Test
  fun anAnswerWhoseCallNeverJoinsComesDownAfterItsWait() {
    val ring = lock.ringUp()!!
    val wait = lock.answered()!!
    // The ring's own timeout no longer counts once it was answered.
    assertFalse(lock.expired(ring))
    assertTrue(lock.up)
    assertTrue(lock.expired(wait))
    assertFalse(lock.up)
  }

  @Test
  fun aJoinedCallOutlivesTheWaitsBeforeIt() {
    val ring = lock.ringUp()!!
    val wait = lock.answered()!!
    lock.callJoined()
    assertFalse(lock.expired(ring))
    assertFalse(lock.expired(wait))
    assertTrue(lock.up)
    // A second ring during the call changes nothing, and its end neither.
    assertNull(lock.ringUp())
    lock.ringDown()
    assertTrue(lock.up)
  }

  @Test
  fun aCallJoinedWithNoRingNeverShowsOverTheLockScreen() {
    lock.callJoined()
    assertFalse(lock.up)
    assertNull(lock.answered())
    assertFalse(lock.up)
  }

  @Test
  fun theTimeoutOfARingShownAgainOrAlreadyEndedTakesNothingDown() {
    val first = lock.ringUp()!!
    val again = lock.ringUp()!!
    assertFalse(lock.expired(first))
    assertTrue(lock.up)

    lock.ringDown()
    assertFalse(lock.expired(again))
    val next = lock.ringUp()!!
    assertFalse(lock.expired(again))
    assertTrue(lock.up)
    assertTrue(lock.expired(next))
  }
}
