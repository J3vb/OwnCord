package com.owncord.client

import android.content.Context
import android.os.Environment
import java.io.File

// wry saves each "Take photo" capture as Pictures/JPEG_*.jpg in the app's own
// external files dir and never deletes it. The page gets the picture as a
// file it reads when it attaches it, with no word back once that is done, so
// the sweep runs each time the app comes back to the front: a capture a
// quarter of an hour old has been attached or dropped by then, and a fresh one
// may still be on its way from the camera or to the page.
object CaptureCleanup {
  private const val STALE_AGE_MS = 15L * 60L * 1000L

  fun startIn(context: Context) {
    val dir = context.getExternalFilesDir(Environment.DIRECTORY_PICTURES) ?: return
    Thread({ sweep(dir) }, "OwnCord-capture-cleanup").start()
  }

  internal fun sweep(dir: File, nowMs: Long = System.currentTimeMillis()): Int {
    var removed = 0
    try {
      val files = dir.listFiles() ?: return 0
      for (file in files) {
        if (!file.isFile) continue
        val name = file.name
        if (!name.startsWith("JPEG_") || !name.endsWith(".jpg")) continue
        if (nowMs - file.lastModified() > STALE_AGE_MS && file.delete()) removed++
      }
    } catch (e: Exception) {
      NativeLog.warn("capture cleanup stopped: ${e.javaClass.simpleName}")
    }
    return removed
  }
}
