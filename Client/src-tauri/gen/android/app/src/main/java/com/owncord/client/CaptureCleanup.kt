package com.owncord.client

import android.content.Context
import android.os.Environment
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

// wry saves each "Take photo" capture as Pictures/JPEG_*.jpg in the app's own
// external files dir and never deletes it. The page keeps the picture as a
// file read from that capture, not as a copy: an attachment left in the
// message box is read again when its upload has expired by Send, or when its
// spoiler is toggled, so a capture stays for a day. The sweep runs each time
// the app comes back to the front, so one a day old goes then rather than at
// the next cold start.
object CaptureCleanup {
  private const val STALE_AGE_MS = 24L * 60L * 60L * 1000L

  // One background thread for every sweep, and at most one sweep waiting.
  private val worker = Executors.newSingleThreadExecutor { task ->
    Thread(task, "OwnCord-capture-cleanup").apply { isDaemon = true }
  }
  private val queued = AtomicBoolean(false)

  fun startIn(context: Context) {
    val dir = context.getExternalFilesDir(Environment.DIRECTORY_PICTURES) ?: return
    if (!queued.compareAndSet(false, true)) return
    try {
      worker.execute {
        queued.set(false)
        sweep(dir)
      }
    } catch (e: Exception) {
      queued.set(false)
      NativeLog.warn("capture cleanup not started: ${e.javaClass.simpleName}")
    }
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
