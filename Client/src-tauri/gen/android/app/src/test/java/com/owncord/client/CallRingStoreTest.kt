package com.owncord.client

import androidx.appcompat.app.AppCompatActivity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner

// The ring that is up is kept on disk, so a process Android started again
// for its Accept or its end can still match it.
@RunWith(RobolectricTestRunner::class)
class CallRingStoreTest {
  private val context = Robolectric.buildActivity(AppCompatActivity::class.java).get().applicationContext

  @Test
  fun aRingFromPushIsReadBackWithItsServer() {
    CallRingStore.save(context, CallRingStore.Saved(42, "token-1", "chat.example#7"))
    assertEquals(CallRingStore.Saved(42, "token-1", "chat.example#7"), CallRingStore.load(context))
  }

  @Test
  fun thePagesOwnRingHasNoServer() {
    CallRingStore.save(context, CallRingStore.Saved(5, "token-2", null))
    assertEquals(CallRingStore.Saved(5, "token-2", null), CallRingStore.load(context))
  }

  @Test
  fun aRingThatCameDownLeavesNothing() {
    CallRingStore.save(context, CallRingStore.Saved(42, "token-1", "chat.example#7"))
    CallRingStore.clear(context)
    assertNull(CallRingStore.load(context))
  }
}
