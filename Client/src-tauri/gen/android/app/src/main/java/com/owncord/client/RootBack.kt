package com.owncord.client

import android.os.Build
import androidx.activity.OnBackPressedCallback
import androidx.activity.OnBackPressedDispatcher

// Back with nothing left to go back to in the page. Android 12+ sends the
// app to the background then, and a call carries on. Before 12 the activity
// finished, which closed the page and ended the call with it: there the app
// goes to the background the same way. On 12+ this stays off so Android's own
// Back, with its predictive animation, does it.
//
// Added before wry's own Back handling, which steps back through the page's
// history: Android asks the callback added last first, so the page still gets
// every Back it has a step for, and only the one past that lands here.
object RootBack {
  fun install(dispatcher: OnBackPressedDispatcher, sdk: Int, toBackground: () -> Unit) {
    dispatcher.addCallback(
      object : OnBackPressedCallback(sdk < Build.VERSION_CODES.S) {
        override fun handleOnBackPressed() {
          toBackground()
        }
      }
    )
  }
}
