package com.owncord.client

import android.app.Activity
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.PowerManager
import androidx.core.content.ContextCompat

// What the page is told of the phone's lock. While the phone is locked and
// the app is on screen over the lock screen (a ring, or the call answered from
// it, RingOverLock), the page shows nothing but that call's own screen: the
// rest of the app waits for an unlock the user asks for (DeviceLock.dismiss).
// Each report says both, and is numbered, so the page drops one that arrives
// after a newer one. Apart from Android so a JVM test runs it.
class LockReport {
  class Report(val locked: Boolean, val overLock: Boolean, val seq: Long)

  private var seq = 0L

  // `keyguardLocked`: what the keyguard says now; null, when Android could
  // not say, counts as locked. `interactive`: whether the screen is on; while
  // it is off the phone counts as locked whatever the keyguard says, since it
  // may lock a little later (the phone's lock delay), and the app counts as
  // over the lock screen, since a ring may bring it there before the next
  // report: the screen coming on reads both again. `overLock`: the app shows
  // over the lock screen now.
  @Synchronized
  fun read(keyguardLocked: Boolean?, interactive: Boolean?, overLock: Boolean): Report {
    val off = interactive == false
    return Report(keyguardLocked != false || off, overLock || off, ++seq)
  }

  // The screen went off: locked, and over the lock screen, until it is on
  // again.
  @Synchronized
  fun screenOff(): Report = Report(true, true, ++seq)

  // The user unlocked (ACTION_USER_PRESENT, or onDismissSucceeded after the
  // page asked): unlocked, unless the screen is off again already.
  @Synchronized
  fun unlocked(interactive: Boolean?, overLock: Boolean): Report {
    val off = interactive == false
    return Report(off, overLock || off, ++seq)
  }
}

// The phone's lock, as Android tells it.
object DeviceLock {
  // Whether the keyguard is showing, or null when Android could not say.
  fun keyguardLocked(context: Context): Boolean? =
    try {
      context.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked
    } catch (e: Exception) {
      NativeLog.warn("lock state unread: ${e.javaClass.simpleName}")
      null
    }

  // Whether the screen is on, or null when Android could not say.
  fun interactive(context: Context): Boolean? =
    try {
      context.getSystemService(PowerManager::class.java)?.isInteractive
    } catch (e: Exception) {
      NativeLog.warn("screen state unread: ${e.javaClass.simpleName}")
      null
    }

  enum class Event { SCREEN_OFF, SCREEN_ON, USER_PRESENT }

  // Asked to read the lock again: the app's window took the focus back, as
  // after the power menu (whose lockdown shows the keyguard with the screen
  // on). The call service plugin sets it.
  @Volatile var recheck: (() -> Unit)? = null

  // The screen going off and on, and the user unlocking, for as long as
  // `context` lives. The call service plugin watches once, as it loads, with
  // the application.
  fun watch(context: Context, onChange: (Event) -> Unit) {
    val filter = IntentFilter().apply {
      addAction(Intent.ACTION_SCREEN_OFF)
      addAction(Intent.ACTION_SCREEN_ON)
      addAction(Intent.ACTION_USER_PRESENT)
    }
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
          Intent.ACTION_SCREEN_OFF -> onChange(Event.SCREEN_OFF)
          Intent.ACTION_SCREEN_ON -> onChange(Event.SCREEN_ON)
          Intent.ACTION_USER_PRESENT -> onChange(Event.USER_PRESENT)
        }
      }
    }
    try {
      // These are the system's own broadcasts, which reach a receiver that
      // other apps cannot.
      ContextCompat.registerReceiver(context, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
    } catch (e: Exception) {
      NativeLog.warn("lock changes not followed: ${e.javaClass.simpleName}")
    }
  }

  // Ask Android to unlock (the PIN, pattern or fingerprint the phone uses):
  // `done` hears true only once the keyguard is gone. Main thread.
  fun dismiss(activity: Activity, done: (Boolean) -> Unit) {
    val keyguard = try {
      activity.getSystemService(KeyguardManager::class.java)
    } catch (e: Exception) {
      null
    }
    if (keyguard == null) {
      done(false)
      return
    }
    try {
      keyguard.requestDismissKeyguard(
        activity,
        object : KeyguardManager.KeyguardDismissCallback() {
          override fun onDismissSucceeded() = done(true)

          override fun onDismissCancelled() = done(false)

          override fun onDismissError() = done(false)
        },
      )
    } catch (e: Exception) {
      NativeLog.warn("unlock not asked: ${e.javaClass.simpleName}")
      done(false)
    }
  }
}
