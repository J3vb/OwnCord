package com.owncord.client

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HeldLaunchTest {
  @Test
  fun aHeldLaunchIsTakenOnce() {
    val held = HeldLaunch<String>()
    assertNull(held.hold("installer"))
    assertEquals("installer", held.take())
    assertNull(held.take())
  }

  @Test
  fun aNewerLaunchReplacesTheHeldOneAndHandsItBack() {
    val held = HeldLaunch<String>()
    held.hold("settings")
    assertEquals("settings", held.hold("installer"))
    assertEquals("installer", held.take())
  }

  @Test
  fun nothingHeldTakesNothing() {
    assertNull(HeldLaunch<String>().take())
  }
}
