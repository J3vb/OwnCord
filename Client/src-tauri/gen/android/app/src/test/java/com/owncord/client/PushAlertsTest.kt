package com.owncord.client

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import app.tauri.plugin.JSObject
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

@RunWith(RobolectricTestRunner::class)
class PushAlertsTest {
  private lateinit var activity: AppCompatActivity
  private lateinit var context: Context
  private lateinit var manager: NotificationManager

  private fun buildAttachedActivity(): AppCompatActivity {
    val activity = Robolectric.buildActivity(AppCompatActivity::class.java).get()
    if (activity.baseContext == null) {
      val attach = android.content.ContextWrapper::class.java.getDeclaredMethod(
        "attachBaseContext",
        Context::class.java,
      ).apply { isAccessible = true }
      attach.invoke(activity, org.robolectric.RuntimeEnvironment.getApplication())
    }
    return activity
  }

  @Before
  fun setUp() {
    activity = buildAttachedActivity()
    context = activity.applicationContext
    manager = context.getSystemService(NotificationManager::class.java)
    context.getSharedPreferences("owncord_push", Context.MODE_PRIVATE).edit().clear().commit()
    manager.cancelAll()
  }

  @Test
  fun attentionIgnoresUnregisteredInstances() {
    PushAttention.onMessage(context, "unknown.example#1")
    assertTrue(manager.activeNotifications.isEmpty())
  }

  @Test
  fun attentionShowsForRegisteredInstanceAndClearsPerInstance() {
    assertTrue(PushStore.save(context, "a.example#1", "Server A", "New messages"))
    assertTrue(PushStore.save(context, "b.example#2", "Server B", "New messages"))

    PushAttention.onMessage(context, "a.example#1")
    PushAttention.onMessage(context, "b.example#2")
    assertEquals(2, manager.activeNotifications.size)

    PushAlerts.clear(context, "a.example#1")
    val remaining = manager.activeNotifications
    assertEquals(1, remaining.size)
    assertEquals("b.example#2", remaining.single().tag)
    assertEquals(4300, remaining.single().id)
  }

  @Test
  fun instancesForHostMatchesExactHostPrefixOnly() {
    assertTrue(PushStore.save(context, "chat.example#1", "Chat", "Body"))
    assertTrue(PushStore.save(context, "chat.example#2", "Chat", "Body"))
    assertTrue(PushStore.save(context, "chat.example.other#1", "Other", "Body"))
    assertTrue(PushStore.save(context, "sub.chat.example#1", "Sub", "Body"))
    PushStore.saveRing(
      context,
      "chat.example#3",
      ShowRingArgs().apply {
        title = "Call"
        text = "Voice"
      },
    )

    val found = PushStore.instancesForHost(context, "chat.example").toSet()
    assertEquals(setOf("chat.example#1", "chat.example#2", "chat.example#3"), found)
    assertTrue(PushStore.instancesForHost(context, "").isEmpty())
  }

  @Test
  fun onResumeDoesNotClearOtherServersNotificationsWhileClearInstanceDoes() {
    assertTrue(PushStore.save(context, "a.example#1", "A", "Body"))
    assertTrue(PushStore.save(context, "b.example#2", "B", "Body"))
    val idA = PushStore.id(context, "a.example#1")!!
    val idB = PushStore.id(context, "b.example#2")!!
    PushAttention.onMessage(context, "a.example#1")
    PushAttention.onMessage(context, "b.example#2")

    // Simulate message alerts posted for both servers.
    val plugin = PushPlugin(activity)
    plugin.onResume()
    assertEquals(2, manager.activeNotifications.size)

    val clearA = RecordedInvoke(JSONObject().put("instance", "a.example#1").toString())
    plugin.clearInstance(clearA.invoke)
    assertTrue(clearA.awaitAnswer().first)
    val afterClear = manager.activeNotifications
    assertEquals(1, afterClear.size)
    assertEquals("b.example#2", afterClear.single().tag)
    assertNotEquals(idA, idB)
  }

  @Test
  fun unregisterHostClearsAndForgetsOnlyMatchingHostInstances() {
    assertTrue(PushStore.save(context, "gone.example#1", "Gone", "Body"))
    assertTrue(PushStore.save(context, "gone.example.other#1", "Keep", "Body"))
    PushAttention.onMessage(context, "gone.example#1")
    PushAttention.onMessage(context, "gone.example.other#1")

    val plugin = PushPlugin(activity)
    val inv = RecordedInvoke(JSONObject().put("host", "gone.example").toString())
    plugin.unregisterHost(inv.invoke)
    assertTrue(inv.awaitAnswer().first)

    assertTrue(PushStore.instancesForHost(context, "gone.example").isEmpty())
    assertEquals(listOf("gone.example.other#1"), PushStore.instancesForHost(context, "gone.example.other"))
    val remaining = manager.activeNotifications
    assertEquals(1, remaining.size)
    assertEquals("gone.example.other#1", remaining.single().tag)
  }

  @Test
  fun actionOpenEmitsPushEventFromLaunchIntentNewIntentAndRecreatedResume() {
    val emitted = mutableListOf<JSObject>()
    var listening = false
    val launchIntent = Intent(PushAlerts.ACTION_OPEN)
      .putExtra(PushAlerts.EXTRA_INSTANCE, "b.example#2")
    activity.intent = launchIntent

    val plugin = object : PushPlugin(activity) {
      override fun hasPushListener(): Boolean = listening
      override fun emitPushEvent(data: JSObject) {
        emitted.add(data)
      }
    }
    plugin.load(WebView(activity))
    assertEquals(Intent.ACTION_MAIN, activity.intent.action)
    assertTrue(emitted.isEmpty())

    // Before the "push" listener is registered, flushPendingOpen keeps the event queued.
    plugin.flushPendingOpen()
    assertTrue(emitted.isEmpty())

    listening = true
    plugin.flushPendingOpen()
    assertEquals(1, emitted.size)
    assertEquals("open", emitted[0].getString("kind"))
    assertEquals("b.example#2", emitted[0].getString("instance"))

    // Flushed once; a second flush must not replay it.
    plugin.flushPendingOpen()
    assertEquals(1, emitted.size)

    plugin.onNewIntent(
      Intent(PushAlerts.ACTION_OPEN).putExtra(PushAlerts.EXTRA_INSTANCE, "c.example#9"),
    )
    assertEquals(2, emitted.size)
    assertEquals("open", emitted[1].getString("kind"))
    assertEquals("c.example#9", emitted[1].getString("instance"))

    val recreated = buildAttachedActivity()
    recreated.intent = Intent(PushAlerts.ACTION_OPEN)
      .putExtra(PushAlerts.EXTRA_INSTANCE, "d.example#4")
    plugin.onResume(recreated)
    assertEquals(Intent.ACTION_MAIN, recreated.intent.action)
    assertEquals(3, emitted.size)
    assertEquals("d.example#4", emitted[2].getString("instance"))
  }

  @Test
  fun actionOpenFromHistoryIsIgnored() {
    val emitted = mutableListOf<JSObject>()
    activity.intent = Intent(PushAlerts.ACTION_OPEN)
      .addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)
      .putExtra(PushAlerts.EXTRA_INSTANCE, "b.example#2")

    val plugin = object : PushPlugin(activity) {
      override fun hasPushListener(): Boolean = true
      override fun emitPushEvent(data: JSObject) {
        emitted.add(data)
      }
    }
    plugin.load(WebView(activity))
    plugin.flushPendingOpen()
    assertTrue(emitted.isEmpty())
  }
}
