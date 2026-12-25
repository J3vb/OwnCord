package com.owncord.client

// The Android levels the Robolectric tests run at: exactly the `sdk=` list in
// src/test/resources/robolectric.properties (TestSdksTest checks). A test
// that holds only on one side of an SDK_INT check names its levels from
// here. Never use @Config(minSdk/maxSdk): those run every level Robolectric
// knows in the range, each a sandbox and a jar CI never fetched.
object TestSdks {
  // The app's minSdk: Android 9, below every Android 10 (Q) branch.
  const val ANDROID_9 = 28
  const val ANDROID_14 = 34
  // The app's targetSdk.
  const val TARGET = 37
}
