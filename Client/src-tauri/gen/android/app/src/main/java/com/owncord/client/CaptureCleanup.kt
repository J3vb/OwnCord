package com.owncord.client

import android.content.Context
import android.os.Environment
import java.io.File

// wry saves each "Take photo" capture as Pictures/JPEG_*.jpg in the app's own
// external files dir and never deletes it. Captures a day old are attached or
// abandoned by now; a fresh one may still be waiting for the camera to finish.
object CaptureCleanup {
  private const val STALE_AGE_MS = 24L * 60L * 60L * 1000L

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
