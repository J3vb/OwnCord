package com.owncord.client

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

// The update installer opens only on an APK the Rust side staged in the cache
// `updates/` folder, asks for the install permission first when it is
// missing, and opens either screen only while OwnCord is on screen.
@RunWith(RobolectricTestRunner::class)
class ApkInstallerPluginTest {
  private val activity = Robolectric.buildActivity(AppCompatActivity::class.java).setup().get()
  private val plugin = ApkInstallerPlugin(activity)
  private val updates = File(activity.cacheDir, "updates")

  // FileProvider keeps each authority's roots in a static cache, and every
  // Robolectric test gets a fresh cache folder: without this, a later test
  // resolves its APK against an earlier test's folder and is refused.
  @Before
  fun forgetFileProviderRoots() {
    val cache = FileProvider::class.java.getDeclaredField("sCache").apply { isAccessible = true }
    (cache.get(null) as MutableMap<*, *>).clear()
  }

  private fun allowInstalls(allowed: Boolean) {
    shadowOf(activity.packageManager).setCanRequestPackageInstalls(allowed)
  }

  private fun staged(): File {
    updates.mkdirs()
    return File(updates, "owncord-update.apk").apply { writeBytes(ByteArray(64)) }
  }

  private fun install(path: String): RecordedInvoke {
    val call = RecordedInvoke(JSONObject().put("path", path).toString())
    plugin.installApk(call.invoke)
    return call
  }

  private fun status(call: RecordedInvoke): String {
    val (resolved, payload) = call.awaitAnswer()
    assertTrue(payload.toString(), resolved)
    return payload.getString("status")
  }

  private fun rejection(call: RecordedInvoke): String {
    val (resolved, payload) = call.awaitAnswer()
    assertFalse(resolved)
    return payload.getString("message")
  }

  private fun nextScreen(): Intent? = shadowOf(activity).nextStartedActivity

  private fun assertPermissionPage(screen: Intent?) {
    assertEquals(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, screen!!.action)
    assertEquals(Uri.parse("package:${activity.packageName}"), screen.data)
  }

  @Test
  fun onlyAnApkStagedInTheUpdatesFolderIsInstalled() {
    allowInstalls(true)
    staged()
    val outside = File(activity.cacheDir, "evil.apk").apply { writeBytes(ByteArray(8)) }
    val sibling = File(activity.cacheDir, "updates-other/owncord-update.apk").apply {
      parentFile!!.mkdirs()
      writeBytes(ByteArray(8))
    }
    val folder = File(updates, "folder.apk").apply { mkdirs() }
    val refused = listOf(
      File(updates, "missing.apk").path,
      folder.path,
      File(updates, "../evil.apk").path,
      sibling.path,
    )
    assertTrue(outside.isFile)

    for (path in refused) {
      assertEquals(path, "update file is missing", rejection(install(path)))
    }
    assertNull(nextScreen())
  }

  // The permission can be withdrawn between the check and the download's end.
  @Test
  fun withoutTheInstallPermissionItsSettingsPageOpens() {
    allowInstalls(false)
    val call = install(staged().path)

    assertEquals("permission_needed", status(call))
    assertPermissionPage(nextScreen())
    assertNull(nextScreen())
  }

  @Test
  fun aStagedApkOpensTheInstaller() {
    allowInstalls(true)
    val call = install(staged().path)

    assertEquals("installer_opened", status(call))
    val screen = nextScreen()!!
    assertEquals(Intent.ACTION_VIEW, screen.action)
    assertEquals("application/vnd.android.package-archive", screen.type)
    assertEquals("content", screen.data!!.scheme)
    assertEquals("${activity.packageName}.fileprovider", screen.data!!.authority)
    assertTrue(screen.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0)
  }

  @Test
  fun theCheckAsksForThePermissionOnlyWhenItIsMissing() {
    allowInstalls(true)
    val allowed = RecordedInvoke()
    plugin.checkInstallPermission(allowed.invoke)
    assertEquals("allowed", status(allowed))
    assertNull(nextScreen())

    allowInstalls(false)
    val missing = RecordedInvoke()
    plugin.checkInstallPermission(missing.invoke)
    assertEquals("permission_needed", status(missing))
    assertPermissionPage(nextScreen())
  }

  // Android drops an activity start from the background without an error:
  // the installer waits for OwnCord to come back, and the call answers then.
  @Test
  fun aDownloadThatEndsInTheBackgroundOpensTheInstallerOnReturn() {
    allowInstalls(true)
    plugin.onPause(activity)
    val call = install(staged().path)

    assertTrue(call.answers.isEmpty())
    assertNull(nextScreen())

    plugin.onResume(activity)
    assertEquals("installer_opened", status(call))
    assertEquals(Intent.ACTION_VIEW, nextScreen()!!.action)
    assertNull(nextScreen())
  }

  @Test
  fun aNewerUpdateStepReplacesTheOneWaiting() {
    allowInstalls(false)
    plugin.onPause(activity)
    val first = install(staged().path)
    val second = RecordedInvoke()
    plugin.checkInstallPermission(second.invoke)

    assertEquals("a newer update step replaced this one", rejection(first))
    assertTrue(second.answers.isEmpty())

    plugin.onResume(activity)
    assertEquals("permission_needed", status(second))
    assertPermissionPage(nextScreen())
    assertNull(nextScreen())
    assertEquals(1, first.answers.size)
  }

  @Test
  fun aStepWaitingWhenTheAppClosesIsAnswered() {
    allowInstalls(true)
    plugin.onPause(activity)
    val call = install(staged().path)

    plugin.onDestroy(activity)

    assertEquals("the app closed before the update could continue", rejection(call))
    plugin.onResume(activity)
    assertNull(nextScreen())
    assertEquals(1, call.answers.size)
  }
}
