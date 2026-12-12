package com.owncord.client

import java.util.Properties
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

// Plain JUnit: reads the Robolectric config from the test classpath.
class TestSdksTest {
  private fun configuredLevels(): List<Int> {
    val stream = javaClass.classLoader!!.getResourceAsStream("robolectric.properties")
      ?: throw AssertionError("robolectric.properties is not on the test classpath")
    val sdk = stream.use { Properties().apply { load(it) } }.getProperty("sdk")
      ?: throw AssertionError("robolectric.properties has no sdk= line")
    return sdk.split(Regex("[,\\s]+")).filter { it.isNotEmpty() }.map { it.toInt() }
  }

  @Test
  fun theSharedLevelsAreTheConfiguredOnes() {
    assertEquals(
      "robolectric.properties and TestSdks must list the same levels",
      listOf(TestSdks.ANDROID_9, TestSdks.ANDROID_14, TestSdks.TARGET),
      configuredLevels(),
    )
  }

  // The per-level tests rely on these sides of the Android 10 checks.
  @Test
  fun theLevelsSitOnBothSidesOfAndroid10() {
    val q = 29
    assertTrue(TestSdks.ANDROID_9 < q)
    assertTrue(TestSdks.ANDROID_14 >= q)
    assertTrue(TestSdks.TARGET >= q)
  }
}
