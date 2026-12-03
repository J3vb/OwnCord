package com.owncord.client

import androidx.appcompat.app.AppCompatActivity

// An activity Android is destroying for a configuration change: a new one
// follows at once, in the same process.
class ChangingActivity : AppCompatActivity() {
  override fun isChangingConfigurations(): Boolean = true
}
