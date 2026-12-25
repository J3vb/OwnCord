package com.owncord.client

import android.app.NotificationManager
import android.content.Context
import android.os.Looper
import androidx.appcompat.app.AppCompatActivity
import java.time.Duration
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.unifiedpush.android.connector.data.PublicKeySet
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

// The page's register call waits in PushHub for the push app's answer, which
// comes through OwnCordPushService; pushes are shown from there with no page.
@RunWith(RobolectricTestRunner::class)
class PushHubAndServiceTest {
  private val activity = Robolectric.buildActivity(AppCompatActivity::class.java).get()
  private val context: Context = activity.applicationContext
  private val notifications = context.getSystemService(NotificationManager::class.java)

  @After
  fun leaveNoPushState() {
    PushHub.plugin = null
    PushHub.live = null
    CallRingState.buttons.ringDown(RING_CHANNEL)
    CallRingState.pushOwner = null
    CallRing.cancel(context)
  }

  private fun idle() = shadowOf(Looper.getMainLooper()).idle()

  private fun rejection(call: RecordedInvoke): String {
    val (resolved, payload) = call.awaitAnswer()
    assertFalse(resolved)
    return payload.getString("message")
  }

  private fun endpoint(keys: PublicKeySet?) = PushEndpoint("https://push.example/up/abc", keys, temporary = false)

  @Test
  fun aSecondRegistrationForTheSameServerSupersedesTheFirst() {
    val first = RecordedInvoke()
    val second = RecordedInvoke()
    PushHub.await("superseded.example", first.invoke)
    PushHub.await("superseded.example", second.invoke)

    assertEquals(PushErrors.SUPERSEDED, rejection(first))
    assertTrue(second.answers.isEmpty())

    PushHub.endpoint("superseded.example", endpoint(PublicKeySet("p", "a")))
    idle()
    assertTrue(second.awaitAnswer().first)
    assertEquals(1, first.answers.size)
  }

  @Test
  fun anEndpointWithoutKeysIsRefused() {
    val call = RecordedInvoke()
    PushHub.await("nokeys.example", call.invoke)
    PushHub.endpoint("nokeys.example", endpoint(null))
    idle()
    assertEquals(PushErrors.NO_KEYS, rejection(call))
  }

  @Test
  fun anEndpointWithKeysAnswersTheRegistration() {
    val call = RecordedInvoke()
    PushHub.await("keys.example", call.invoke)
    PushHub.endpoint("keys.example", endpoint(PublicKeySet("BPUBLIC", "AUTH")))
    idle()

    val (resolved, payload) = call.awaitAnswer()
    assertTrue(resolved)
    assertEquals("https://push.example/up/abc", payload.getString("endpoint"))
    assertEquals("BPUBLIC", payload.getString("p256dh"))
    assertEquals("AUTH", payload.getString("auth"))
  }

  // The push app moved a registration by itself: no call waits, so the page
  // hears of it as an event and sends the new endpoint to its server.
  @Test
  fun anEndpointNobodyAskedForReachesThePageAsAnEvent() {
    val plugin = PushPlugin(activity)
    val listener = RecordedListener(plugin, "endpoint")
    PushHub.plugin = plugin

    PushHub.endpoint("moved.example", endpoint(PublicKeySet("p", "a")))
    idle()

    assertEquals(1, listener.events.size)
    val event = listener.events.single()
    assertEquals("moved.example", event.getString("instance"))
    assertEquals("https://push.example/up/abc", event.getString("endpoint"))
    assertEquals("p", event.getString("p256dh"))
    assertEquals("a", event.getString("auth"))
  }

  // A push app may answer one registration twice: the second answer, with the
  // same endpoint and keys, must not reach the page, or the page registers
  // again and the push app answers again, without end.
  @Test
  fun aRepeatedAnswerNobodyAskedForStaysQuiet() {
    val plugin = PushPlugin(activity)
    val listener = RecordedListener(plugin, "endpoint")
    PushHub.plugin = plugin
    val call = RecordedInvoke()
    PushHub.await("twice.example", call.invoke)

    PushHub.endpoint("twice.example", endpoint(PublicKeySet("p", "a")))
    PushHub.endpoint("twice.example", endpoint(PublicKeySet("p", "a")))
    idle()
    assertTrue(call.awaitAnswer().first)
    assertTrue(listener.events.isEmpty())

    // New keys are news.
    PushHub.endpoint("twice.example", endpoint(PublicKeySet("p2", "a2")))
    idle()
    assertEquals(1, listener.events.size)
    assertEquals("p2", listener.events.single().getString("p256dh"))

    // After an unregister the same endpoint is news again.
    PushHub.unregistered("twice.example")
    PushHub.endpoint("twice.example", endpoint(PublicKeySet("p2", "a2")))
    idle()
    assertEquals(2, listener.events.size)
  }

  @Test
  fun aRegistrationThePushAppNeverAnswersTimesOut() {
    val call = RecordedInvoke()
    PushHub.await("silent.example", call.invoke)

    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(19))
    assertTrue(call.answers.isEmpty())
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
    assertEquals(PushErrors.TIMEOUT, rejection(call))

    // A late answer finds no call to resolve.
    PushHub.endpoint("silent.example", endpoint(PublicKeySet("p", "a")))
    idle()
    assertEquals(1, call.answers.size)
  }

  // Only what the connector decrypted with this registration's keys is shown.
  @Test
  fun aPushThatWasNotDecryptedShowsNothing() {
    assertTrue(PushStore.save(context, "closed.example", "OwnCord", "New messages"))
    val service = Robolectric.buildService(OwnCordPushService::class.java).get()
    val activityPush = "{\"t\":\"activity\"}".toByteArray()

    service.onMessage(PushMessage(activityPush, false), "closed.example")
    assertTrue(shadowOf(notifications).allNotifications.isEmpty())

    service.onMessage(PushMessage(activityPush, true), "closed.example")
    assertEquals(1, shadowOf(notifications).allNotifications.size)
    PushAlerts.clear(context, "closed.example")
    PushStore.forget(context, "closed.example")
  }

  // Channel ids are per server: the end of a ring on server B does not take
  // down server A's ring for a DM that happens to share its id.
  @Test
  fun aPushRingEndsOnlyWithItsOwnServersEnd() {
    PushStore.saveRing(context, "a.example", ringWords())
    PushStore.saveRing(context, "b.example", ringWords())

    PushAlerts.onMessage(context, "a.example", ring("ring"))
    assertTrue(CallRing.isUp(context))
    assertEquals("a.example", CallRingState.pushOwner)

    PushAlerts.onMessage(context, "b.example", ring("ring_end"))
    assertTrue(CallRing.isUp(context))
    assertTrue(CallRingState.buttons.isUp(RING_CHANNEL))

    PushAlerts.onMessage(context, "a.example", ring("ring_end"))
    assertFalse(CallRing.isUp(context))
    assertFalse(CallRingState.buttons.isUp(RING_CHANNEL))

    PushStore.forget(context, "a.example")
    PushStore.forget(context, "b.example")
  }

  private fun ring(kind: String): String = JSONObject().put("t", kind).put("c", RING_CHANNEL).toString()

  private fun ringWords() = ShowRingArgs().apply {
    title = "Ada"
    text = "Incoming call"
    acceptLabel = "Accept"
    declineLabel = "Decline"
    channelName = "Calls"
    channelDescription = "Incoming calls"
    quiet = true
  }

  private companion object {
    const val RING_CHANNEL = 4242L
  }
}
