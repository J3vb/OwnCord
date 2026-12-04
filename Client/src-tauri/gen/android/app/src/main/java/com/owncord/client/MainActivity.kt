package com.owncord.client

import android.app.NotificationManager
import android.os.Bundle
import android.os.Environment
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import java.io.File

class MainActivity : TauriActivity() {
  private val backCallback = object : OnBackPressedCallback(true) {
    override fun handleOnBackPressed() {
      if (hasActiveCallNotification()) {
        moveTaskToBack(true)
        return
      }
      isEnabled = false
      try {
        onBackPressedDispatcher.onBackPressed()
      } finally {
        isEnabled = true
      }
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    // First, so a crash anywhere after it leaves a line in the native log.
    NativeLog.installCrashHandler(this)
    enableEdgeToEdge()
    // Registered before super.onCreate (where WryActivity.setWebView adds its
    // own callback): OnBackPressedDispatcher runs callbacks LIFO, so
    // WryActivity handles webView.canGoBack() first and delegates here only at
    // the root page.
    onBackPressedDispatcher.addCallback(this, backCallback)
    super.onCreate(savedInstanceState)
    val picturesDir = getExternalFilesDir(Environment.DIRECTORY_PICTURES)
    if (picturesDir != null) {
      Thread({ cleanupStaleCaptures(picturesDir) }, "OwnCord-capture-cleanup").start()
    }
  }

  private fun hasActiveCallNotification(): Boolean =
    try {
      getSystemService(NotificationManager::class.java)
        ?.activeNotifications
        ?.any { it.id == CALL_NOTIFICATION_ID } == true
    } catch (_: Exception) {
      false
    }

  companion object {
    private const val CALL_NOTIFICATION_ID = 4101
    private const val STALE_CAPTURE_AGE_MS = 24L * 60L * 60L * 1000L

    internal fun cleanupStaleCaptures(dir: File, nowMs: Long = System.currentTimeMillis()) {
      try {
        val files = dir.listFiles() ?: return
        for (file in files) {
          if (!file.isFile) continue
          val name = file.name
          if (!name.startsWith("JPEG_") || !name.endsWith(".jpg")) continue
          val stale = file.length() == 0L || (nowMs - file.lastModified()) > STALE_CAPTURE_AGE_MS
          if (stale) {
            file.delete()
          }
        }
      } catch (_: Exception) {
        // Best-effort cleanup of temp camera captures.
      }
    }
  }
}
