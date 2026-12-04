package com.owncord.client

// The names the call notifications' buttons go by on their intents.
object CallActions {
  const val MUTE = "com.owncord.client.call.MUTE"
  const val UNMUTE = "com.owncord.client.call.UNMUTE"
  const val LEAVE = "com.owncord.client.call.LEAVE"
  const val ACCEPT = "com.owncord.client.call.ACCEPT"
  const val DECLINE = "com.owncord.client.call.DECLINE"
  const val OPEN = "com.owncord.client.call.OPEN"
  const val EXTRA_CHANNEL = "channel"
  const val EXTRA_TOKEN = "token"
  // The push registration a ring from push came in for: which server and account.
  const val EXTRA_INSTANCE = "instance"

  private val ALL = setOf(MUTE, UNMUTE, LEAVE, ACCEPT, DECLINE, OPEN)

  // Whether an intent's action is one of the buttons at all.
  fun names(action: String?): Boolean = action in ALL

  // The request code of a button's pending intent. Android keeps one pending
  // intent per action and request code, and writing it again changes what the
  // one already on screen sends. So the buttons of one conversation's ring
  // have their own, and a ring that takes another's place leaves the buttons
  // of the notification it replaces as they were. Buttons that name no
  // conversation (Mute, Unmute, Leave) share one.
  fun requestCode(channelId: Long?): Int = channelId?.hashCode() ?: 0
}

// A button pressed on one of the call notifications, as the webview hears it.
class CallEvent(val kind: String, val channelId: Long?) {
  companion object {
    const val MUTE = "mute"
    const val UNMUTE = "unmute"
    const val LEAVE = "leave"
    const val ACCEPT = "accept"
    const val DECLINE = "decline"
    const val OPEN = "open"
  }
}

// What the "in a call" notification says and offers, in the webview's words.
data class CallFace(
  val mic: String,
  val text: String,
  val micLabel: String?,
  val leaveLabel: String,
) {
  // The microphone's button: Mute while it is open, Unmute while the member
  // muted it, and none while a moderator did, which is not theirs to lift.
  fun micAction(): String? = when {
    micLabel.isNullOrEmpty() -> null
    mic == LIVE -> CallActions.MUTE
    mic == MUTED -> CallActions.UNMUTE
    else -> null
  }

  companion object {
    const val LIVE = "live"
    const val MUTED = "muted"

    // Before the webview said anything: the plain notification, no buttons.
    val PLAIN = CallFace(LIVE, "", null, "")
  }
}

// Which incoming call the ring notification is up for, and what an intent
// from a call notification means. Apart from Android so the rules run in a
// JVM test.
//
// Mute, Unmute, Leave and Decline come in through a receiver only this app
// can reach. Accept and a tap on the ring open the app, so they come in
// through the activity, which other apps can start too: those two count only
// with the token of the ring last shown.
//
// One per process (CallRingState): the page's rings and the rings a push
// shows with no page running share it. Synchronized, since a push may arrive
// off the main thread.
class CallButtons(private val newToken: () -> String) {
  data class RingKey(val instance: String?, val channelId: Long)

  class RingEntry(
    val channelId: Long,
    val instance: String?,
    val token: String,
    val args: ShowRingArgs?,
  )

  sealed class RingDismissal {
    object NotFound : RingDismissal()
    object CancelAll : RingDismissal()
    class Repost(val entry: RingEntry) : RingDismissal()
    object KeepCurrent : RingDismissal()
  }

  // Active rings in display order: the last entry is the notification on screen.
  private val entries = LinkedHashMap<RingKey, RingEntry>()
  // The ring last posted on screen, so an Accept that raced with a ring ending
  // still opens the conversation.
  private var lastShown: RingEntry? = null
  // The activity-borne presses already taken since the top ring was last shown:
  // each counts once, so an activity rebuilt on the intent that started it
  // acts on nothing.
  private val taken = HashSet<String>()

  // A ring goes up: the token its buttons carry. One that is already on top
  // (the same call rung again) keeps its token, so a press that is on its way
  // while it is shown again still counts. An older ring re-rung moves back to
  // the top with a fresh token.
  @Synchronized
  fun ringUp(channelId: Long, args: ShowRingArgs? = null, instance: String? = null): String {
    val key = RingKey(instance, channelId)
    val existing = entries[key]
    val topKey = entries.keys.lastOrNull()
    if (existing != null && topKey == key) {
      // Shown again on top: a tap on it opens the conversation again.
      val updated = RingEntry(channelId, instance, existing.token, args ?: existing.args)
      entries[key] = updated
      lastShown = updated
      taken.clear()
      return existing.token
    }
    if (existing != null) {
      entries.remove(key)
    }
    val next = newToken()
    val entry = RingEntry(channelId, instance, next, args)
    entries[key] = entry
    lastShown = entry
    taken.clear()
    return next
  }

