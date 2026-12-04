package com.owncord.client

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.StatFs
import android.os.SystemClock
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File

// The rules for a shared file's name, apart from the plugin so a JVM test can
// check them.
object SharedName {
  // File systems stop at 255 bytes; UTF-8 names (CJK, emoji) take up to 4 per character.
  const val MAX_NAME_BYTES = 200
  private const val FALLBACK = "shared"

  // A file name from what the sending app called it: its last path segment,
  // without control or reserved characters or leading dots, with `ext` added
  // when it has none (a gallery often names a photo "1000012345").
  fun of(displayName: String?, ext: String?, index: Int): String {
    val last = (displayName ?: "").substringAfterLast('/').substringAfterLast('\\')
    val cleaned = last.filter { !it.isISOControl() && it !in "<>:\"|?*" }
      .trim().trimStart('.').trimEnd('.', ' ')
    val base = cleaned.ifEmpty { if (index == 0) FALLBACK else "$FALLBACK-${index + 1}" }
    val withExt = if (!ext.isNullOrEmpty() && !base.contains('.')) "$base.$ext" else base
    if (utf8Bytes(withExt) <= MAX_NAME_BYTES) return withExt
    val dot = withExt.lastIndexOf('.')
    val tail = if (dot > 0 && withExt.length - dot <= 16) withExt.substring(dot) else ""
    val stem = withExt.substring(0, withExt.length - tail.length)
    val budget = MAX_NAME_BYTES - utf8Bytes(tail)
    var end = 0
    var used = 0
    while (end < stem.length) {
      val next = stem.offsetByCodePoints(end, 1)
      val bytes = utf8Bytes(stem.substring(end, next))
      if (used + bytes > budget) break
      used += bytes
      end = next
    }
    return stem.substring(0, end) + tail
  }

  fun utf8Bytes(text: String): Int = text.toByteArray(Charsets.UTF_8).size

  // The text of a share: EXTRA_TEXT, or the subject when the app sent only that.
  fun text(text: CharSequence?, subject: String?): String {
    val body = text?.toString()?.trim().orEmpty()
    return body.ifEmpty { subject?.trim().orEmpty() }
  }
}

// Which shared addresses the plugin reads, apart from the plugin so a JVM test
// can check it: content another app lends, never a file:// address (it would
// name this app's private files) and never one of this app's own providers,
// which this app may always read whoever sent the address. From Android 15
// the platform also refuses a share whose sender cannot read the address
// itself (requireContentUriPermissionFromCaller on MainActivity).
object SharedUriFilter {
  fun accepts(scheme: String?, authority: String?, ownAuthorities: Set<String>): Boolean {
    if (scheme != "content" || authority == null) return false
    // An address for another Android user is written "<user>@<authority>".
    val provider = authority.substringAfterLast('@').lowercase()
    return provider.isNotEmpty() && provider !in ownAuthorities
  }

  // The authorities a provider entry lists, ';'-separated, in the form
  // `accepts` compares.
  fun authoritiesOf(listed: String?): List<String> =
    listed.orEmpty().split(';').map { it.trim().lowercase() }.filter { it.isNotEmpty() }
}

