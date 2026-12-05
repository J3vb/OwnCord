package com.owncord.client

import android.app.Activity
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import androidx.core.content.ContextCompat

// What the page is told of the phone's lock. While the phone is locked the
// app can be on screen only over the lock screen (a ring, or the call
// answered from it, RingOverLock), and the page then shows nothing but that
// call's own screen: the rest of the app waits for an unlock the user asks
// for (DeviceLock.dismiss). Each report is numbered, so the page drops one
// that arrives after a newer one. Apart from Android so a JVM test runs it.
class LockReport {
  class Report(val locked: Boolean, val seq: Long)

  private var seq = 0L

  // What the keyguard says now. Null, when Android could not say, counts as
  // locked: the page then asks for an unlock before it shows the app.
  @Synchronized
  fun read(keyguardLocked: Boolean?): Report = Report(keyguardLocked ?: true, ++seq)

  // The screen went off: locked from now on, ahead of a keyguard that may
  // lock a little later. A ring that brings the app over the lock screen then
  // finds the page showing the call screen alone already. The screen coming
  // back on reads the keyguard again.
  @Synchronized
  fun screenOff(): Report = Report(true, ++seq)

  // The user unlocked through the page's request (onDismissSucceeded).
  @Synchronized
  fun dismissed(): Report = Report(false, ++seq)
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

  // The screen going off and on, and the user unlocking, for as long as
  // `context` lives: `onChange` hears whether it was the screen going off.
  // The call service plugin watches once, as it loads, with the application.
  fun watch(context: Context, onChange: (screenOff: Boolean) -> Unit) {
    val filter = IntentFilter().apply {
      addAction(Intent.ACTION_SCREEN_OFF)
      addAction(Intent.ACTION_SCREEN_ON)
      addAction(Intent.ACTION_USER_PRESENT)
    }
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
        onChange(intent.action == Intent.ACTION_SCREEN_OFF)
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
