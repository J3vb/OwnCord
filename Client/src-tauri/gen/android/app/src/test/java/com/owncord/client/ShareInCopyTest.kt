package com.owncord.client

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import org.junit.Assert.assertEquals
import org.junit.Test

class ShareInCopyTest {
  private val mib = 1024 * 1024

  @Test
  fun copiesEverythingWhileThereIsRoom() {
    val sink = ByteArrayOutputStream()
    val copied = ShareInPlugin.copyCapped(ByteArrayInputStream(ByteArray(3 * mib + 7)), sink) { true }
    assertEquals(3L * mib + 7, copied)
    assertEquals(3 * mib + 7, sink.size())
  }

  @Test
  fun stopsWhenTheCacheRunsLowPartWayThrough() {
    var asked = 0
    val sink = ByteArrayOutputStream()
    val copied = ShareInPlugin.copyCapped(ByteArrayInputStream(ByteArray(5 * mib)), sink) {
      asked += 1
      asked <= 2
    }
    assertEquals(ShareInPlugin.COPY_LOW_SPACE, copied)
    assertEquals(3, asked)
    assertEquals(2 * mib, sink.size())
  }

  @Test
  fun refusesBeforeWritingWhenThereIsNoRoomAtAll() {
    val sink = ByteArrayOutputStream()
    val copied = ShareInPlugin.copyCapped(ByteArrayInputStream(ByteArray(10)), sink) { false }
    assertEquals(ShareInPlugin.COPY_LOW_SPACE, copied)
    assertEquals(0, sink.size())
  }

  @Test
  fun aFinishedCopyIsKeptEvenWhenTheRoomRunsOutRightAfter() {
    var asked = 0
    val sink = ByteArrayOutputStream()
    val copied = ShareInPlugin.copyCapped(ByteArrayInputStream(ByteArray(mib)), sink) {
      asked += 1
      asked == 1
    }
    assertEquals(mib.toLong(), copied)
    assertEquals(1, asked)
    assertEquals(mib, sink.size())
  }
}
