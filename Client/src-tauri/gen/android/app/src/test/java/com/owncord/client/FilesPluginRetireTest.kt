package com.owncord.client

import android.os.Build
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.After
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// Android destroys the activity (rotation, dark mode) while a save waits behind
// a slow copy: the waiting save must get an answer, never run, and the next
// activity's plugin must take work again.
@RunWith(RobolectricTestRunner::class)
class FilesPluginRetireTest {
  private val activity = Robolectric.buildActivity(AppCompatActivity::class.java).get()

  private fun saveArgs(): String {
    val outgoing = File(activity.cacheDir, "outgoing").apply { mkdirs() }
    val file = File(outgoing, "clip.bin").apply { writeBytes(ByteArray(16)) }
    return JSONObject()
      .put("path", file.absolutePath)
      .put("name", "clip.bin")
      .put("mime", "application/octet-stream")
      .put("folder", "downloads")
      .toString()
  }

  @After
  fun forgetTheScreen() {
    HostScreen.forgetShown()
  }

  private fun closedAnswer(answer: Pair<Boolean, JSONObject>): Boolean =
    !answer.first && answer.second.optString("message").contains("screen was closed")

  // Android 10 on: on Android 9 a save opens the share sheet at once and never
  // waits for the worker (FilesPlugin.saveFile's SDK_INT < Q branch; see
  // FilesPluginTest.onAndroid9ASaveOpensTheShareSheet).
  @Test
  @Config(minSdk = Build.VERSION_CODES.Q)
  fun destroyCancelsASaveWaitingBehindASlowCopy() {
    val executor = Executors.newSingleThreadExecutor()
    val worker = RetirableWorker(executor)
    val plugin = FilesPlugin(activity, worker)

    val copying = CountDownLatch(1)
    val release = CountDownLatch(1)
    worker.execute {
      copying.countDown()
      try {
        release.await(5, TimeUnit.SECONDS)
      } catch (e: InterruptedException) {
        Thread.currentThread().interrupt()
      }
    }
    assertTrue(copying.await(5, TimeUnit.SECONDS))

    val waiting = RecordedInvoke(saveArgs())
    plugin.saveFile(waiting.invoke)
    assertTrue(waiting.answers.isEmpty())

    plugin.onDestroy(activity)

    assertTrue(worker.isRetired)
    assertTrue(closedAnswer(waiting.awaitAnswer()))
    release.countDown()
    assertTrue(executor.awaitTermination(5, TimeUnit.SECONDS))
    assertEquals(1, waiting.answers.size)

    val late = RecordedInvoke(saveArgs())
    plugin.saveFile(late.invoke)
    assertTrue(closedAnswer(late.awaitAnswer()))
  }

  @Test
  fun theNextActivitysPluginTakesWorkAgain() {
    val old = FilesPlugin(activity, RetirableWorker())
    old.onDestroy(activity)

    val fresh = FilesPlugin(activity)
    val save = RecordedInvoke(saveArgs())
    fresh.saveFile(save.invoke)
    assertFalse(closedAnswer(save.awaitAnswer()))
    fresh.onDestroy(activity)
  }

  @Test
  fun aConfigurationChangeLeavesWorkRunning() {
    val worker = RetirableWorker()
    val plugin = FilesPlugin(activity, worker)
    plugin.onDestroy(Robolectric.buildActivity(ChangingActivity::class.java).get())

    assertFalse(worker.isRetired)
    val save = RecordedInvoke(saveArgs())
    plugin.saveFile(save.invoke)
    assertFalse(closedAnswer(save.awaitAnswer()))
    plugin.onDestroy(activity)
  }

  // Android can build the next activity before the last one's onDestroy: by
  // then the plugin works for the new one, and the late end leaves it be.
  @Test
  fun anOldActivitysLateEndLeavesTheNewOnesWork() {
    val worker = RetirableWorker()
    val plugin = FilesPlugin(activity, worker)
    val next = Robolectric.buildActivity(AppCompatActivity::class.java).get()
    HostScreen.shown(next, WebView(next))
    plugin.onDestroy(activity)

    assertFalse(worker.isRetired)
    val save = RecordedInvoke(saveArgs())
    plugin.saveFile(save.invoke)
    assertFalse(closedAnswer(save.awaitAnswer()))
    plugin.onDestroy(next)
    assertTrue(worker.isRetired)
  }

  // Tauri keeps the plugin when Android builds a new activity in the same
  // process: the new one must find it working.
  @Test
  fun theSamePluginTakesWorkAgainOnTheNextActivity() {
    val plugin = FilesPlugin(activity, RetirableWorker())
    plugin.onDestroy(activity)
    val refused = RecordedInvoke(saveArgs())
    plugin.saveFile(refused.invoke)
    assertTrue(closedAnswer(refused.awaitAnswer()))

    plugin.onShown(Robolectric.buildActivity(AppCompatActivity::class.java).get())
    val save = RecordedInvoke(saveArgs())
    plugin.saveFile(save.invoke)
    assertFalse(closedAnswer(save.awaitAnswer()))
    plugin.onDestroy(activity)
  }
}
