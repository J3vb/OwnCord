package com.owncord.client

import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CaptureCleanupTest {
  private val day = 24L * 60L * 60L * 1000L
  private val now = 10L * day

  private fun file(dir: File, name: String, ageMs: Long, bytes: Int = 4): File {
    val f = File(dir, name)
    f.writeBytes(ByteArray(bytes))
    f.setLastModified(now - ageMs)
    return f
  }

  @Test
  fun removesOnlyDayOldCaptures() {
    val dir = Files.createTempDirectory("captures").toFile()
    val old = file(dir, "JPEG_20261201_1.jpg", 2 * day)
    val fresh = file(dir, "JPEG_20261204_2.jpg", 60_000L)
    // An attachment can be read from its capture again hours later.
    val hoursOld = file(dir, "JPEG_20261204_5.jpg", day - 60_000L)
    val freshEmpty = file(dir, "JPEG_20261204_3.jpg", 1_000L, bytes = 0)
    val otherName = file(dir, "holiday.jpg", 3 * day)
    val otherType = file(dir, "JPEG_20261201_4.png", 3 * day)
    val folder = File(dir, "JPEG_folder.jpg").apply { mkdir(); setLastModified(now - 3 * day) }

    assertEquals(1, CaptureCleanup.sweep(dir, now))

    assertFalse(old.exists())
    assertTrue(fresh.exists())
    assertTrue(hoursOld.exists())
    assertTrue(freshEmpty.exists())
    assertTrue(otherName.exists())
    assertTrue(otherType.exists())
    assertTrue(folder.exists())
  }

  @Test
  fun aMissingFolderIsNotAnError() {
    val gone = File(Files.createTempDirectory("captures").toFile(), "nope")
    assertEquals(0, CaptureCleanup.sweep(gone, now))
  }
}
