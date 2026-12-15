package com.owncord.client

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import org.json.JSONObject

// What the app keeps per server it registered for push: the notification's
// text (the page hands it over in its own language) and its id. Kept in a
// private preferences file, since a push can arrive with no page running.
object PushStore {
  private const val FILE = "owncord_push"
  private const val TITLE = "title:"
  private const val BODY = "body:"
  private const val ID = "id:"
  private const val RING = "ring:"
  private const val TAP = "tap:"
  private val random = java.security.SecureRandom()

  private fun prefs(context: Context): SharedPreferences =
    context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

  // save, forget and tapTokenForNotice read and then write one registration's
  // keys; a push arrives on its own thread while the page registers on
  // another, so the three hold this object's lock.

  // False when every notification id is taken: nothing could be shown, so
  // the registration must not go ahead and claim push is on.
  @Synchronized
  fun save(context: Context, instance: String, title: String, body: String): Boolean {
    val prefs = prefs(context)
    val id = PushSlots.idFor(instance, ids(prefs)) ?: return false
    // A notice already shown keeps working after a register again.
    val tap = prefs.getString(TAP + instance, null) ?: newTapToken()
    prefs.edit()
      .putString(TITLE + instance, title)
      .putString(BODY + instance, body)
      .putInt(ID + instance, id)
      .putString(TAP + instance, tap)
      .apply()
    return true
  }

  private fun newTapToken(): String {
    val bytes = ByteArray(16).also { random.nextBytes(it) }
    return bytes.joinToString("") { "%02x".format(it) }
  }

  // The secret a tap on this registration's notification carries. The
  // activity is exported, so a tap is believed only with it.
  fun tapToken(context: Context, instance: String): String? =
    prefs(context).getString(TAP + instance, null)

  // The tap secret for a notification about to be shown. A registration
  // saved before taps carried one has none until the page registers again,
  // so one is made now; without it every tap on that notice is ignored. Only
  // for a server this phone still registers for (it has a notification id).
  @Synchronized
  fun tapTokenForNotice(context: Context, instance: String): String? {
    val prefs = prefs(context)
    prefs.getString(TAP + instance, null)?.let { return it }
    if (!prefs.contains(ID + instance)) return null
    val tap = newTapToken()
    // Written through before the notice exists, so a tap after the process
    // ends still finds it.
    if (!prefs.edit().putString(TAP + instance, tap).commit()) return null
    return tap
  }

  fun isOwnTap(context: Context, instance: String, token: String?): Boolean {
    val own = tapToken(context, instance)
    return own != null && token == own
  }

  @Synchronized
  fun forget(context: Context, instance: String) {
    prefs(context).edit()
      .remove(TITLE + instance)
      .remove(BODY + instance)
      .remove(ID + instance)
      .remove(RING + instance)
      .remove(TAP + instance)
      .apply()
  }

  // What a ring from push shows for this server: its words, and quiet while
  // the ring sound is off in the app. Which DM rings comes with each push.
  fun saveRing(context: Context, instance: String, ring: ShowRingArgs) {
    val json = JSONObject()
      .put("title", ring.title)
      .put("text", ring.text)
      .put("accept", ring.acceptLabel)
      .put("decline", ring.declineLabel)
      .put("channelName", ring.channelName)
      .put("channelDescription", ring.channelDescription)
      .put("quiet", ring.quiet)
    prefs(context).edit().putString(RING + instance, json.toString()).apply()
  }

  fun ring(context: Context, instance: String): ShowRingArgs? {
    val raw = prefs(context).getString(RING + instance, null) ?: return null
    return try {
      val json = JSONObject(raw)
      ShowRingArgs().apply {
        title = json.getString("title")
        text = json.getString("text")
        acceptLabel = json.getString("accept")
        declineLabel = json.getString("decline")
        channelName = json.getString("channelName")
        channelDescription = json.getString("channelDescription")
        quiet = json.getBoolean("quiet")
      }
    } catch (_: org.json.JSONException) {
      null
    }
  }

