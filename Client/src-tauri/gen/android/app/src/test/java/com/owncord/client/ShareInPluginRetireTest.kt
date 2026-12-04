package com.owncord.client

import android.content.Intent
import android.net.Uri
import androidx.appcompat.app.AppCompatActivity
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowStatFs

// A share from another app is still copying when Android destroys the
// activity: the copy's late result must not reach the old plugin, and the next
// activity's plugin must take a new share.
@RunWith(RobolectricTestRunner::class)
class ShareInPluginRetireTest {
  private val activity = Robolectric.buildActivity(AppCompatActivity::class.java).get()

  // Robolectric's StatFs reports no free space for a path nobody registered,
  // and a share copy keeps ShareInPlugin.MIN_FREE_BYTES free: give the cache
  // 4 GiB (4 KiB blocks).
  @Before
  fun plentyOfCacheSpace() {
    cacheSpace(availableBlocks = 1 shl 20)
  }

  private fun cacheSpace(availableBlocks: Int) {
    ShadowStatFs.registerStats(activity.applicationContext.cacheDir, 1 shl 21, availableBlocks, availableBlocks)
  }

  // Blocks on the first read until released, like a slow cloud provider.
  private class SlowStream(val reading: CountDownLatch, val release: CountDownLatch) : InputStream() {
    private var sent = false

    override fun read(): Int {
      reading.countDown()
      release.await(5, TimeUnit.SECONDS)
      if (sent) return -1
      sent = true
      return 'x'.code
    }
  }

  private fun shareOf(uri: Uri): Intent =
    Intent(Intent.ACTION_SEND).setType("image/jpeg").putExtra(Intent.EXTRA_STREAM, uri)

  private fun take(plugin: ShareInPlugin) = RecordedInvoke().also { plugin.takeShare(it.invoke) }.awaitAnswer().second

  @Test
  fun destroyDropsTheResultOfACopyStillRunning() {
    val uri = Uri.parse("content://com.example.slow/photo.jpg")
    val reading = CountDownLatch(1)
    val release = CountDownLatch(1)
    shadowOf(activity.applicationContext.contentResolver).registerInputStream(uri, SlowStream(reading, release))

    val executor = Executors.newSingleThreadExecutor()
    val worker = RetirableWorker(executor)
    val plugin = ShareInPlugin(activity, worker)
    plugin.onNewIntent(shareOf(uri))
    assertTrue(reading.await(5, TimeUnit.SECONDS))
    assertTrue(take(plugin).getBoolean("copying"))

    plugin.onDestroy(activity)

    assertTrue(worker.isRetired)
    release.countDown()
    assertTrue(executor.awaitTermination(5, TimeUnit.SECONDS))
    val after = take(plugin)
    assertFalse(after.has("share"))
    assertFalse(after.getBoolean("copying"))

    plugin.onNewIntent(shareOf(uri))
    assertFalse(take(plugin).getBoolean("copying"))
  }

  @Test
  fun theNextActivitysPluginTakesANewShare() {
    val uri = Uri.parse("content://com.example.fast/note.txt")
    shadowOf(activity.applicationContext.contentResolver)
      .registerInputStream(uri, ByteArrayInputStream("hello".toByteArray()))
    ShareInPlugin(activity, RetirableWorker()).onDestroy(activity)

    val worker = RetirableWorker()
    val fresh = ShareInPlugin(activity, worker)
    fresh.onNewIntent(shareOf(uri))
    val copied = CountDownLatch(1)
    worker.execute { copied.countDown() }
    assertTrue(copied.await(5, TimeUnit.SECONDS))

    val share = take(fresh).getJSONObject("share")
    assertEquals(1, share.getJSONArray("files").length())
    fresh.onDestroy(activity)
  }