// Shares from other apps ("Share" > OwnCord). Android lends the shared
// content:// URIs only while this activity lives, so each file is copied into
// the cache `incoming/` folder at once; the webview takes the share
// (take_shared in share_in.rs), shows the "Send to" sheet and reads the files
// through the host's staged-file door. While a copy runs, takeShare says so
// and the webview asks again shortly. One share at a time: a new one
// replaces the last, and a share nobody took within ten minutes is dropped.
// A share whose copy is done is also announced (`share`), for a page that is
// on screen already (split screen) and so never comes back into view.
@TauriPlugin
class ShareInPlugin internal constructor(
  private val activity: Activity,
  worker: RetirableWorker,
) : Plugin(activity) {
  // The one Tauri calls; a test passes its own worker to the other.
  constructor(activity: Activity) : this(activity, RetirableWorker())

  // Retired when the activity ends; a new activity gets a new one (onShown).
  @Volatile private var io: RetirableWorker = worker

  // Copy work holds this, not the activity, so a queued copy cannot keep a
  // retired screen alive.
  private val appContext = activity.applicationContext
  private val lock = Any()
  private val main = Handler(Looper.getMainLooper())
  private var generation = 0
  private var ready: JSObject? = null
  private var readyAt = 0L
  // A share whose files are still being copied: the webview asks again shortly.
  private var copying = false
  // This app's own content providers, whose addresses a share never names.
  private val ownAuthorities: Set<String> by lazy { ownProviderAuthorities() }

  override fun load(webView: WebView) {
    super.load(webView)
    HostScreen.follow { shown, _ -> onShown(shown) }
    // Reopening the app from Recents, or coming back to it after Android
    // ended the process, replays the intent that started it.
    val intent = activity.intent
    if (LaunchIntent.isNew(intent, HostScreen.restored(activity as? AppCompatActivity)) && receive(intent!!)) {
      // Taken: a reload of the webview must not offer the same share again.
      activity.intent = Intent(Intent.ACTION_MAIN)
    } else {
      // An earlier run's share nobody sent stays out of the cache.
      io.execute { File(appContext.cacheDir, INCOMING_DIR).deleteRecursively() }
    }
  }

  // A configuration change rebuilds the activity at once and keeps its
  // grants to the shared files: the share and its copy carry on, and the
  // reloaded page takes it. Any other end drops them.
  override fun onDestroy(activity: AppCompatActivity) {
    if (activity.isChangingConfigurations || HostScreen.superseded(activity)) return
    synchronized(lock) {
      generation += 1
      ready = null
      copying = false
    }
    io.retire()
  }

  // A new activity: work is taken again, and a share it was started with
  // (the last one had ended) is received as at load.
  internal fun onShown(shown: AppCompatActivity) {
    if (io.isRetired) io = RetirableWorker()
    val intent = shown.intent
    if (LaunchIntent.isNew(intent, HostScreen.restored(shown)) && receive(intent!!)) {
      shown.intent = Intent(Intent.ACTION_MAIN)
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    receive(intent)
  }

  // True when `intent` was a share.
  private fun receive(intent: Intent): Boolean {
    if (io.isRetired) return false
    val action = intent.action
    if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return false
    val all = sharedUris(intent, action)
    val uris = all.take(MAX_FILES)
    val dropped = all.size - uris.size
    val text = SharedName.text(
      intent.getCharSequenceExtra(Intent.EXTRA_TEXT),
      intent.getStringExtra(Intent.EXTRA_SUBJECT),
    )
    if (uris.isEmpty() && text.isEmpty()) return false
    val gen = synchronized(lock) {
      generation += 1
      ready = null
      copying = true
      generation
    }
    val accepted = io.execute(onCancelled = { endCopy(gen) }) {
      val share = try {
        copyShare(gen, uris, text, dropped)
      } catch (e: Exception) {
        NativeLog.info("share: not copied: ${e.javaClass.simpleName}")
        null
      }
      synchronized(lock) {
        if (gen != generation) return@execute
        copying = false
        if (share == null) return@execute
        ready = share
        readyAt = SystemClock.elapsedRealtime()
      }
      // The plugin's listeners are the main thread's.
      main.post { trigger(SHARE_EVENT, JSObject()) }
      // Only this share's folder and the one before it (whose files a chat
      // may still be reading) stay.
      File(appContext.cacheDir, INCOMING_DIR).listFiles()?.forEach { old ->
        val n = old.name.toIntOrNull()
        if (n == null || n < gen - 1) old.deleteRecursively()
      }
    }
    if (!accepted) {
      endCopy(gen)
      return false
    }
    return true
  }

  // Marks the copy for `gen` as over, unless a newer share has replaced it.
  private fun endCopy(gen: Int) {
    synchronized(lock) { if (gen == generation) copying = false }
  }

  @Suppress("DEPRECATION")
  private fun sharedUris(intent: Intent, action: String): List<Uri> {
    val found = if (action == Intent.ACTION_SEND_MULTIPLE) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
      } else {
        intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
      }?.toList().orEmpty()
    } else {
      val one = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
      } else {
        intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
      }
      listOfNotNull(one)
    }
    return found.filter { SharedUriFilter.accepts(it.scheme, it.authority, ownAuthorities) }
  }

  @Suppress("DEPRECATION")
  private fun ownProviderAuthorities(): Set<String> {
    val name = appContext.packageName
    val providers = try {
      appContext.packageManager.getPackageInfo(name, PackageManager.GET_PROVIDERS).providers
    } catch (e: PackageManager.NameNotFoundException) {
      null
    }
    val listed = providers.orEmpty().flatMap { SharedUriFilter.authoritiesOf(it.authority) }
    // The file provider is named even if the package lookup came back empty.
    return (listed + SharedUriFilter.authoritiesOf("$name.fileprovider")).toSet()
  }

  // `dropped`: the files past MAX_FILES, left out of the share; the page
  // says how many.
  private fun copyShare(gen: Int, uris: List<Uri>, text: String, dropped: Int): JSObject {
    val dir = File(File(appContext.cacheDir, INCOMING_DIR), gen.toString())
    dir.deleteRecursively()
    val files = JSArray()
    val oversized = JSArray()
    var noSpace = 0
    val resolver = appContext.contentResolver
    uris.forEachIndexed { index, uri ->
      // A newer share replaced this one: stop copying.
      if (synchronized(lock) { gen != generation }) return@forEachIndexed
      var displayName: String? = null
      var size = -1L
      resolver.query(uri, null, null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
          val nameCol = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
          val sizeCol = cursor.getColumnIndex(OpenableColumns.SIZE)
          if (nameCol >= 0 && !cursor.isNull(nameCol)) displayName = cursor.getString(nameCol)
          if (sizeCol >= 0 && !cursor.isNull(sizeCol)) size = cursor.getLong(sizeCol)
        }
      }
      val ext = resolver.getType(uri)?.let { MimeTypeMap.getSingleton().getExtensionFromMimeType(it) }
      val name = SharedName.of(displayName ?: uri.lastPathSegment, ext, index)
      if (size > MAX_COPY_BYTES) {
        oversized.put(JSObject().apply {
          put("name", name)
          put("size", size)
        })
        return@forEachIndexed
      }
      if (size > 0 && !roomFor(size)) {
        noSpace += 1
        return@forEachIndexed
      }
      // One folder per file, so two files of the same name both arrive.
      val target = File(File(dir, index.toString()), name)
      try {
        target.parentFile?.mkdirs()
        val input = resolver.openInputStream(uri) ?: return@forEachIndexed
        val copied = input.use { source -> target.outputStream().use { copyCapped(source, it, ::roomFor) } }
        if (copied == COPY_LOW_SPACE) {
          target.delete()
          noSpace += 1
          return@forEachIndexed
        }
        if (copied == COPY_OVERSIZED) {
          target.delete()
          oversized.put(JSObject().apply {
            put("name", name)
            put("size", MAX_COPY_BYTES + 1)
          })
          return@forEachIndexed
        }
        files.put(target.absolutePath)
      } catch (e: Exception) {
        target.delete()
        NativeLog.info("share: a file was not copied: ${e.javaClass.simpleName}")
      }
    }
    return JSObject().apply {
      put("text", text)
      put("files", files)
      put("oversized", oversized)
      put("dropped", dropped)
      put("noSpace", noSpace)
    }
  }

  // True while `more` bytes still leave MIN_FREE_BYTES free in the cache, or
  // when the free space cannot be read (the copy then fails on its own).
  private fun roomFor(more: Long): Boolean {
    val free = try {
      appContext.cacheDir.mkdirs()
      StatFs(appContext.cacheDir.absolutePath).availableBytes
    } catch (_: Exception) {
      return true
    }
    return free - more >= MIN_FREE_BYTES
  }

  @Command
  fun takeShare(invoke: Invoke) {
    val share = synchronized(lock) {
      val taken = ready
      ready = null
      if (taken != null && SystemClock.elapsedRealtime() - readyAt > KEEP_MS) null else taken
    }
    val pending = synchronized(lock) { copying }
    invoke.resolve(
      JSObject().apply {
        if (share != null) put("share", share)
        put("copying", pending)
      },
    )
  }

  companion object {
    // Shared with share_in.rs, which reads only files in this folder.
    const val INCOMING_DIR = "incoming"
    // The composer takes ten attachments.
    const val MAX_FILES = 10
    private const val SHARE_EVENT = "share"
    // The host reads no larger file (file_transfer.rs).
    private const val MAX_COPY_BYTES = 1024L * 1024L * 1024L
    private const val KEEP_MS = 10L * 60L * 1000L
    // Free cache space a share always leaves, so the phone and the app's own
    // files are never starved by a copy.
    internal const val MIN_FREE_BYTES = 64L * 1024L * 1024L
    private const val SPACE_CHECK_STEP = 1024L * 1024L
    internal const val COPY_OVERSIZED = -1L
    internal const val COPY_LOW_SPACE = -2L

    // Bytes copied; COPY_OVERSIZED once the source runs past MAX_COPY_BYTES (a
    // provider that reported no size), COPY_LOW_SPACE once `roomFor` says the
    // next mebibyte would eat into MIN_FREE_BYTES.
    internal fun copyCapped(
      source: java.io.InputStream,
      sink: java.io.OutputStream,
      roomFor: (Long) -> Boolean,
    ): Long {
      val buffer = ByteArray(64 * 1024)
      var total = 0L
      var nextCheck = 0L
      while (true) {
        val read = source.read(buffer)
        if (read < 0) return total
        if (total + read > nextCheck) {
          if (!roomFor(SPACE_CHECK_STEP)) return COPY_LOW_SPACE
          nextCheck = total + SPACE_CHECK_STEP
        }
        total += read
        if (total > MAX_COPY_BYTES) return COPY_OVERSIZED
        sink.write(buffer, 0, read)
      }
    }
  }
}