  fun title(context: Context, instance: String): String? = prefs(context).getString(TITLE + instance, null)

  fun body(context: Context, instance: String): String? = prefs(context).getString(BODY + instance, null)

  fun id(context: Context, instance: String): Int? = ids(prefs(context))[instance]

  // Every registration kept for one server (each account on it has its own),
  // half-saved ones included, so removing the server leaves none behind.
  fun instancesForHost(context: Context, host: String): List<String> =
    PushHosts.instances(prefs(context).all.keys, host)

  private fun ids(prefs: SharedPreferences): Map<String, Int> =
    prefs.all.entries
      .filter { it.key.startsWith(ID) && it.value is Int }
      .associate { it.key.removePrefix(ID) to it.value as Int }
}

// Which saved registrations belong to a server. An instance is
// "<host>#<user id>"; the keys are the store's, each a prefix and an instance.
// Hosts compare as the page's normalizeHostForCertCompare does (lowercase, no
// brackets, no default ":443"), so the server a page names in another
// spelling still finds the registrations saved under the first.
object PushHosts {
  private val PREFIXES = listOf("title:", "body:", "id:", "ring:", "tap:")

  fun instances(keys: Collection<String>, host: String): List<String> {
    val wanted = sameHost(host)
    if (wanted.isEmpty()) return emptyList()
    val found = LinkedHashSet<String>()
    for (key in keys) {
      val prefix = PREFIXES.firstOrNull { key.startsWith(it) } ?: continue
      val instance = key.removePrefix(prefix)
      val hash = instance.lastIndexOf('#')
      if (hash <= 0 || hash == instance.length - 1) continue
      if (sameHost(instance.substring(0, hash)) == wanted) found.add(instance)
    }
    return found.toList()
  }

  // Mirrors hostNormalize.ts's bareHostWithoutDefaultPort: a ":443" is the
  // default port unless it is the last hextet of a bare IPv6 literal.
  fun sameHost(host: String): String {
    var stripped = host
    if (host.endsWith(":443")) {
      val rest = host.dropLast(":443".length)
      if (!rest.contains(':') || rest.endsWith("]")) stripped = rest
    }
    if (stripped.length >= 2 && stripped.startsWith("[") && stripped.endsWith("]")) {
      stripped = stripped.substring(1, stripped.length - 1)
    }
    return stripped.lowercase(java.util.Locale.ROOT)
  }
}

// The "new messages" notification a push shows while the app is closed or in
// the background: one per server, replaced by the next rather than stacked,
// and a tap opens the app on that server (the push carries no channel: the
// page opens the server where it last was). While the app
// is on screen, signed in to that server, the page shows messages itself, so
// a push then shows nothing; another server's push still shows.
object PushAlerts {
  // The channel the page's own message notifications use
  // (android_notifications.rs), so one switch in Android's settings covers both.
  private const val CHANNEL = "messages"
  const val EXTRA_INSTANCE = "com.owncord.client.PUSH_INSTANCE"
  const val ACTION_OPEN = "com.owncord.client.PUSH_OPEN"
  const val EXTRA_TAP = "com.owncord.client.PUSH_TAP"