  // Records the shown args and instance for an active ring token (used by
  // CallRing.post so callers that do not pass args/instance to ringUp still
  // get full per-instance tracking and reposting).
  @Synchronized
  fun attachShown(channelId: Long, token: String, args: ShowRingArgs, instance: String?) {
    val match = entries.entries.firstOrNull {
      it.value.channelId == channelId && it.value.token == token
    } ?: return
    val oldKey = match.key
    val newKey = RingKey(instance, channelId)
    val updated = RingEntry(channelId, instance, token, args)
    if (oldKey == newKey) {
      entries[newKey] = updated
    } else {
      val snapshot = entries.toList()
      entries.clear()
      for ((k, v) in snapshot) {
        if (k == oldKey) {
          entries[newKey] = updated
        } else {
          entries[k] = v
        }
      }
    }
    if (lastShown?.channelId == channelId && lastShown?.token == token) {
      lastShown = updated
    }
  }

  // Dismisses the ring for (instance, channelId) and says what the notification
  // should do next: cancel all, repost the earlier still-active ring, or keep
  // the newer ring already on top.
  @Synchronized
  fun ringDismiss(channelId: Long, instance: String? = null): RingDismissal =
    dismissKey(RingKey(instance, channelId))

  private fun dismissKey(key: RingKey): RingDismissal {
    if (!entries.containsKey(key)) return RingDismissal.NotFound
    val wasTop = entries.keys.lastOrNull() == key
    entries.remove(key)
    if (entries.isEmpty()) return RingDismissal.CancelAll
    if (!wasTop) return RingDismissal.KeepCurrent
    val nextTop = entries.values.last()
    lastShown = nextTop
    taken.clear()
    return RingDismissal.Repost(nextTop)
  }

  // The ring for this channel comes down. True only when no rings remain (the
  // notification should be cancelled); false when not up or another ring stays.
  @Synchronized
  fun ringDown(channelId: Long, instance: String? = null): Boolean {
    val exact = RingKey(instance, channelId)
    val key = when {
      entries.containsKey(exact) -> exact
      instance == null -> {
        val pushKey = CallRingState.pushOwner?.let { RingKey(it, channelId) }
        if (pushKey != null && entries.containsKey(pushKey)) pushKey
        else entries.keys.lastOrNull { it.channelId == channelId } ?: exact
      }
      else -> exact
    }
    return dismissKey(key) is RingDismissal.CancelAll
  }

  // Whether any ring for this channel (or for this specific instance) is up.
  @Synchronized
  fun isUp(channelId: Long, instance: String? = null): Boolean =
    if (instance != null) entries.containsKey(RingKey(instance, channelId))
    else entries.keys.any { it.channelId == channelId }

  @Synchronized
  fun hasInstanceRing(instance: String, channelId: Long): Boolean =
    entries.containsKey(RingKey(instance, channelId))

  @Synchronized
  fun clearAll() {
    entries.clear()
    lastShown = null
    taken.clear()
  }

  // Null for an intent that is not a call button, or not one of ours. A ring
  // that is over still passes its Accept on: the webview then opens the
  // conversation and joins nothing.
  @Synchronized
  fun read(action: String?, channelId: Long?, token: String?, throughActivity: Boolean): CallEvent? =
    when (action) {
      CallActions.MUTE -> inCall(CallEvent.MUTE, throughActivity)
      CallActions.UNMUTE -> inCall(CallEvent.UNMUTE, throughActivity)
      CallActions.LEAVE -> inCall(CallEvent.LEAVE, throughActivity)
      CallActions.DECLINE ->
        if (throughActivity || channelId == null) null else CallEvent(CallEvent.DECLINE, channelId)
      CallActions.ACCEPT -> ofLastRing(CallEvent.ACCEPT, channelId, token, throughActivity)
      CallActions.OPEN -> ofLastRing(CallEvent.OPEN, channelId, token, throughActivity)
      else -> null
    }

  private fun inCall(kind: String, throughActivity: Boolean): CallEvent? =
    if (throughActivity) null else CallEvent(kind, null)

  private fun ofLastRing(
    kind: String,
    channelId: Long?,
    token: String?,
    throughActivity: Boolean,
  ): CallEvent? {
    val shown = lastShown ?: return null
    if (!throughActivity || channelId == null || token == null) return null
    if (token != shown.token || channelId != shown.channelId) return null
    if (!taken.add(kind)) return null
    return CallEvent(kind, channelId)
  }
}
