package com.owncord.client

import android.app.Activity
import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.security.KeyStore
import javax.crypto.AEADBadTagException
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

@InvokeArg
class SecretArgs {
  var account: String = ""
  var secret: String? = null
}

// Where the one key the secrets are sealed under lives: the Android Keystore
// in the app. A JVM test, which has no Keystore, gives its own.
internal interface SecretKeys {
  // The key, or null when there is none (never made, or the Keystore lost it).
  fun existing(): SecretKey?

  fun create(): SecretKey
}

// The app's secret store: one AES-256 key in the Android Keystore, and each
// value sealed under it (SecretSeal) in a private preferences file. Only the
// Rust `secret_store` calls it, from a background thread; the commands run on
// the main thread one at a time, so key creation cannot race.
@TauriPlugin
class SecretsPlugin internal constructor(
  activity: Activity,
  private val keys: SecretKeys,
) : Plugin(activity) {
  // The one Tauri calls; a test passes its own keys to the other.
  constructor(activity: Activity) : this(activity, KeystoreKeys)

  private val prefs =
    activity.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  @Command
  fun secretSet(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(SecretArgs::class.java)
      val secret = args.secret
      if (args.account.isEmpty() || secret == null) {
        invoke.reject("account and secret are required")
        return
      }
      val sealed = SecretSeal.seal(keys.existing() ?: keys.create(), args.account, secret)
      if (prefs.edit().putString(args.account, sealed).commit()) {
        invoke.resolve()
      } else {
        invoke.reject("secret was not saved")
      }
    } catch (error: Exception) {
      invoke.reject("secret was not saved", error)
    }
  }

  @Command
  fun secretGet(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(SecretArgs::class.java)
      val stored = prefs.getString(args.account, null)
      if (stored == null) {
        invoke.resolve(JSObject())
        return
      }
      // A stored value without its key is unreadable, never "nothing stored".
      // Both refusals below mean the value can never be opened again (the
      // Keystore lost the key, or a new key replaced it): the app may then
      // write over it. Any other failure may pass, and is not that.
      val key = keys.existing()
      if (key == null) {
        invoke.reject(KEY_MISSING)
        return
      }
      invoke.resolve(JSObject().apply { put("value", SecretSeal.open(key, args.account, stored)) })
    } catch (error: AEADBadTagException) {
      invoke.reject(KEY_MISMATCH, error)
    } catch (error: Exception) {
      invoke.reject("secret did not open", error)
    }
  }

  @Command
  fun secretDelete(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(SecretArgs::class.java)
      if (!prefs.contains(args.account) || prefs.edit().remove(args.account).commit()) {
        invoke.resolve()
      } else {
        invoke.reject("secret was not removed")
      }
    } catch (error: Exception) {
      invoke.reject("secret was not removed", error)
    }
  }

  internal companion object {
    private const val PREFS = "owncord_secrets"
    // Read by android_secrets.rs: keep the two in step.
    const val KEY_MISSING = "secret key missing"
    const val KEY_MISMATCH = "secret key mismatch"
  }
}

private object KeystoreKeys : SecretKeys {
  private const val KEYSTORE = "AndroidKeyStore"
  private const val KEY_ALIAS = "owncord-secrets"

  override fun existing(): SecretKey? {
    val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
    return (store.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.secretKey
  }

  override fun create(): SecretKey {
    val spec = KeyGenParameterSpec.Builder(
      KEY_ALIAS,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .build()
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
      .apply { init(spec) }
      .generateKey()
  }
}
