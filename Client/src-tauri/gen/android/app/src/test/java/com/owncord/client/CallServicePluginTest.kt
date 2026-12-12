package com.owncord.client

import android.Manifest
import android.app.Application
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Looper
import android.os.PowerManager
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import org.json.JSONObject
import org.junit.After
import org.junit.Before
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowKeyguardManager

// The call service plugin between the call notifications and the page: which
// presses reach the page, which take the ring down at once, and when the
// keep-alive service may start.
@RunWith(RobolectricTestRunner::class)
class CallServicePluginTest {
  private val app: Application = Robolectric.buildActivity(AppCompatActivity::class.java).get().application
  private val context: Context = app

  // The over-the-lock-screen state is process-wide: a ring or answer left
  // by an earlier test must not show in this one's lock reports.
  @Before
  fun startWithNoCallState() {
    // Before Android 13, AndroidX guards the app's not-exported receivers
    // (DeviceLock.watch) with a signature permission its manifest declares,
    // which an installed app holds; Robolectric grants nothing on its own.
    shadowOf(app).grantPermissions("${app.packageName}.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION")
    RingOverLock.callEnded()
    shadowOf(Looper.getMainLooper()).idle()
  }

  @After
  fun leaveNoCallState() {
    RingOverLock.callEnded()
    CallService.resetForTest()
    CallActionReceiver.sink = null
    CallRingState.buttons.ringDown(CHANNEL)
    CallRing.cancel(context)
    HostScreen.forgetShown()
    RingOverLock.onChange = null
    DeviceLock.recheck = null
  }

  // The ring the page put up, as the notification shows it: its token rides
  // on Accept and on a tap.
  private fun ringUp(): String {
    val args = ShowRingArgs().apply {
      channelId = CHANNEL
      title = "Ada"
      channelName = "Calls"
      quiet = true
    }
    val token = CallRingState.buttons.ringUp(CHANNEL)
    CallRing.post(context, args, CallRing.channel(context, args), token)
    assertTrue(CallRing.isUp(context))
    return token
  }

  private fun press(action: String, token: String? = null, instance: String? = null): Intent {
    val intent = Intent(action).putExtra(CallActions.EXTRA_CHANNEL, CHANNEL)
    if (token != null) intent.putExtra(CallActions.EXTRA_TOKEN, token)
    if (instance != null) intent.putExtra(CallActions.EXTRA_INSTANCE, instance)
    return intent
  }

  private fun loaded(launch: Intent? = null): Pair<CallServicePlugin, AppCompatActivity> {
    val controller =
      if (launch == null) Robolectric.buildActivity(AppCompatActivity::class.java)
      else Robolectric.buildActivity(AppCompatActivity::class.java, launch)
    val activity = controller.get()
    val plugin = CallServicePlugin(activity)
    plugin.load(WebView(activity))
    return plugin to activity
  }

  @Test
  fun anAcceptThatStartedTheAppWaitsForThePageAndGoesOnce() {
    val token = ringUp()
    val (plugin, _) = loaded(press(CallActions.ACCEPT, token))

    val page = RecordedListener(plugin, "action")
    assertEquals(1, page.events.size)
    val heard = page.events.single()
    assertEquals("accept", heard.getString("kind"))
    assertEquals(CHANNEL, heard.getLong("channelId"))

    // A page that listens again (it reloaded) does not hear it twice.
    val reloaded = RecordedListener(plugin, "action")
    assertTrue(reloaded.events.isEmpty())
    assertEquals(1, page.events.size)
  }

  // Reopened from Recents, the activity gets the intent that first started
  // it again: that Accept was acted on then.
  @Test
  fun anAcceptReopenedFromRecentsIsIgnored() {
    val token = ringUp()
    val again = press(CallActions.ACCEPT, token).addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)
    val (plugin, _) = loaded(again)

