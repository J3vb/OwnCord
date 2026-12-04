package com.owncord.client

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CallButtonsTest {
  private var made = 0
  private val buttons = CallButtons { "token-${++made}" }

  // An intent from the receiver only this app can reach.
  private fun received(action: String?, channelId: Long? = null): CallEvent? =
    buttons.read(action, channelId, null, throughActivity = false)

  // An intent that opened the app, which any app can send.
  private fun opened(action: String?, channelId: Long?, token: String?): CallEvent? =
    buttons.read(action, channelId, token, throughActivity = true)

  @Test
  fun theCallsOwnButtonsReachTheWebviewByName() {
    assertEquals(CallEvent.MUTE, received(CallActions.MUTE)?.kind)
    assertEquals(CallEvent.UNMUTE, received(CallActions.UNMUTE)?.kind)
    val leave = received(CallActions.LEAVE)
    assertEquals(CallEvent.LEAVE, leave?.kind)
    assertNull(leave?.channelId)
  }

  @Test
  fun aButtonSentThroughTheActivityIsNotHeard() {
    assertNull(opened(CallActions.MUTE, null, null))
    assertNull(opened(CallActions.UNMUTE, null, null))
    assertNull(opened(CallActions.LEAVE, null, null))
    assertNull(opened(CallActions.DECLINE, 7, null))
  }

  @Test
  fun declineNamesTheCallItDeclines() {
    val decline = received(CallActions.DECLINE, 7)
    assertEquals(CallEvent.DECLINE, decline?.kind)
    assertEquals(7L, decline?.channelId)
    assertNull(received(CallActions.DECLINE))
  }

  @Test
  fun acceptAndATapCountOnlyWithTheTokenOfTheRingShown() {
    val token = buttons.ringUp(7)
    val accept = opened(CallActions.ACCEPT, 7, token)
    assertEquals(CallEvent.ACCEPT, accept?.kind)
    assertEquals(7L, accept?.channelId)
    assertEquals(CallEvent.OPEN, opened(CallActions.OPEN, 7, token)?.kind)

    assertNull(opened(CallActions.ACCEPT, 7, "guess"))
    assertNull(opened(CallActions.ACCEPT, 7, null))
    assertNull(opened(CallActions.ACCEPT, 8, token))
    assertNull(opened(CallActions.ACCEPT, null, token))
    assertNull(buttons.read(CallActions.ACCEPT, 7, token, throughActivity = false))
  }

  @Test
  fun noRingShownMeansNoTokenFits() {
    assertNull(opened(CallActions.ACCEPT, 7, "token-1"))
    assertNull(opened(CallActions.OPEN, 7, null))
  }

  @Test
  fun aRingThatIsOverStillPassesItsAcceptOn() {
    val token = buttons.ringUp(7)
    assertTrue(buttons.ringDown(7))
    // The webview opens the conversation for it and joins nothing.
    assertEquals(CallEvent.ACCEPT, opened(CallActions.ACCEPT, 7, token)?.kind)
  }

  @Test
  fun aNewerRingTakesTheTokenOver() {
    val first = buttons.ringUp(7)
    val second = buttons.ringUp(9)
    assertNull(opened(CallActions.ACCEPT, 7, first))
    assertEquals(9L, opened(CallActions.ACCEPT, 9, second)?.channelId)
  }

  @Test
  fun aRingShownAgainKeepsItsToken() {
    val first = buttons.ringUp(7)
    // Rung again while it is up: a press already on its way still counts.
    assertEquals(first, buttons.ringUp(7))
    assertEquals(CallEvent.ACCEPT, opened(CallActions.ACCEPT, 7, first)?.kind)

    // The same conversation calls again after that ring came down: a new ring.
    assertTrue(buttons.ringDown(7))
    val later = buttons.ringUp(7)
    assertNotEquals(first, later)
    assertNull(opened(CallActions.ACCEPT, 7, first))
    assertEquals(CallEvent.ACCEPT, opened(CallActions.ACCEPT, 7, later)?.kind)
  }

  @Test
  fun eachConversationsRingKeepsButtonsOfItsOwn() {
    assertNotEquals(CallActions.requestCode(7), CallActions.requestCode(9))
    assertEquals(CallActions.requestCode(7), CallActions.requestCode(7))
    // The call's own buttons name no conversation and share one.
    assertEquals(0, CallActions.requestCode(null))
  }

  @Test
  fun onlyTheRingThatIsUpComesDown() {
    buttons.ringUp(7)
    assertFalse(buttons.ringDown(9))
    assertTrue(buttons.ringDown(7))
    assertFalse(buttons.ringDown(7))
  }

  @Test
  fun anIntentThatIsNotACallButtonIsNothing() {
    assertNull(received(null))
    assertNull(received("android.intent.action.MAIN"))
    assertNull(opened("android.intent.action.SEND", 7, "token-1"))
    assertFalse(CallActions.names(null))
    assertFalse(CallActions.names("android.intent.action.MAIN"))
    for (action in listOf(
      CallActions.MUTE, CallActions.UNMUTE, CallActions.LEAVE,
      CallActions.ACCEPT, CallActions.DECLINE, CallActions.OPEN,
    )) {
      assertTrue(CallActions.names(action))
    }
  }

  @Test
  fun theMicrophoneButtonFollowsWhoMutedIt() {
    assertEquals(CallActions.MUTE, CallFace(CallFace.LIVE, "In a call", "Mute", "Leave").micAction())
    assertEquals(CallActions.UNMUTE, CallFace(CallFace.MUTED, "Muted", "Unmute", "Leave").micAction())
    // Muted by a moderator: not the member's to lift, so no button.
    assertNull(CallFace("locked", "Muted by a moderator", "Unmute", "Leave").micAction())
    assertNull(CallFace(CallFace.LIVE, "In a call", null, "Leave").micAction())
    assertNull(CallFace.PLAIN.micAction())
  }

  @Test
  fun saysWhichRingIsUp() {
    assertFalse(buttons.isUp(5))
    buttons.ringUp(5)
    assertTrue(buttons.isUp(5))
    assertFalse(buttons.isUp(6))
    buttons.ringDown(5)
    assertFalse(buttons.isUp(5))
  }

  @Test
  fun aPressThroughTheActivityCountsOnce() {
    val token = buttons.ringUp(50)
    assertEquals(CallEvent.OPEN, opened(CallActions.OPEN, 50, token)?.kind)
    assertEquals(CallEvent.ACCEPT, opened(CallActions.ACCEPT, 50, token)?.kind)
    // The activity rebuilt on the intent that started it: nothing again.
    assertNull(opened(CallActions.ACCEPT, 50, token))
    assertNull(opened(CallActions.OPEN, 50, token))
    buttons.ringDown(50)
    val next = buttons.ringUp(50)
    assertEquals(CallEvent.ACCEPT, opened(CallActions.ACCEPT, 50, next)?.kind)
  }

  @Test
  fun aRingShownAgainCanBeTappedAgain() {
    val token = buttons.ringUp(50)
    assertEquals(CallEvent.OPEN, opened(CallActions.OPEN, 50, token)?.kind)
    assertEquals(token, buttons.ringUp(50))
    assertEquals(CallEvent.OPEN, opened(CallActions.OPEN, 50, token)?.kind)
  }

  @Test
  fun overlappingRingsRepostTheEarlierRingWhenTheTopEnds() {
    val argsA = ShowRingArgs().apply { channelId = 7; title = "Alice" }
    val argsB = ShowRingArgs().apply { channelId = 9; title = "Bob" }
    val tokA = buttons.ringUp(7, argsA)
    val tokB = buttons.ringUp(9, argsB)
    assertTrue(buttons.isUp(7))
    assertTrue(buttons.isUp(9))
    assertNull(opened(CallActions.ACCEPT, 7, tokA))

    val dismissal = buttons.ringDismiss(9)
    assertTrue(dismissal is CallButtons.RingDismissal.Repost)
    val repost = (dismissal as CallButtons.RingDismissal.Repost).entry
    assertEquals(7L, repost.channelId)
    assertEquals(tokA, repost.token)
    assertEquals("Alice", repost.args?.title)
    assertFalse(buttons.isUp(9))
    assertTrue(buttons.isUp(7))
    assertEquals(CallEvent.ACCEPT, opened(CallActions.ACCEPT, 7, tokA)?.kind)
    assertEquals(CallEvent.OPEN, opened(CallActions.OPEN, 7, tokA)?.kind)

    assertTrue(buttons.ringDismiss(7) is CallButtons.RingDismissal.CancelAll)
    assertFalse(buttons.isUp(7))
  }

  @Test
  fun aBackgroundedRingEndingLeavesTheNewerRingOnScreen() {
    val tokA = buttons.ringUp(7, ShowRingArgs().apply { channelId = 7; title = "Alice" })
    val tokB = buttons.ringUp(9, ShowRingArgs().apply { channelId = 9; title = "Bob" })
    assertTrue(buttons.ringDismiss(7) is CallButtons.RingDismissal.KeepCurrent)
    assertFalse(buttons.isUp(7))
    assertTrue(buttons.isUp(9))
    assertNull(opened(CallActions.ACCEPT, 7, tokA))
    assertEquals(9L, opened(CallActions.ACCEPT, 9, tokB)?.channelId)
    assertTrue(buttons.ringDismiss(9) is CallButtons.RingDismissal.CancelAll)
  }

  @Test
  fun sameChannelIdAcrossInstancesTracksEachServerSeparately() {
    val args1 = ShowRingArgs().apply { channelId = 42; title = "Alice (S1)" }
    val args2 = ShowRingArgs().apply { channelId = 42; title = "Bob (S2)" }
    val tok1 = buttons.ringUp(42, args1, instance = "srv-1")
    val tok2 = buttons.ringUp(42, args2, instance = "srv-2")
    assertTrue(buttons.hasInstanceRing("srv-1", 42))
    assertTrue(buttons.hasInstanceRing("srv-2", 42))
    assertFalse(buttons.ringDown(42, instance = "srv-2"))
    assertFalse(buttons.hasInstanceRing("srv-2", 42))
    assertTrue(buttons.hasInstanceRing("srv-1", 42))
    assertEquals(42L, opened(CallActions.ACCEPT, 42, tok1)?.channelId)
    assertNull(opened(CallActions.ACCEPT, 42, tok2))
    assertTrue(buttons.ringDown(42, instance = "srv-1"))
    assertFalse(buttons.isUp(42))
  }

  @Test
  fun attachShownReKeysAndUpdatesArgsForLegacyPushRing() {
    val args1 = ShowRingArgs().apply { channelId = 42; title = "Alice (S1)" }
    val args2 = ShowRingArgs().apply { channelId = 42; title = "Bob (S2)" }
    val tok1 = buttons.ringUp(42)
    buttons.attachShown(42, tok1, args1, "srv-1")
    val tok2 = buttons.ringUp(42)
    buttons.attachShown(42, tok2, args2, "srv-2")

    assertTrue(buttons.hasInstanceRing("srv-1", 42))
    assertTrue(buttons.hasInstanceRing("srv-2", 42))
    val dismissal = buttons.ringDismiss(42, "srv-2")
    assertTrue(dismissal is CallButtons.RingDismissal.Repost)
    val repost = (dismissal as CallButtons.RingDismissal.Repost).entry
    assertEquals("srv-1", repost.instance)
    assertEquals(tok1, repost.token)
    assertEquals("Alice (S1)", repost.args?.title)
  }
}
