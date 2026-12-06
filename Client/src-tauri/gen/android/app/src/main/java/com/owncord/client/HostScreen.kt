package com.owncord.client

import android.content.Intent
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import java.lang.ref.WeakReference
import java.util.concurrent.CopyOnWriteArrayList

// The activity and webview on screen now. Tauri loads each plugin once per
// process, on the first webview, and keeps it when Android builds a new
// activity (a renderer that died, "Don't keep activities", a system change
// the activity does not take in place): wry then builds a new webview into
// the new activity and no plugin is loaded again. A plugin that holds the
// activity, the webview or anything it tore down in onDestroy follows this to
// take the new ones. Main thread only.
object HostScreen {
  fun interface Listener {
    fun onShown(activity: AppCompatActivity, webView: WebView)
  }

  private val listeners = CopyOnWriteArrayList<Listener>()
  private var current = WeakReference<AppCompatActivity>(null)

  // The activity on screen now, if it is still there.
  fun shownNow(): AppCompatActivity? = current.get()

  fun follow(listener: Listener) {
    listeners.addIfAbsent(listener)
  }

  // MainActivity, for each webview wry builds into it.
  fun shown(activity: AppCompatActivity, webView: WebView) {
    current = WeakReference(activity)
    for (listener in listeners) listener.onShown(activity, webView)
  }

  // Whether `activity` was rebuilt from saved state: after a configuration
  // change, or after Android killed the process and the user came back. Its
  // intent is then the one that first started it, already acted on.
  // Whether a newer activity is on screen than `activity`. Android can build
  // the next one before it ends the last (a task brought back while the old
  // one winds down): that late onDestroy must not retire what the new one
  // took over.
  fun superseded(activity: AppCompatActivity): Boolean {
    val now = current.get()
    return now != null && now !== activity
  }

  // Tests only: no activity shown, as in a new process.
  internal fun forgetShown() {
    current = WeakReference(null)
  }

  fun restored(activity: AppCompatActivity?): Boolean = (activity as? MainActivity)?.restored == true
}

// What arrives before the one who takes it is ready. Until open(), offer()
// keeps each item; open() hands them over in the order they came, and later
// offers are refused, since the taker hears of them its own way from then on.
class Handoff<T> {
  private val held = ArrayList<T>()
  private var opened = false

  @Synchronized
  fun offer(item: T): Boolean {
    if (opened) return false
    held.add(item)
    return true
  }

  @Synchronized
  fun open(): List<T> {
    opened = true
    val out = held.toList()
    held.clear()
    return out
  }
}

// Whether the intent an activity started with is new to the app. Reopened
// from Recents, or rebuilt from saved state, the activity gets the intent
// that first started it again: a share or a call button on it was taken then.
object LaunchIntent {
  fun isNew(intent: Intent?, restored: Boolean): Boolean =
    intent != null && isNew(intent.flags, restored)

  fun isNew(flags: Int, restored: Boolean): Boolean =
    !restored && flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0
}

// How often the app rebuilds its screen after the webview's renderer died,
// instead of letting Android end the process. A page that kills its renderer
// as it loads would otherwise rebuild forever: past the budget the crash is
// left to Android, as before.
class RenderGoneBudget(private val max: Int = 3, private val windowMs: Long = 60_000) {
  private val recent = ArrayDeque<Long>()

  @Synchronized
  fun take(nowMs: Long): Boolean {
    while (recent.isNotEmpty() && nowMs - recent.first() >= windowMs) recent.removeFirst()
    if (recent.size >= max) return false
    recent.addLast(nowMs)
    return true
  }
}

// The window insets as CSS variables on the page (--native-inset-*), for the
// System WebView builds that leave env(safe-area-inset-*) at 0 under
// edge-to-edge (before M136). shell.css takes the larger of the two, so a
// WebView that reports its own insets is unchanged.
object InsetCss {
  data class Insets(val top: Int, val right: Int, val bottom: Int, val left: Int)

  private fun css(px: Int, density: Float): String {
    val d = if (density > 0f) density else 1f
    val value = Math.round(px / d * 100f) / 100f
    return if (value == Math.floor(value.toDouble()).toFloat()) "${value.toInt()}px" else "${value}px"
  }

  // The script that sets them; px are device pixels.
  fun script(insets: Insets, density: Float): String {
    val sides = listOf("top" to insets.top, "right" to insets.right, "bottom" to insets.bottom, "left" to insets.left)
    val sets = sides.joinToString("") { (side, px) -> "s.setProperty('--native-inset-$side','${css(px, density)}');" }
    return "(function(){var s=document.documentElement&&document.documentElement.style;if(!s)return;$sets})();"
  }
}