    val page = RecordedListener(plugin, "action")
    assertTrue(page.events.isEmpty())
  }

  @Test
  fun aDeclineTakesTheRingDownAtOnce() {
    ringUp()
    val (plugin, _) = loaded()
    val page = RecordedListener(plugin, "action")

    CallActionReceiver().onReceive(context, press(CallActions.DECLINE))

    assertFalse(CallRing.isUp(context))
    assertEquals("decline", page.events.single().getString("kind"))
  }

  // Accepted from a push the page never heard: the page joins only once it
  // is signed in, so the ringtone must stop now.
  @Test
  fun anAcceptFromAPushTakesTheRingDownAtOnce() {
    val token = ringUp()
    val (plugin, _) = loaded()
    val page = RecordedListener(plugin, "action")

    plugin.onNewIntent(press(CallActions.ACCEPT, token, instance = "chat.example"))

    assertFalse(CallRing.isUp(context))
    val heard = page.events.single()
    assertEquals("accept", heard.getString("kind"))
    assertEquals("chat.example", heard.getString("instance"))
  }

  // The page's own ring stays up until the page has joined or said why not.
  @Test
  fun anAcceptOnThePagesRingLeavesItToThePage() {
    val token = ringUp()
    val (plugin, _) = loaded()
    val page = RecordedListener(plugin, "action")

    plugin.onNewIntent(press(CallActions.ACCEPT, token))

    assertTrue(CallRing.isUp(context))
    assertEquals("accept", page.events.single().getString("kind"))
  }

  // Android refuses a microphone service before the mic is granted: the call
  // waits, and the service starts when the app comes back from the prompt.
  // Android 10 on: foreground-service types exist from there (the plugin's
  // SDK_INT >= Q wait in startIfAllowed).
  @Test
  @Config(minSdk = Build.VERSION_CODES.Q)
  fun theServiceWaitsForPermissionAndStartsWithTheCameraOnResume() {
    val (plugin, activity) = loaded()
    val call = RecordedInvoke(JSONObject().put("active", true).put("camera", true).toString())
    plugin.setCall(call.invoke)

    assertTrue(call.awaitAnswer().first)
    assertNull(shadowOf(app).nextStartedService)

    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA)
    plugin.onResume(activity)
    plugin.onResume()

    val started = shadowOf(app).nextStartedService
    assertEquals(CallService::class.java.name, started.component!!.className)
    assertTrue(started.getBooleanExtra(CallService.EXTRA_CAMERA, false))
    assertNull(shadowOf(app).nextStartedService)
  }

  // Android 9 has no foreground-service types to refuse, so the service
  // starts at once, before any permission.
  @Test
  @Config(maxSdk = Build.VERSION_CODES.P)
  fun onAndroid9TheServiceStartsWithoutWaitingForPermission() {
    val (plugin, _) = loaded()
    val call = RecordedInvoke(JSONObject().put("active", true).put("camera", true).toString())
    plugin.setCall(call.invoke)

    assertTrue(call.awaitAnswer().first)
    val started = shadowOf(app).nextStartedService
    assertEquals(CallService::class.java.name, started.component!!.className)
    assertTrue(started.getBooleanExtra(CallService.EXTRA_CAMERA, false))
  }

  // Started for the camera alone, the service takes the mic on as well once
  // it is granted, and only once.
  @Test
  fun aServiceStartedWithoutTheMicTakesItOnOnResume() {
    shadowOf(app).grantPermissions(Manifest.permission.CAMERA)
    val (plugin, activity) = loaded()
    plugin.onResume(activity)
    val call = RecordedInvoke(JSONObject().put("active", true).put("camera", true).toString())
    plugin.setCall(call.invoke)
    assertTrue(call.awaitAnswer().first)
    plugin.onResume()
    assertEquals(CallService::class.java.name, shadowOf(app).nextStartedService.component!!.className)
    plugin.onResume()
    assertNull(shadowOf(app).nextStartedService)

    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    plugin.onResume()
    assertEquals(CallService::class.java.name, shadowOf(app).nextStartedService.component!!.className)
    plugin.onResume()
    assertNull(shadowOf(app).nextStartedService)
  }

  // Joined while the app was out of sight (Accept on a push ring, screen off
  // before sign-in finished): Android may have refused the service inside or
  // let it run without the mic, so it starts again once the app is in front.
  @Test
  fun aServiceStartedFromTheBackgroundStartsAgainInFront() {
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    val controller = Robolectric.buildActivity(AppCompatActivity::class.java).create().start().resume()
    val activity = controller.get()
    val plugin = CallServicePlugin(activity)
    plugin.load(WebView(activity))
    controller.pause().stop()

    val call = RecordedInvoke(JSONObject().put("active", true).toString())
    plugin.setCall(call.invoke)
    assertTrue(call.awaitAnswer().first)
    assertEquals(CallService::class.java.name, shadowOf(app).nextStartedService.component!!.className)
    deliverService()

    controller.start().resume()
    plugin.onResume()
    assertEquals(CallService::class.java.name, shadowOf(app).nextStartedService.component!!.className)
    deliverService()
    plugin.onResume()
    assertNull(shadowOf(app).nextStartedService)
  }

  @Test
  fun aServiceStartedInFrontIsNotStartedAgainOnResume() {
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    val controller = Robolectric.buildActivity(AppCompatActivity::class.java).create().start().resume()
    val activity = controller.get()
    val plugin = CallServicePlugin(activity)
    plugin.load(WebView(activity))

    val call = RecordedInvoke(JSONObject().put("active", true).toString())
    plugin.setCall(call.invoke)
    assertTrue(call.awaitAnswer().first)
    assertEquals(CallService::class.java.name, shadowOf(app).nextStartedService.component!!.className)
    deliverService()

    plugin.onResume()
    assertNull(shadowOf(app).nextStartedService)
  }

  private fun keyguard(): ShadowKeyguardManager =
    shadowOf(context.getSystemService(KeyguardManager::class.java))

  private fun screenOn(on: Boolean) {
    shadowOf(context.getSystemService(PowerManager::class.java)).setIsInteractive(on)
  }

  private fun broadcast(action: String) {
    context.sendBroadcast(Intent(action))
    shadowOf(Looper.getMainLooper()).idle()
  }

  // The page hears the phone's lock whenever the app comes back, as the
  // screen goes off (locked, and held while it stays off) and as the user
  // unlocks.
  @Test
  fun thePageHearsThePhonesLock() {
    val (plugin, _) = loaded()
    val page = RecordedListener(plugin, "lock")
    keyguard().setKeyguardLocked(true)

    plugin.onResume()
    screenOn(false)
    broadcast(Intent.ACTION_SCREEN_OFF)
    // The phone's lock delay: no keyguard yet, the screen still off.
    keyguard().setKeyguardLocked(false)
    plugin.onResume()
    screenOn(true)
    broadcast(Intent.ACTION_USER_PRESENT)

    assertEquals(listOf(true, true, true, false), page.events.map { it.getBoolean("locked") })
    // Over the lock screen as far as the page knows while the screen is off.
    assertEquals(listOf(false, true, true, false), page.events.map { it.getBoolean("overLock") })
    val numbers = page.events.map { it.getLong("seq") }
    assertEquals(numbers.sorted(), numbers)
    assertEquals(numbers.size, numbers.toSet().size)
  }

  // A keyguard that comes up with the screen on (the power menu's lockdown)
  // is read again as the app's window takes the focus back.
  @Test
  fun aRecheckReadsTheLockAgain() {
    val (plugin, _) = loaded()
    val page = RecordedListener(plugin, "lock")
    keyguard().setKeyguardLocked(true)

    DeviceLock.recheck?.invoke()

    assertEquals(listOf(true), page.events.map { it.getBoolean("locked") })
  }

  // Leaving the call screen of a locked phone asks Android for the unlock,
  // and the page hears "unlocked" only once the user finished it.
  @Test
  fun anUnlockOpensTheAppOnlyOnceItSucceeded() {
    val (plugin, _) = loaded()
    val page = RecordedListener(plugin, "lock")
    keyguard().setKeyguardLocked(true)

    val cancelled = RecordedInvoke()
    plugin.unlock(cancelled.invoke)
    assertTrue(page.events.isEmpty())
    keyguard().setKeyguardLocked(true)
    assertTrue(cancelled.awaitAnswer().second.getBoolean("locked"))

    val asked = RecordedInvoke()
    plugin.unlock(asked.invoke)
    keyguard().setKeyguardLocked(false)
    val answer = asked.awaitAnswer()
    assertTrue(answer.first)
    assertFalse(answer.second.getBoolean("locked"))
    assertEquals(listOf(true, false), page.events.map { it.getBoolean("locked") })
  }

  // Android hands the start to the service, which reaches the foreground.
  private fun deliverService() {
    Robolectric.buildService(CallService::class.java, Intent(context, CallService::class.java))
      .create()
      .startCommand(0, 1)
  }

  // Started without the mic or camera, the service gives up on the
  // foreground and stops; the call itself is not taken down by a crash.
  // Android 10 on (CallService.startForegroundWith's typed branch).
  @Test
  @Config(minSdk = Build.VERSION_CODES.Q)
  fun aServiceStartedWithoutPermissionStopsItself() {
    val intent = Intent(context, CallService::class.java).putExtra(CallService.EXTRA_CAMERA, true)
    val controller = Robolectric.buildService(CallService::class.java, intent).create().startCommand(0, 1)

    assertTrue(shadowOf(controller.get()).isStoppedBySelf)
    controller.destroy()
  }

  // Android 9 takes a foreground service without a type, so the same start
  // reaches the foreground and the service stays.
  @Test
  @Config(maxSdk = Build.VERSION_CODES.P)
  fun onAndroid9AServiceStartedWithoutPermissionStillReachesTheForeground() {
    val intent = Intent(context, CallService::class.java).putExtra(CallService.EXTRA_CAMERA, true)
    val controller = Robolectric.buildService(CallService::class.java, intent).create().startCommand(0, 1)

    val service = shadowOf(controller.get())
    assertEquals(CALL_NOTIFICATION, service.lastForegroundNotificationId)
    assertFalse(service.isStoppedBySelf)
    assertTrue(CallService.isLive())
    controller.destroy()
  }

  private companion object {
    const val CHANNEL = 31337L
    const val CALL_NOTIFICATION = 4101
  }
}
