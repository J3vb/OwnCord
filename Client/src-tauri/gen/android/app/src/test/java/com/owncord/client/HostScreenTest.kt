package com.owncord.client

import android.content.Intent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HostScreenTest {
  @Test
  fun anIntentIsNewOnlyWhenTheActivityWasNeitherReopenedNorRestored() {
    assertTrue(LaunchIntent.isNew(Intent.FLAG_ACTIVITY_NEW_TASK, restored = false))
    // From Recents, with no activity left: the share was taken then.
    assertFalse(LaunchIntent.isNew(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY, restored = false))
    // Rebuilt from saved state after Android ended the process: same.
    assertFalse(LaunchIntent.isNew(0, restored = true))
    assertFalse(LaunchIntent.isNew(null, restored = false))
  }

  @Test
  fun pressesBeforeThePluginLoadedReachItInOrderAndOnlyOnce() {
    val early = Handoff<String>()
    assertTrue(early.offer("accept"))
    assertTrue(early.offer("open"))
    assertEquals(listOf("accept", "open"), early.open())
    // Loaded: Tauri hands the plugin each press itself, so none is kept twice.
    assertFalse(early.offer("decline"))
    assertEquals(emptyList<String>(), early.open())
  }

  @Test
  fun aDeadRendererRebuildsTheScreenAFewTimesAMinuteAtMost() {
    val budget = RenderGoneBudget(max = 3, windowMs = 60_000)
    assertTrue(budget.take(0))
    assertTrue(budget.take(1_000))
    assertTrue(budget.take(2_000))
    // A page that kills its renderer as it loads is left to Android.
    assertFalse(budget.take(3_000))
    // Once the first rebuild is a minute old, there is room again.
    assertTrue(budget.take(60_000))
    assertFalse(budget.take(60_001))
  }

  @Test
  fun insetsReachThePageInCssPixels() {
    val script = InsetCss.script(InsetCss.Insets(top = 96, right = 0, bottom = 63, left = 10), density = 2.625f)
    assertTrue(script, script.contains("s.setProperty('--native-inset-top','36.57px');"))
    assertTrue(script, script.contains("s.setProperty('--native-inset-right','0px');"))
    assertTrue(script, script.contains("s.setProperty('--native-inset-bottom','24px');"))
    assertTrue(script, script.contains("s.setProperty('--native-inset-left','3.81px');"))
  }

  @Test
  fun aMissingDensityCountsAsOne() {
    val script = InsetCss.script(InsetCss.Insets(24, 0, 0, 0), density = 0f)
    assertTrue(script, script.contains("'--native-inset-top','24px'"))
    assertEquals(4, Regex("setProperty").findAll(script).count())
  }
}
