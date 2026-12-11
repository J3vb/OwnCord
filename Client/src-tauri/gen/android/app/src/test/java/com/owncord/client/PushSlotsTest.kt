package com.owncord.client

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PushSlotsTest {
  @Test
  fun aServerKeepsItsIdSoItsNextPushReplacesTheLast() {
    val taken = mapOf("a.example:8443" to 4203)
    assertEquals(4203, PushSlots.idFor("a.example:8443", taken))
  }

  @Test
  fun aNewServerTakesTheLowestFreeId() {
    val taken = mapOf("a" to PushSlots.FIRST_ID, "b" to PushSlots.FIRST_ID + 2)
    assertEquals(PushSlots.FIRST_ID + 1, PushSlots.idFor("c", taken))
  }

  @Test
  fun noIdIsLeftOnceEveryOneIsTaken() {
    val taken = (0 until PushSlots.COUNT).associate { "s$it" to PushSlots.FIRST_ID + it }
    assertNull(PushSlots.idFor("new", taken))
  }

  @Test
  fun idsStayClearOfTheCallNotifications() {
    val ids = PushSlots.FIRST_ID until PushSlots.FIRST_ID + PushSlots.COUNT
    assert(4101 !in ids && 4102 !in ids)
  }

  @Test
  fun readsTheKindOfAPush() {
    assertEquals(PushPayload.ACTIVITY, PushPayload.kindOf("""{"t":"activity"}"""))
    assertEquals(PushPayload.ACTIVITY, PushPayload.kindOf("""{ "t" : "activity" }"""))
    assertNull(PushPayload.kindOf("""{"x":"activity"}"""))
    assertNull(PushPayload.kindOf("not json"))
  }

  @Test
  fun readsTheAttentionPushWhichCarriesNoChannel() {
    assertEquals(PushPayload.ATTENTION, PushPayload.kindOf("""{"t":"attention"}"""))
    assertNull(PushPayload.channelOf("""{"t":"attention"}"""))
  }

  @Test
  fun readsTheJoinAlarmPush() {
    assertEquals(PushPayload.JOIN_ALARM, PushPayload.kindOf("""{"t":"join_alarm"}"""))
    assertNull(PushPayload.channelOf("""{"t":"join_alarm"}"""))
  }

  @Test
  fun aJoinAlarmTapHasItsOwnRequestCode() {
    val instance = "chat.example#7"
    assertNotEquals(instance.hashCode(), PushJoinAlarm.requestCode(instance))
  }

  @Test
  fun readsTheDmARingIsFor() {
    assertEquals(PushPayload.RING, PushPayload.kindOf("""{"t":"ring","c":42}"""))
    assertEquals(42L, PushPayload.channelOf("""{"t":"ring","c":42}"""))
    assertEquals(7L, PushPayload.channelOf("""{"t":"ring_end", "c" : 7}"""))
    assertNull(PushPayload.channelOf("""{"t":"ring"}"""))
    assertNull(PushPayload.channelOf("""{"t":"ring","c":0}"""))
    assertNull(PushPayload.channelOf("""{"t":"ring","c":1234567890123456789}"""))
  }

  @Test
  fun aRingShowsOnlyWhileTheAppIsAwayAndNothingRingsYet() {
    val ring = PushPayload.RING
    assertEquals(PushRingRule.Step.RING, PushRingRule.step(ring, 5, onPage = false, alreadyUp = false))
    assertEquals(PushRingRule.Step.NONE, PushRingRule.step(ring, 5, onPage = true, alreadyUp = false))
    assertEquals(PushRingRule.Step.NONE, PushRingRule.step(ring, 5, onPage = false, alreadyUp = true))
    assertEquals(PushRingRule.Step.NONE, PushRingRule.step(ring, null, onPage = false, alreadyUp = false))
  }

  @Test
  fun theEndOfARingAlwaysTakesItDown() {
    val end = PushPayload.RING_END
    assertEquals(PushRingRule.Step.END, PushRingRule.step(end, 5, onPage = true, alreadyUp = true))
    assertEquals(PushRingRule.Step.END, PushRingRule.step(end, 5, onPage = false, alreadyUp = false))
    assertEquals(PushRingRule.Step.NONE, PushRingRule.step(end, null, onPage = false, alreadyUp = true))
    assertEquals(PushRingRule.Step.NONE, PushRingRule.step(PushPayload.ACTIVITY, 5, onPage = false, alreadyUp = false))
  }

  @Test
  fun onlyThePushOfTheServerThePageIsOnIsThePagesToShow() {
    assertTrue(PushOnPage.of(onScreen = true, live = "a#1", instance = "a#1"))
    // The page is on another server: it never hears of this one's message or call.
    assertFalse(PushOnPage.of(onScreen = true, live = "b#1", instance = "a#1"))
    assertFalse(PushOnPage.of(onScreen = true, live = null, instance = "a#1"))
    assertFalse(PushOnPage.of(onScreen = false, live = "a#1", instance = "a#1"))
  }

  @Test
  fun anotherServersRingStillRingsWithTheAppOpen() {
    val onPage = PushOnPage.of(onScreen = true, live = "b#1", instance = "a#1")
    assertEquals(PushRingRule.Step.RING, PushRingRule.step(PushPayload.RING, 5, onPage, alreadyUp = false))
  }
}
