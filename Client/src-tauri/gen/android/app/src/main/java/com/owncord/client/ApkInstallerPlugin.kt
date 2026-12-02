package com.owncord.client

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File

@InvokeArg
class InstallApkArgs {
  lateinit var path: String
}

// Opens Android's package installer on an update APK the Rust side has already
// downloaded and signature-checked (update_commands/android.rs). Android shows
// its own Install prompt; an app installed outside a store cannot skip it.
//
// Android blocks an activity start from the background without an error, so
// a download that ends while the user is in another app would "open" an
// installer nobody sees. Both screens this plugin opens (the installer and
// the install-permission page) therefore wait until OwnCord is resumed, and
// the call answers only once the screen has actually been started.
@TauriPlugin
class ApkInstallerPlugin(private val activity: Activity) : Plugin(activity) {
  private class Launch(val intent: Intent, val invoke: Invoke, val status: String)

  private val held = HeldLaunch<Launch>()

  private fun onScreen(): Boolean {
    val owner = activity as? LifecycleOwner ?: return true
    return owner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
  }

  private fun start(launch: Launch) {
    try {
      activity.startActivity(launch.intent)
      launch.invoke.resolve(JSObject().put("status", launch.status))
    } catch (e: ActivityNotFoundException) {
      launch.invoke.reject("no app can install the update", e)
    }
  }

  private fun launchWhenOnScreen(launch: Launch) {
    if (onScreen()) {
      start(launch)
      return
    }
    held.hold(launch)?.invoke?.reject("a newer update step replaced this one")
    // Resumed between the check and the hold: onResume has already run.
    if (onScreen()) held.take()?.let { activity.runOnUiThread { start(it) } }
  }

  override fun onResume() {
    super.onResume()
    held.take()?.let { start(it) }
  }

  override fun onDestroy(activity: AppCompatActivity) {
    held.take()?.invoke?.reject("the app closed before the update could continue")
  }

  private fun permissionPage(): Intent =
    Intent(
      Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
      Uri.parse("package:${activity.packageName}")
    )

  // Asked before the download: when OwnCord may not install apps, the settings
  // page opens and nothing is downloaded until the user allows it.
  @Command
  fun checkInstallPermission(invoke: Invoke) {
    if (activity.packageManager.canRequestPackageInstalls()) {
      invoke.resolve(JSObject().put("status", "allowed"))
      return
    }
    launchWhenOnScreen(Launch(permissionPage(), invoke, "permission_needed"))
  }

  @Command
  fun installApk(invoke: Invoke) {
    val args = invoke.parseArgs(InstallApkArgs::class.java)
    val apk = File(args.path)
    val updates = File(activity.cacheDir, "updates")
    if (!apk.isFile || apk.parentFile?.canonicalPath != updates.canonicalPath) {
      invoke.reject("update file is missing")
      return
    }

    // The permission can be withdrawn between the check and the download's end.
    if (!activity.packageManager.canRequestPackageInstalls()) {
      launchWhenOnScreen(Launch(permissionPage(), invoke, "permission_needed"))
      return
    }

    val uri = try {
      FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", apk)
    } catch (e: IllegalArgumentException) {
      invoke.reject("update file is not shareable", e)
      return
    }
    val install = Intent(Intent.ACTION_VIEW).apply {
      setDataAndType(uri, "application/vnd.android.package-archive")
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    launchWhenOnScreen(Launch(install, invoke, "installer_opened"))
  }
}
