package com.owncord.client

import android.content.Context
import androidx.appcompat.app.AppCompatActivity
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner

// The secret store over a key a test holds: the JVM has no Android Keystore.
@RunWith(RobolectricTestRunner::class)
class SecretsPluginTest {
  private val activity = Robolectric.buildActivity(AppCompatActivity::class.java).get()

  // A key store that can lose its key, as a Keystore can after a restore to
  // another phone or a cleared lock screen.
  private class HeldKeys : SecretKeys {
    var key: SecretKey? = null
    var made = 0
    // How a look for a held-back key answers: proven gone, unknown, or failing.
    var withoutKey: () -> KeyLookup = { KeyLookup.Missing }

    override fun lookup(): KeyLookup = key?.let { KeyLookup.Found(it) } ?: withoutKey()

    override fun create(): SecretKey {
      made++
      return KeyGenerator.getInstance("AES").apply { init(256) }.generateKey().also { key = it }
    }
  }

  private val keys = HeldKeys()
  private val plugin = SecretsPlugin(activity, keys)

  private fun args(account: String?, secret: String? = null): String {
    val json = JSONObject()
    if (account != null) json.put("account", account)
    if (secret != null) json.put("secret", secret)
    return json.toString()
  }

  private fun set(account: String?, secret: String?): Pair<Boolean, JSONObject> {
    val call = RecordedInvoke(args(account, secret))
    plugin.secretSet(call.invoke)
    return call.awaitAnswer()
  }

  private fun get(account: String): Pair<Boolean, JSONObject> {
    val call = RecordedInvoke(args(account))
    plugin.secretGet(call.invoke)
    return call.awaitAnswer()
  }

  private fun delete(account: String): Pair<Boolean, JSONObject> {
    val call = RecordedInvoke(args(account))
    plugin.secretDelete(call.invoke)
    return call.awaitAnswer()
  }

  private fun stored() =
    activity.applicationContext.getSharedPreferences("owncord_secrets", Context.MODE_PRIVATE)

  @Test
  fun nothingStoredReadsAsEmptyAndMakesNoKey() {
    val (resolved, payload) = get("login:chat.example")
    assertTrue(resolved)
    assertFalse(payload.has("value"))
    assertEquals(0, keys.made)
    assertNull(keys.key)
  }

  // A sealed value whose key is gone is unreadable, never "nothing stored":
  // reading it as empty would let the app make and save a new identity over
  // the one the user still has on the server.
  @Test
  fun aStoredSecretWhoseKeyIsGoneIsRefused() {
    assertTrue(set("identity:chat.example", "private key").first)
    keys.key = null

    val (resolved, payload) = get("identity:chat.example")
    assertFalse(resolved)
    assertEquals(SecretsPlugin.KEY_MISSING, payload.getString("message"))
    assertEquals(1, keys.made)
    assertTrue(stored().contains("identity:chat.example"))
  }

  // A new key made after the old one was lost (another account saved since)
  // cannot open what the old one sealed: that says so too, and the value stays
  // until the app writes over it.
  @Test
  fun aStoredSecretSealedUnderAnEarlierKeyIsRefusedAsAMismatch() {
    assertTrue(set("identity:chat.example", "private key").first)
    keys.key = null
    assertTrue(set("login:chat.example", "token").first)

    val (resolved, payload) = get("identity:chat.example")
    assertFalse(resolved)
    assertEquals(SecretsPlugin.KEY_MISMATCH, payload.getString("message"))
    assertEquals(2, keys.made)
    assertTrue(stored().contains("identity:chat.example"))

    assertTrue(set("identity:chat.example", "new private key").first)
    assertEquals("new private key", get("identity:chat.example").second.getString("value"))
  }

