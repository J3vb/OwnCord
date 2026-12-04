package com.owncord.client

import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import java.io.ByteArrayInputStream
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowPackageManager

@RunWith(RobolectricTestRunner::class)
class PluginActivitySwapTest {
  private fun shareOf(uri: Uri): Intent =
    Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_STREAM, uri)

  private fun saveArgs(activity: AppCompatActivity): String {
    val outgoing = File(activity.cacheDir, "outgoing").apply { mkdirs() }
    val file = File(outgoing, "clip.bin").apply { writeBytes(ByteArray(16)) }
    return """{"path":"${file.absolutePath}","name":"clip.bin","mime":"application/octet-stream","folder":"downloads"}"""
  }

  private class TestActivity(var changingConfig: Boolean = false) : AppCompatActivity() {
    val started = mutableListOf<Intent>()

    override fun startActivity(intent: Intent) {
      started.add(intent)
    }

    override fun isChangingConfigurations(): Boolean = changingConfig
  }

  private fun newActivity(): TestActivity =
    Robolectric.buildActivity(TestActivity::class.java).get()

  private fun invokeVoid(args: String, block: (app.tauri.plugin.Invoke) -> Unit): Boolean {
    val done = CountDownLatch(1)
    var resolved = false
    val invoke = app.tauri.plugin.Invoke(
      1L,
      "test",
      10L,
      20L,
      { callback, _ ->
        resolved = callback == 10L
        done.countDown()
      },
      args,
      com.fasterxml.jackson.databind.ObjectMapper(),
    )
    block(invoke)
    check(done.await(5, TimeUnit.SECONDS)) { "no answer" }
    return resolved
  }

  @Test
  fun filesPluginRevivesWorkerAndUsesNewActivityAfterSwap() {
    val first = newActivity()
    val second = newActivity()
    val firstWorker = RetirableWorker()
    val secondWorker = RetirableWorker()
    val plugin = FilesPlugin(first, firstWorker) { secondWorker }

    plugin.onDestroy(first)
    assertTrue(firstWorker.isRetired)

    val rejected = RecordedInvoke(saveArgs(first))
    plugin.saveFile(rejected.invoke)
    assertFalse(rejected.awaitAnswer().first)

    plugin.onResume(second)
    // Late destroy from the previous activity must not retire the new one.
    plugin.onDestroy(first)
    assertFalse(secondWorker.isRetired)

    assertTrue(invokeVoid("""{"text":"hello"}""") { plugin.shareText(it) })
    assertTrue(first.started.isEmpty())
    assertEquals(1, second.started.size)
    assertEquals(Intent.ACTION_CHOOSER, second.started.first().action)

    val save = RecordedInvoke(saveArgs(second))
    plugin.saveFile(save.invoke)
    val saveAnswer = save.awaitAnswer()
    assertFalse(saveAnswer.second.optString("message").contains("screen was closed"))
    plugin.onDestroy(second)
    assertTrue(secondWorker.isRetired)
  }

  @Test
  fun shareInPluginRevivesWorkerReadsNewActivityIntentAndIgnoresStaleDestroy() {
    val first = newActivity()
    val uri1 = Uri.parse("content://com.example.swap/first.txt")
    val uri2 = Uri.parse("content://com.example.swap/second.txt")
    val resolver = first.applicationContext.contentResolver
    shadowOf(resolver).registerInputStream(uri1, ByteArrayInputStream("one".toByteArray()))
    shadowOf(resolver).registerInputStream(uri2, ByteArrayInputStream("two".toByteArray()))

    val firstWorker = RetirableWorker()
    val secondWorker = RetirableWorker()
    val plugin = ShareInPlugin(first, firstWorker) { secondWorker }

    plugin.onDestroy(first)
    assertTrue(firstWorker.isRetired)

    val second = newActivity()
    second.intent = shareOf(uri2)
    plugin.onResume(second)
    assertEquals(Intent.ACTION_MAIN, second.intent.action)

    // Late destroy from first activity must not clobber second activity's worker.
    plugin.onDestroy(first)
    assertFalse(secondWorker.isRetired)

    val copied = CountDownLatch(1)
    assertTrue(secondWorker.execute { copied.countDown() })
    assertTrue(copied.await(5, TimeUnit.SECONDS))

    val taken = RecordedInvoke().also { plugin.takeShare(it.invoke) }.awaitAnswer().second
    assertEquals(1, taken.getJSONObject("share").getJSONArray("files").length())

    plugin.onNewIntent(shareOf(uri1))
    val done2 = CountDownLatch(1)
    assertTrue(secondWorker.execute { done2.countDown() })
    assertTrue(done2.await(5, TimeUnit.SECONDS))
    val taken2 = RecordedInvoke().also { plugin.takeShare(it.invoke) }.awaitAnswer().second
    assertEquals(1, taken2.getJSONObject("share").getJSONArray("files").length())

    plugin.onDestroy(second)
    assertTrue(secondWorker.isRetired)
  }

  @Test
  fun mobileAudioPluginRecoversOnResumeAndIgnoresStaleDestroy() {
    val first = newActivity()
    val second = newActivity()
    val plugin = MobileAudioPlugin(first)
    plugin.load(WebView(first))

    plugin.onDestroy(first)
    val whileDestroyed = RecordedInvoke().also { plugin.getState(it.invoke) }.awaitAnswer()
    assertFalse(whileDestroyed.first)

    plugin.onResume(second)
    plugin.onDestroy(first)
    val afterResume = RecordedInvoke().also { plugin.getState(it.invoke) }.awaitAnswer()
    assertTrue(afterResume.first)

    plugin.onDestroy(second)
  }

  @Test
  fun meteredNetworkPluginRecoversOnResumeAndIgnoresStaleDestroy() {
    val first = newActivity()
    val second = newActivity()
    val plugin = MeteredNetworkPlugin(first)
    plugin.load(WebView(first))

    plugin.onDestroy(first)
    plugin.onResume(second)
    plugin.onDestroy(first)

    val metered = RecordedInvoke().also { plugin.isMetered(it.invoke) }.awaitAnswer()
    assertTrue(metered.first)
    plugin.onDestroy(second)
  }

  @Test
  fun apkInstallerPluginPreChecksPermissionUsingCurrentActivity() {
    val first = newActivity()
    val second = newActivity()
    val plugin = ApkInstallerPlugin(first)
    plugin.onDestroy(first)
    plugin.onResume(second)

    val pm: ShadowPackageManager = shadowOf(second.packageManager)
    pm.setCanRequestPackageInstalls(false)

    val denied = RecordedInvoke().also { plugin.ensureInstallPermission(it.invoke) }.awaitAnswer()
    assertTrue(denied.first)
    assertEquals("permission_needed", denied.second.getString("status"))
    assertTrue(first.started.isEmpty())
    assertEquals(1, second.started.size)
    assertEquals(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, second.started.first().action)

    pm.setCanRequestPackageInstalls(true)
    val allowed = RecordedInvoke().also { plugin.ensureInstallPermission(it.invoke) }.awaitAnswer()
    assertTrue(allowed.first)
    assertEquals("allowed", allowed.second.getString("status"))
  }

  @Test
  fun configurationChangeDestroyDoesNotRetirePlugins() {
    val activity = newActivity().apply { changingConfig = true }
    val filesWorker = RetirableWorker()
    val files = FilesPlugin(activity, filesWorker)
    val shareWorker = RetirableWorker()
    val shareIn = ShareInPlugin(activity, shareWorker)
    val audio = MobileAudioPlugin(activity)
    audio.load(WebView(activity))
    val metered = MeteredNetworkPlugin(activity)
    metered.load(WebView(activity))

    files.onDestroy(activity)
    shareIn.onDestroy(activity)
    audio.onDestroy(activity)
    metered.onDestroy(activity)

    assertFalse(filesWorker.isRetired)
    assertFalse(shareWorker.isRetired)
    assertTrue(RecordedInvoke().also { audio.getState(it.invoke) }.awaitAnswer().first)
    assertTrue(RecordedInvoke().also { metered.isMetered(it.invoke) }.awaitAnswer().first)
  }

  @Test
  fun mainActivityCleansUpZeroByteAndOldJpegCapturesOnly() {
    val dir = kotlin.io.path.createTempDirectory("owncord-captures-").toFile()
    try {
      val now = 1_700_000_000_000L
      val empty = File(dir, "JPEG_empty.jpg").apply { writeBytes(ByteArray(0)) }
      val stale = File(dir, "JPEG_old.jpg").apply {
        writeBytes(ByteArray(12))
        setLastModified(now - 25L * 60L * 60L * 1000L)
      }
      val fresh = File(dir, "JPEG_fresh.jpg").apply {
        writeBytes(ByteArray(12))
        setLastModified(now - 60L * 60L * 1000L)
      }
      val unrelated = File(dir, "avatar.jpg").apply { writeBytes(ByteArray(0)) }

      MainActivity.cleanupStaleCaptures(dir, now)

      assertFalse(empty.exists())
      assertFalse(stale.exists())
      assertTrue(fresh.exists())
      assertTrue(unrelated.exists())
    } finally {
      dir.deleteRecursively()
    }
  }

  @Test
  fun shareInPluginSkipsCopyWhenCacheStorageHeadroomIsBelow64MiB() {
    val first = newActivity()
    val authority = "com.example.headroom"
    val uri = Uri.parse("content://$authority/big.bin")
    val provider = object : android.content.ContentProvider() {
      override fun onCreate() = true
      override fun query(
        u: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?,
      ): android.database.Cursor =
        android.database.MatrixCursor(
          arrayOf(android.provider.OpenableColumns.DISPLAY_NAME, android.provider.OpenableColumns.SIZE),
        ).apply {
          addRow(arrayOf<Any?>("big.bin", 1024L * 1024L))
        }

      override fun getType(u: Uri) = "application/octet-stream"
      override fun insert(u: Uri, values: android.content.ContentValues?) = null
      override fun delete(u: Uri, selection: String?, selectionArgs: Array<out String>?) = 0
      override fun update(
        u: Uri,
        values: android.content.ContentValues?,
        selection: String?,
        selectionArgs: Array<out String>?,
      ) = 0
    }
    org.robolectric.shadows.ShadowContentResolver.registerProviderInternal(authority, provider)
    shadowOf(first.applicationContext.contentResolver)
      .registerInputStream(uri, ByteArrayInputStream(ByteArray(1024)))
    org.robolectric.shadows.ShadowStatFs.registerStats(first.cacheDir, 1000, 100, 100)
    try {
      val worker = RetirableWorker()
      val plugin = ShareInPlugin(first, worker)
      plugin.onNewIntent(shareOf(uri))
      val copied = CountDownLatch(1)
      assertTrue(worker.execute { copied.countDown() })
      assertTrue(copied.await(5, TimeUnit.SECONDS))

      val taken = RecordedInvoke().also { plugin.takeShare(it.invoke) }.awaitAnswer().second
      assertEquals(0, taken.getJSONObject("share").getJSONArray("files").length())
    } finally {
      org.robolectric.shadows.ShadowStatFs.reset()
    }
  }
}