  private fun waitForShare(plugin: ShareInPlugin): org.json.JSONObject {
    val deadline = System.currentTimeMillis() + 5_000
    while (System.currentTimeMillis() < deadline) {
      val answer = take(plugin)
      if (answer.has("share")) return answer.getJSONObject("share")
      Thread.sleep(10)
    }
    throw AssertionError("no share")
  }

  @Test
  fun aConfigurationChangeKeepsTheShareForTheReloadedPage() {
    val uri = Uri.parse("content://com.example.fast/kept.txt")
    shadowOf(activity.applicationContext.contentResolver)
      .registerInputStream(uri, ByteArrayInputStream("kept".toByteArray()))
    val worker = RetirableWorker()
    val plugin = ShareInPlugin(activity, worker)
    plugin.onNewIntent(shareOf(uri))
    val copied = CountDownLatch(1)
    worker.execute { copied.countDown() }
    assertTrue(copied.await(5, TimeUnit.SECONDS))

    plugin.onDestroy(Robolectric.buildActivity(ChangingActivity::class.java).get())

    assertFalse(worker.isRetired)
    assertEquals(1, take(plugin).getJSONObject("share").getJSONArray("files").length())
    plugin.onDestroy(activity)
  }

  @Test
  fun theSamePluginTakesSharesAgainOnTheNextActivity() {
    val uri = Uri.parse("content://com.example.fast/again.txt")
    shadowOf(activity.applicationContext.contentResolver)
      .registerInputStream(uri, ByteArrayInputStream("again".toByteArray()))
    val plugin = ShareInPlugin(activity, RetirableWorker())
    plugin.onDestroy(activity)
    plugin.onNewIntent(shareOf(uri))
    assertFalse(take(plugin).getBoolean("copying"))

    plugin.onShown(Robolectric.buildActivity(AppCompatActivity::class.java).get())
    plugin.onNewIntent(shareOf(uri))
    assertEquals(1, waitForShare(plugin).getJSONArray("files").length())
    plugin.onDestroy(activity)
  }

  @Test
  fun aSharePastTheLimitSaysHowManyFilesWereLeftOut() {
    val resolver = shadowOf(activity.applicationContext.contentResolver)
    val uris = ArrayList<Uri>()
    for (i in 0 until ShareInPlugin.MAX_FILES + 3) {
      val uri = Uri.parse("content://com.example.fast/photo$i.jpg")
      resolver.registerInputStream(uri, ByteArrayInputStream("p".toByteArray()))
      uris.add(uri)
    }
    val worker = RetirableWorker()
    val plugin = ShareInPlugin(activity, worker)
    plugin.onNewIntent(
      Intent(Intent.ACTION_SEND_MULTIPLE).setType("image/jpeg").putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris),
    )
    val copied = CountDownLatch(1)
    worker.execute { copied.countDown() }
    assertTrue(copied.await(5, TimeUnit.SECONDS))

    val share = take(plugin).getJSONObject("share")
    assertEquals(ShareInPlugin.MAX_FILES, share.getJSONArray("files").length())
    assertEquals(3, share.getInt("dropped"))
    plugin.onDestroy(activity)
  }

  @Test
  fun aShareThatWouldLeaveTheCacheLowSaysTheFileWasLeftOut() {
    // 32 MiB free: below the space a share always leaves.
    cacheSpace(availableBlocks = 8 * 1024)
    val uri = Uri.parse("content://com.example.fast/big.jpg")
    shadowOf(activity.applicationContext.contentResolver)
      .registerInputStream(uri, ByteArrayInputStream("p".toByteArray()))
    val worker = RetirableWorker()
    val plugin = ShareInPlugin(activity, worker)
    plugin.onNewIntent(shareOf(uri))
    val copied = CountDownLatch(1)
    worker.execute { copied.countDown() }
    assertTrue(copied.await(5, TimeUnit.SECONDS))

    val share = take(plugin).getJSONObject("share")
    assertEquals(0, share.getJSONArray("files").length())
    assertEquals(1, share.getInt("noSpace"))
    plugin.onDestroy(activity)
  }
}
