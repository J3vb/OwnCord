package com.owncord.client

// One screen launch held while OwnCord is not on screen. Android blocks an
// activity start from the background without an error, so the update
// installer (or the install-permission page) waits here until the activity
// is resumed. A newer launch replaces the held one, which the caller ends.
class HeldLaunch<T : Any> {
  private var held: T? = null

  /** Hold `next`; returns the launch it replaced, if any. */
  @Synchronized
  fun hold(next: T): T? {
    val replaced = held
    held = next
    return replaced
  }

  /** The held launch, now no longer held. */
  @Synchronized
  fun take(): T? {
    val launch = held
    held = null
    return launch
  }
}
