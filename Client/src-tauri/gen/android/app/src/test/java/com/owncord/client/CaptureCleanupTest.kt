package com.owncord.client

import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CaptureCleanupTest {
  private val minute = 60L * 1000L
  private val day = 24L * 60L * minute
  private val now = 10L * day

  private fun file(dir: File, name: String, ageMs: Long, bytes: Int = 4): File {
    val f = File(dir, name)
    f.writeBytes(ByteArray(bytes))
    f.setLastModified(now - ageMs)
    return f
  }

  @Test
  fun removesCapturesOlderThanAQuarterHour() {
    val dir = Files.createTempDirectory("captures").toFile()
    val old = file(dir, "JPEG_20261201_1.jpg", 2 * day)
    val earlier = file(dir, "JPEG_20261204_5.jpg", 16 * minute)
    val fresh = file(dir, "JPEG_20261204_2.jpg", 14 * minute)
    val freshEmpty = file(dir, "JPEG_20261204_3.jpg", 1_000L, bytes = 0)
    val otherName = file(dir, "holiday.jpg", 3 * day)
    val otherType = file(dir, "JPEG_20261201_4.png", 3 * day)
    val folder = File(dir, "JPEG_folder.jpg").apply { mkdir(); setLastModified(now - 3 * day) }

    assertEquals(2, CaptureCleanup.sweep(dir, now))

    assertFalse(old.exists())
    assertFalse(earlier.exists())
    assertTrue(fresh.exists())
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
