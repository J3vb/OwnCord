package com.owncord.client

import android.graphics.Color
import android.os.Bundle
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // First, so a crash anywhere after it leaves a line in the native log.
    NativeLog.installCrashHandler(this)
    // Light status and navigation bar icons whatever the phone's own light or
    // dark mode: the app draws under both bars, and its default theme is dark,
    // so the system's choice for a light phone (dark icons) would be unreadable.
    // Transparent: the page's own background shows through, with no scrim.
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)
  }
}
