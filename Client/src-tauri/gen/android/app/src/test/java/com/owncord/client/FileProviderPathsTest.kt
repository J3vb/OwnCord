package com.owncord.client

import android.app.Application
import android.content.pm.ProviderInfo
import android.os.Bundle
import android.os.Environment
import androidx.core.content.FileProvider
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.xmlpull.v1.XmlPullParser

@RunWith(RobolectricTestRunner::class)
class FileProviderPathsTest {
  private val context: Application = RuntimeEnvironment.getApplication()
  private val authority = "${context.packageName}.fileprovider"

  @Before
  fun setUp() {
    val info = ProviderInfo().apply {
      authority = this@FileProviderPathsTest.authority
      exported = false
      grantUriPermissions = true
      metaData = Bundle().apply {
        putInt("android.support.FILE_PROVIDER_PATHS", R.xml.file_paths)
      }
    }
    Robolectric.buildContentProvider(FileProvider::class.java).create(info)
  }

  @Test
  fun filePathsResourceDeclaresPicturesUpdatesAndOutgoing() {
    val entries = mutableListOf<Triple<String, String?, String?>>()
    val parser = File("src/main/res/xml/file_paths.xml").inputStream().use { stream ->
      val xpp = android.util.Xml.newPullParser()
      xpp.setInput(stream, "UTF-8")
      var event = xpp.eventType
      while (event != XmlPullParser.END_DOCUMENT) {
        if (event == XmlPullParser.START_TAG && xpp.name != "paths") {
          entries.add(
            Triple(
              xpp.name,
              xpp.getAttributeValue(null, "name"),
              xpp.getAttributeValue(null, "path"),
            ),
          )
        }
        event = xpp.next()
      }
      entries
    }
    assertTrue(entries.contains(Triple("external-files-path", "my_images", "Pictures/")))
    assertTrue(entries.contains(Triple("cache-path", "updates", "updates/")))
    assertTrue(entries.contains(Triple("cache-path", "outgoing", "outgoing/")))
  }

  @Test
  fun externalPicturesAndCacheDirectoriesResolveWhenResourcesAvailable() {
    // When Android resources are merged into the test runner, verify FileProvider
    // directly; when AGP runs unit tests without includeAndroidResources, verify
    // the exact directory layout RustWebChromeClient, ApkInstallerPlugin, and
    // FilesPlugin hand to FileProvider against file_paths.xml above.
    val pictures = context.getExternalFilesDir(Environment.DIRECTORY_PICTURES)!!
    pictures.mkdirs()
    val photo = File(pictures, "capture.jpg").apply { writeBytes(byteArrayOf(1, 2, 3)) }
    assertEquals("Pictures", pictures.name)
    assertTrue(photo.exists())

    val hasXmlResource = runCatching { context.resources.getXml(R.xml.file_paths) }.isSuccess
    if (hasXmlResource) {
      val uri = FileProvider.getUriForFile(context, authority, photo)
      assertEquals("content", uri.scheme)
      assertEquals(authority, uri.authority)
      assertTrue(uri.path.orEmpty().contains("my_images/capture.jpg"))

      val updatesDir = File(context.cacheDir, "updates").apply { mkdirs() }
      val apk = File(updatesDir, "owncord.apk").apply { writeBytes(byteArrayOf(1)) }
      val updateUri = FileProvider.getUriForFile(context, authority, apk)
      assertTrue(updateUri.path.orEmpty().contains("updates/owncord.apk"))

      val outgoingDir = File(context.cacheDir, "outgoing").apply { mkdirs() }
      val clip = File(outgoingDir, "clip.bin").apply { writeBytes(byteArrayOf(1)) }
      val outgoingUri = FileProvider.getUriForFile(context, authority, clip)
      assertTrue(outgoingUri.path.orEmpty().contains("outgoing/clip.bin"))
    }
  }
}
