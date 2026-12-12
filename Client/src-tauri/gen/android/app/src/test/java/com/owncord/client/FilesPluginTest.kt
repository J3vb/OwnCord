package com.owncord.client

import android.content.ContentProvider
import android.content.ContentResolver
import android.content.ContentValues
import android.content.Intent
import android.database.Cursor
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.OutputStream
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

// Saving and sharing take only the files the Rust side staged in the cache
// `outgoing/` folder, and a save into shared storage leaves no broken entry.
@RunWith(RobolectricTestRunner::class)
class FilesPluginTest {
  private val activity = Robolectric.buildActivity(AppCompatActivity::class.java).get()
  private val plugin = FilesPlugin(activity, RetirableWorker())
  private val resolver: ContentResolver = activity.applicationContext.contentResolver
  // Lazy: MediaStore.Downloads is Android 10+, and the tests that run on
  // Android 9 must not touch it.
  private val downloads: Uri by lazy { MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) }
  private val row by lazy { Uri.withAppendedPath(downloads, "7") }

  // Shared storage: every new entry gets row 7; what was written to it,
  // marked and removed is recorded.
  class FakeMediaStore : ContentProvider() {
    val inserted = mutableListOf<ContentValues>()
    val updated = mutableListOf<Pair<Uri, ContentValues>>()
    val deleted = mutableListOf<Uri>()

    override fun onCreate(): Boolean = true

    override fun insert(uri: Uri, values: ContentValues?): Uri {
      inserted.add(ContentValues(values))
      return Uri.withAppendedPath(uri, "7")
    }

    override fun update(uri: Uri, values: ContentValues?, selection: String?, args: Array<out String>?): Int {
      updated.add(uri to ContentValues(values))
      return 1
    }

    override fun delete(uri: Uri, selection: String?, args: Array<out String>?): Int {
      deleted.add(uri)
      return 1
    }

    override fun query(
      uri: Uri,
      projection: Array<out String>?,
      selection: String?,
      args: Array<out String>?,
      sort: String?,
    ): Cursor? = null

    override fun getType(uri: Uri): String? = null
  }

  private val media: FakeMediaStore = Robolectric.setupContentProvider(FakeMediaStore::class.java, MediaStore.AUTHORITY)

  @After
  fun stop() {
    plugin.onDestroy(activity)
    HostScreen.forgetShown()
  }

  private fun fileArgs(file: File): String =
    JSONObject()
      .put("path", file.path)
      .put("name", "clip.bin")
      .put("mime", "application/octet-stream")
      .put("folder", "downloads")
      .toString()

  private fun write(file: File, bytes: ByteArray): File {
    file.parentFile!!.mkdirs()
    file.writeBytes(bytes)
    return file
  }

  private fun save(file: File): Pair<Boolean, JSONObject> {
    val call = RecordedInvoke(fileArgs(file))
    plugin.saveFile(call.invoke)
    return call.awaitAnswer()
  }

  private fun share(file: File): Pair<Boolean, JSONObject> {
    val call = RecordedInvoke(fileArgs(file))
    plugin.shareFile(call.invoke)
    return call.awaitAnswer()
  }

  // Outside the staging folder: a sibling whose name only starts the same,
  // and a path that climbs out of it.
  private fun outsideFiles(): List<File> {
    val cache = activity.cacheDir
    write(File(cache, "outgoing/inside.bin"), ByteArray(4))
    return listOf(
      write(File(cache, "outgoing-other/a.bin"), ByteArray(4)),
      File(File(cache, "outgoing"), "../secret.txt").also { write(File(cache, "secret.txt"), ByteArray(4)) },
    )
  }

  @Test
  fun aSaveTakesOnlyAStagedFile() {
    for (file in outsideFiles()) {
      val (resolved, payload) = save(file)
      assertFalse(file.path, resolved)
      assertEquals("file to save is missing", payload.getString("message"))
    }
    assertTrue(media.inserted.isEmpty())
  }

  @Test
  fun aShareTakesOnlyAStagedFile() {
    for (file in outsideFiles()) {
      val (resolved, payload) = share(file)
      assertFalse(file.path, resolved)
      assertEquals("file to share is missing", payload.getString("message"))
    }
    assertEquals(null, shadowOf(activity).nextStartedActivity)
  }

  // Android 10 on, where a save goes through MediaStore (FilesPlugin.saveFile).
  @Test
  @Config(minSdk = Build.VERSION_CODES.Q)
  fun aSaveCopiesTheFileAndMarksItDone() {
    val bytes = ByteArray(300) { it.toByte() }
    val file = write(File(activity.cacheDir, "outgoing/clip.bin"), bytes)
    val sink = ByteArrayOutputStream()
    shadowOf(resolver).registerOutputStream(row, sink)

    val (resolved, payload) = save(file)

    assertTrue(payload.toString(), resolved)
    assertEquals("saved", payload.getString("status"))
    assertArrayEquals(bytes, sink.toByteArray())
    val inserted = media.inserted.single()
    assertEquals(1, inserted.getAsInteger(MediaStore.MediaColumns.IS_PENDING))
    assertEquals("Download", inserted.getAsString(MediaStore.MediaColumns.RELATIVE_PATH))
    assertEquals("clip.bin", inserted.getAsString(MediaStore.MediaColumns.DISPLAY_NAME))
    val (marked, done) = media.updated.single()
    assertEquals(row, marked)
    assertEquals(0, done.getAsInteger(MediaStore.MediaColumns.IS_PENDING))
    assertTrue(media.deleted.isEmpty())
  }

  // A copy that fails half way would show as a broken file in the gallery.
  @Test
  @Config(minSdk = Build.VERSION_CODES.Q)
  fun aFailedCopyRemovesTheHalfWrittenEntry() {
    val file = write(File(activity.cacheDir, "outgoing/clip.bin"), ByteArray(300))
    shadowOf(resolver).registerOutputStream(row, object : OutputStream() {
      override fun write(b: Int) = throw IOException("disk full")

      override fun write(b: ByteArray, off: Int, len: Int) = throw IOException("disk full")
    })

    val (resolved, payload) = save(file)

    assertFalse(resolved)
    assertTrue(payload.getString("message"), payload.getString("message").startsWith("could not save the file"))
    assertEquals(listOf(row), media.deleted)
    assertTrue(media.updated.isEmpty())
  }

  // Android 9 has no MediaStore door without a storage permission: a save
  // hands the staged file to the share sheet instead, through the app's
  // FileProvider, and writes nothing to shared storage.
  @Test
  @Config(maxSdk = Build.VERSION_CODES.P)
  fun onAndroid9ASaveOpensTheShareSheet() {
    // FileProvider caches each authority's folders, and every test gets
    // fresh ones (FileProviderPathsTest does the same).
    val cache = FileProvider::class.java.getDeclaredField("sCache").apply { isAccessible = true }
    (cache.get(null) as MutableMap<*, *>).clear()
    val file = write(File(activity.cacheDir, "outgoing/clip.bin"), ByteArray(300))

    val (resolved, payload) = save(file)

    assertTrue(payload.toString(), resolved)
    assertEquals("shared", payload.getString("status"))
    val chooser = shadowOf(activity).nextStartedActivity
    assertEquals(Intent.ACTION_CHOOSER, chooser.action)
    @Suppress("DEPRECATION")
    val send = chooser.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)!!
    assertEquals(Intent.ACTION_SEND, send.action)
    @Suppress("DEPRECATION")
    val stream = send.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)!!
    assertEquals("${activity.packageName}.fileprovider", stream.authority)
    assertEquals("/outgoing/clip.bin", stream.path)
    assertTrue(media.inserted.isEmpty())
  }
}