  fun onMessage(context: Context, instance: String, content: String) {
    val kind = PushPayload.kindOf(content)
    if (kind == PushPayload.RING || kind == PushPayload.RING_END) {
      PushRing.onMessage(context, instance, kind, content)
      return
    }
    if (kind == PushPayload.ATTENTION) {
      PushAttention.onMessage(context, instance)
      return
    }
    if (kind == PushPayload.JOIN_ALARM) {
      PushJoinAlarm.onMessage(context, instance)
      return
    }
    if (kind != PushPayload.ACTIVITY) return
    if (PushOnPage.of(appOnScreen(), PushHub.live, instance)) return
    val id = PushStore.id(context, instance) ?: return
    val title = PushStore.title(context, instance) ?: return
    val body = PushStore.body(context, instance).orEmpty()
    val manager = context.getSystemService(NotificationManager::class.java)
    ensureChannel(manager, context.applicationInfo.loadLabel(context.packageManager).toString())
    val notification = Notification.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.ic_message_notification)
      .setContentTitle(title)
      .setContentText(body)
      .setCategory(Notification.CATEGORY_MESSAGE)
      .setGroup("owncord:$instance")
      .setVisibility(Notification.VISIBILITY_PRIVATE)
      .setAutoCancel(true)
      .setContentIntent(open(context, instance, id))
      .build()
    manager.notify(id, notification)
  }

  fun clear(context: Context, instance: String) {
    val id = PushStore.id(context, instance) ?: return
    context.getSystemService(NotificationManager::class.java).cancel(id)
  }

  fun appOnScreen(): Boolean =
    ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)

  // Made only when the page has not made it yet; the page names it later in
  // the app's language. Android keeps what the user changed on a channel.
  private fun ensureChannel(manager: NotificationManager, fallbackName: String) {
    if (manager.getNotificationChannel(CHANNEL) != null) return
    val channel = NotificationChannel(CHANNEL, fallbackName, NotificationManager.IMPORTANCE_HIGH).apply {
      lockscreenVisibility = Notification.VISIBILITY_PRIVATE
      enableVibration(true)
    }
    manager.createNotificationChannel(channel)
  }

  fun open(context: Context, instance: String, id: Int): PendingIntent {
    val intent = Intent(ACTION_OPEN)
      .setClass(context, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      .putExtra(EXTRA_INSTANCE, instance)
      .putExtra(EXTRA_TAP, PushStore.tapTokenForNotice(context, instance))
    return PendingIntent.getActivity(
      context, id, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
  }
}

// The server telling its owner that something on it needs fixing. The push
// says nothing about what (the admin panel does), so the words are fixed. It
// has its own quiet channel, apart from messages and calls, and is shown even
// with the app open: nothing else in the app carries it. A tap opens the app.
object PushAttention {
  private const val CHANNEL = "attention"
  private const val TITLE = "Your OwnCord server needs attention"
  private const val BODY = "Open the admin panel to see what needs fixing."
  // Clear of the message slots (4200-4299) and the call notifications; the
  // tap's request code is the instance's hash so servers never share one.
  private const val ID = 4300

  fun onMessage(context: Context, instance: String) {
    // A server this phone no longer registers for (removed, signed out) has
    // nothing to tell it.
    if (PushStore.id(context, instance) == null) return
    val manager = context.getSystemService(NotificationManager::class.java)
    if (manager.getNotificationChannel(CHANNEL) == null) {
      val channel = NotificationChannel(CHANNEL, "Server attention", NotificationManager.IMPORTANCE_LOW).apply {
        lockscreenVisibility = Notification.VISIBILITY_PRIVATE
      }
      manager.createNotificationChannel(channel)
    }
    val notification = Notification.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.ic_message_notification)
      .setContentTitle(TITLE)
      .setContentText(BODY)
      .setCategory(Notification.CATEGORY_STATUS)
      .setVisibility(Notification.VISIBILITY_PRIVATE)
      .setAutoCancel(true)
      .setContentIntent(PushAlerts.open(context, instance, instance.hashCode()))
      .build()
    // One per server, replaced by the next rather than stacked.
    manager.notify(instance, ID, notification)
  }

  // Only when the server's registration goes: opening the app leaves it up.
  fun clear(context: Context, instance: String) {
    context.getSystemService(NotificationManager::class.java).cancel(instance, ID)
  }
}

// The server telling its staff that many new members joined at once (the join
// alarm). The push names nobody, so the words are fixed. It has its own
// channel and is shown only while the page is not on screen for that server:
// there the page's own banner carries it. A tap opens the app.
object PushJoinAlarm {
  private const val CHANNEL = "join_alarm"
  private const val TITLE = "Many new members joined"
  private const val BODY = "Open the app to review them or lock the server down."
  // Beside the attention notice, one per server (tagged with the instance).
  private const val ID = 4301

