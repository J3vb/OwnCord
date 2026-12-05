package com.owncord.client

import android.os.Build
import androidx.activity.OnBackPressedCallback
import androidx.activity.OnBackPressedDispatcher
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

// Back past the page's last step sends the app to the background before
// Android 12 instead of closing it; on 12+ Android does that itself.
@RunWith(RobolectricTestRunner::class)
class RootBackTest {
  private var closed = 0
  private var backgrounded = 0
  private val dispatcher = OnBackPressedDispatcher { closed++ }

  // wry's handler: steps back through the page while it can, else hands Back on.
  private fun page(canGoBack: () -> Boolean) {
    dispatcher.addCallback(
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          if (canGoBack()) return
          isEnabled = false
          dispatcher.onBackPressed()
          isEnabled = true
        }
      }
    )
  }

  @Test
  fun beforeAndroid12BackAtTheRootGoesToTheBackground() {
    RootBack.install(dispatcher, Build.VERSION_CODES.R) { backgrounded++ }
    page { false }

    dispatcher.onBackPressed()

    assertEquals(1, backgrounded)
    assertEquals(0, closed)
  }

  @Test
  fun thePageStillTakesEveryBackItHasAStepFor() {
    RootBack.install(dispatcher, Build.VERSION_CODES.R) { backgrounded++ }
    var history = 2
    page { history-- > 0 }

    dispatcher.onBackPressed()
    dispatcher.onBackPressed()
    assertEquals(0, backgrounded)

    dispatcher.onBackPressed()
    assertEquals(1, backgrounded)
  }

  @Test
  fun fromAndroid12AndroidsOwnBackRuns() {
    RootBack.install(dispatcher, Build.VERSION_CODES.S) { backgrounded++ }
    page { false }

    dispatcher.onBackPressed()

    assertEquals(0, backgrounded)
    assertEquals(1, closed)
  }
}
