package com.owncord.client

import android.app.Application
import android.os.Environment
import androidx.core.content.FileProvider
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment

// The app's FileProvider (res/xml/file_paths.xml) hands out the WebView's
// "Take photo" picture, shared copies and update APKs, and nothing else.
@RunWith(RobolectricTestRunner::class)
class FileProviderPathsTest {
  private val context: Application = RuntimeEnvironment.getApplication()
  private val authority = "${context.packageName}.fileprovider"

  // FileProvider keeps each authority's roots in a static cache, and every
  // Robolectric test gets fresh folders: start each test without it.
  @Before
  fun forgetFileProviderRoots() {
    val cache = FileProvider::class.java.getDeclaredField("sCache").apply { isAccessible = true }
    (cache.get(null) as MutableMap<*, *>).clear()
  }

  private fun written(dir: File, name: String): File {
    dir.mkdirs()
    return File(dir, name).apply { writeBytes(byteArrayOf(1, 2, 3)) }
  }

  @Test
  fun aCameraPictureGetsAContentUri() {
    val pictures = context.getExternalFilesDir(Environment.DIRECTORY_PICTURES)!!
    val uri = FileProvider.getUriForFile(context, authority, written(pictures, "capture.jpg"))
    assertEquals("content", uri.scheme)
    assertEquals(authority, uri.authority)
    assertEquals("/camera/capture.jpg", uri.path)
  }

  @Test
  fun aSharedCopyAndAnUpdateGetContentUris() {
    val outgoing = written(File(context.cacheDir, "outgoing"), "clip.bin")
    val update = written(File(context.cacheDir, "updates"), "owncord-update.apk")
    assertEquals("/outgoing/clip.bin", FileProvider.getUriForFile(context, authority, outgoing).path)
    assertEquals("/updates/owncord-update.apk", FileProvider.getUriForFile(context, authority, update).path)
  }

  @Test
  fun aFileOutsideTheListedFoldersIsRefused() {
    val secret = written(context.filesDir, "secrets.bin")
    val looseCache = written(context.cacheDir, "loose.bin")
    for (file in listOf(secret, looseCache)) {
      assertThrows(IllegalArgumentException::class.java) {
        FileProvider.getUriForFile(context, authority, file)
      }
    }
  }
}