  // Anything else that stops a read is not a lost key, so nothing may write
  // over the value on its account.
  @Test
  fun aDamagedValueIsNotReportedAsALostKey() {
    assertTrue(set("identity:chat.example", "private key").first)
    stored().edit().putString("identity:chat.example", "not sealed").commit()

    val (resolved, payload) = get("identity:chat.example")
    assertFalse(resolved)
    assertEquals("secret did not open", payload.getString("message"))
  }

  // A Keystore that fails, or cannot prove the key is gone, is not a lost key:
  // the read fails as any other, and no new key replaces one that may be fine.
  @Test
  fun aKeystoreThatFailsOrCannotTellIsNotALostKey() {
    assertTrue(set("identity:chat.example", "private key").first)
    val held = keys.key
    keys.key = null
    val lookups = listOf<() -> KeyLookup>(
      { throw java.security.KeyStoreException("system busy") },
      { KeyLookup.Unknown },
    )
    for (lookup in lookups) {
      keys.withoutKey = lookup
      val (resolved, payload) = get("identity:chat.example")
      assertFalse(resolved)
      assertEquals("secret did not open", payload.getString("message"))

      val (saved, answer) = set("login:chat.example", "token")
      assertFalse(saved)
      assertEquals("secret was not saved", answer.getString("message"))
      assertEquals(1, keys.made)
    }

    keys.key = held
    assertEquals("private key", get("identity:chat.example").second.getString("value"))
  }

  // With nothing stored, a key that cannot be found may be made: nothing
  // sealed can be lost by it.
  @Test
  fun aFirstSaveMakesAKeyEvenWhenTheLookCannotTell() {
    keys.withoutKey = { KeyLookup.Unknown }
    assertTrue(set("login:chat.example", "token").first)
    assertEquals(1, keys.made)
    assertEquals("token", get("login:chat.example").second.getString("value"))
  }

  @Test
  fun aSetWithoutAnAccountOrASecretIsRefused() {
    for ((account, secret) in listOf(null to "s", "" to "s", "login:chat.example" to null)) {
      val (resolved, payload) = set(account, secret)
      assertFalse(resolved)
      assertEquals("account and secret are required", payload.getString("message"))
    }
    assertEquals(0, keys.made)
    assertTrue(stored().all.isEmpty())
  }

  @Test
  fun aSavedSecretReadsBack() {
    assertTrue(set("login:chat.example", "{\"token\":\"t\"}").first)
    assertTrue(set("login:other.example", "second").first)

    val (resolved, payload) = get("login:chat.example")
    assertTrue(resolved)
    assertEquals("{\"token\":\"t\"}", payload.getString("value"))
    assertEquals("second", get("login:other.example").second.getString("value"))
    // One key for every account, made once.
    assertEquals(1, keys.made)
    // Never kept in the clear.
    assertFalse(stored().getString("login:chat.example", "")!!.contains("token"))
  }

  @Test
  fun aSecretMovedToAnotherAccountIsRefusedWithTheSameMismatchAsAReplacedKey() {
    assertTrue(set("identity:a.example", "secret of a").first)
    val sealed = stored().getString("identity:a.example", null)
    stored().edit().putString("identity:b.example", sealed).commit()

    // GCM cannot tell another account's value from another key's, so a moved
    // (or damaged) value reads with the same refusal as a replaced key, even
    // though the key store was not reset. Either way it never opens here.
    val (resolved, payload) = get("identity:b.example")
    assertFalse(resolved)
    assertEquals(SecretsPlugin.KEY_MISMATCH, payload.getString("message"))
    assertEquals("secret of a", get("identity:a.example").second.getString("value"))
  }

  @Test
  fun deleteRemovesASecretAndIsFineWithNone() {
    assertTrue(set("login:chat.example", "s").first)

    assertTrue(delete("login:chat.example").first)
    assertFalse(stored().contains("login:chat.example"))
    assertFalse(get("login:chat.example").second.has("value"))

    assertTrue(delete("login:chat.example").first)
    assertTrue(delete("login:never.example").first)
  }
}
