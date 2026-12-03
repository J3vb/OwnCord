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

  // Whether OwnCord is on screen, kept from this plugin's own resume and pause
  // callbacks: right after onResume the activity's lifecycle can still read
  // STARTED. Read and written under `held`'s lock, so a launch is either
  // started on screen or held before onResume takes it, never stranded.
  private var resumed =
    (activity as? LifecycleOwner)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED)
      ?: true

  private fun start(launch: Launch) {
    try {
      activity.startActivity(launch.intent)
    } catch (e: ActivityNotFoundException) {
      launch.invoke.reject("no app can install the update", e)
      return
    } catch (e: RuntimeException) {
      // A SecurityException or another refusal from the system: answer the
      // call instead of crashing onResume or leaving it unanswered.
      launch.invoke.reject("the update screen could not be opened", e)
      return
    }
    launch.invoke.resolve(JSObject().put("status", launch.status))
  }

  private fun launchWhenOnScreen(launch: Launch) {
    var replaced: Launch? = null
    val onScreen = synchronized(held) {
      if (!resumed) replaced = held.hold(launch)
      resumed
    }
    replaced?.let { it.invoke.reject("a newer update step replaced this one") }
    if (onScreen) start(launch)
  }

  override fun onResume(activity: AppCompatActivity) {
    val launch = synchronized(held) {
      resumed = true
      held.take()
    }
    launch?.let { start(it) }
  }

  override fun onPause(activity: AppCompatActivity) {
    synchronized(held) { resumed = false }
  }

  override fun onDestroy(activity: AppCompatActivity) {
    held.take()?.let { it.invoke.reject("the app closed before the update could continue") }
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
