package com.owncord.client

import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import com.fasterxml.jackson.core.JsonParser
import com.fasterxml.jackson.databind.DeserializationContext
import com.fasterxml.jackson.databind.JsonDeserializer
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.module.SimpleModule
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONObject

// An invoke whose answers a test can read: each is (resolved?, payload). A
// resolve with no value (`invoke.resolve()`) reads as an empty payload, and
// `raw` keeps each answer as it was sent.
class RecordedInvoke(args: String = "{}") {
  private val answered = CountDownLatch(1)
  val answers = CopyOnWriteArrayList<Pair<Boolean, JSONObject>>()
  val raw = CopyOnWriteArrayList<String>()

  val invoke = Invoke(1L, "test", RESOLVE, REJECT, { callback, data ->
    raw.add(data)
    answers.add(Pair(callback == RESOLVE, if (data == "null") JSONObject() else JSONObject(data)))
    answered.countDown()
  }, args, ObjectMapper())

  fun awaitAnswer(): Pair<Boolean, JSONObject> {
    check(answered.await(5, TimeUnit.SECONDS)) { "no answer" }
    return answers.first()
  }

  private companion object {
    const val RESOLVE = 10L
    const val REJECT = 20L
  }
}

// A page listening to one of a plugin's events: each payload the plugin
// sends it, in order. Registered the way the page does, through
// registerListener with a channel.
class RecordedListener(plugin: Plugin, event: String) {
  val events = CopyOnWriteArrayList<JSONObject>()

  init {
    val mapper = ObjectMapper()
    val channels = object : JsonDeserializer<Channel>() {
      override fun deserialize(parser: JsonParser, context: DeserializationContext): Channel {
        val id = parser.valueAsString.removePrefix("__CHANNEL__:").toLong()
        return Channel(id, { data -> events.add(JSONObject(data)) }, mapper)
      }
    }
    mapper.registerModule(SimpleModule().addDeserializer(Channel::class.java, channels))
    val args = JSONObject().put("event", event).put("handler", "__CHANNEL__:7").toString()
    plugin.registerListener(Invoke(2L, "registerListener", 10L, 20L, { _, _ -> }, args, mapper))
  }
}