  fun onMessage(context: Context, instance: String) {
    if (PushStore.id(context, instance) == null) return
    if (PushOnPage.of(PushAlerts.appOnScreen(), PushHub.live, instance)) return
    val manager = context.getSystemService(NotificationManager::class.java)
    if (manager.getNotificationChannel(CHANNEL) == null) {
      val channel = NotificationChannel(CHANNEL, "Join alarm", NotificationManager.IMPORTANCE_DEFAULT).apply {
        lockscreenVisibility = Notification.VISIBILITY_PRIVATE
      }
      manager.createNotificationChannel(channel)
    }
    val notification = Notification.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.ic_message_notification)
      .setContentTitle(TITLE)
      .setContentText(BODY)
      .setCategory(Notification.CATEGORY_STATUS)
      .setVisibility(Notification.VISIBILITY_PRIVATE)
      .setAutoCancel(true)
      .setContentIntent(PushAlerts.open(context, instance, requestCode(instance)))
      .build()
    manager.notify(instance, ID, notification)
  }

  fun clear(context: Context, instance: String) {
    context.getSystemService(NotificationManager::class.java).cancel(instance, ID)
  }

  // The tap's request code, hashed from a kind-prefixed key rather than the
  // bare instance (the attention notice's), so the two kinds do not share it.
  fun requestCode(instance: String): Int = "join_alarm:$instance".hashCode()
}

// A DM call's ring from push, shown with no page running: the same incoming
// call notification the page shows (CallRing), with the words the page left
// at registration. Its Accept and tap open the app, which joins once signed in
// to that server; its Decline only takes it down, since no page is there to
// tell the server.
object PushRing {
  // As long as the page's own ring; the server remembers the ring past it.
  private const val TIMEOUT_MS = 30_000L

  fun onMessage(context: Context, instance: String, kind: String, content: String) {
    // A process the push just started: the ring an earlier one put up.
    CallRingState.restore(context)
    val channelId = PushPayload.channelOf(content)
    val buttons = CallRingState.buttons
    val owner = CallRingState.pushOwner
    val upHere = channelId != null && buttons.isUp(channelId) && CallRing.isUp(context)
    // The page's own ring is for the server it is signed in to, which a push
    // may or may not come from: a push leaves it to the page.
    val alreadyUp = upHere && (owner == null || owner == instance)
    val onPage = PushOnPage.of(PushAlerts.appOnScreen(), PushHub.live, instance)
    when (PushRingRule.step(kind, channelId, onPage, alreadyUp)) {
      PushRingRule.Step.RING -> if (channelId != null) ring(context, instance, channelId)
      PushRingRule.Step.END ->
        if (channelId != null && owner == instance && buttons.ringDown(channelId)) CallRing.cancel(context)
      PushRingRule.Step.NONE -> {}
    }
  }

  private fun ring(context: Context, instance: String, channelId: Long) {
    val args = PushStore.ring(context, instance) ?: return
    args.channelId = channelId
    args.timeoutMs = TIMEOUT_MS
    try {
      val channel = CallRing.channel(context, args)
      if (!CallRing.shows(context, channel)) return
      CallRing.post(context, args, channel, CallRingState.buttons.ringUp(channelId), instance)
      CallRingState.pushOwner = instance
      NativeLog.info(ExitInfo.callRingShown(args.quiet))
    } catch (e: Exception) {
      NativeLog.warn("push ring not shown: ${e.javaClass.simpleName}")
    }
  }
}

// Which server a tap on a push notification is for, or null for an intent
// that is no such tap.
object PushOpen {
  fun instanceOf(action: String?, instance: String?): String? =
    if (action == PushAlerts.ACTION_OPEN && !instance.isNullOrEmpty()) instance else null
}
