package com.owncord.client

// Whether the app shows over the lock screen, and turns the screen on: while
// a ring is up, and from an answer to it until that call ends. A full-screen
// ring on a locked phone then shows the app's own ring screen, and the call
// that is answered there stays in view rather than going behind the lock
// screen. A ring that ends unanswered (declined, run out, missed, replaced)
// takes it down at once, and so does an answer whose call never joins.
//
// A call that joins while a ring is up is the ring's answer only once the
// answer is confirmed: until then it holds the screen provisionally, and the
// ring's unanswered end takes it down. A call the user joined with no ring up
// never shows over the lock screen.
//
// Each step is numbered: a timeout started for an earlier step (a ring shown
// again, an answer that already joined) takes nothing down. Apart from
// Android so a JVM test runs it.
class OverLock {
  enum class Phase { NONE, RINGING, JOINED_WHILE_RINGING, ANSWERED, IN_CALL }

  private var step = 0L

  var phase = Phase.NONE
    private set

  val up: Boolean
    get() = phase != Phase.NONE

  // A ring is up (or up again): the number its timeout answers with, or null
  // when an answered call holds the screen already and the ring changes
  // nothing. Rung again after a call joined, it stays provisional.
  @Synchronized
  fun ringUp(): Long? {
    if (phase == Phase.ANSWERED || phase == Phase.IN_CALL) return null
    if (phase != Phase.JOINED_WHILE_RINGING) phase = Phase.RINGING
    return ++step
  }

  // The ring ended unanswered: down, with a call that joined meanwhile.
  // An answered ring's end changes nothing.
  @Synchronized
  fun ringDown() {
    if (phase != Phase.RINGING && phase != Phase.JOINED_WHILE_RINGING) return
    phase = Phase.NONE
    step++
  }

  // Accept was pressed on the ring: the number the wait for its call answers
  // with, or null when there is nothing to wait for (no ring was up, or a
  // call is already joined: `inCall`, or one joined while it rang).
  @Synchronized
  fun answered(inCall: Boolean = false): Long? {
    val joined = phase == Phase.JOINED_WHILE_RINGING || (phase == Phase.RINGING && inCall)
    if (joined) {
      phase = Phase.IN_CALL
      step++
      return null
    }
    if (phase != Phase.RINGING) return null
    phase = Phase.ANSWERED
    return ++step
  }

  // A call began. After an answer it is that answer's call; while a ring is
  // still up it holds the screen only provisionally, until the answer.
  @Synchronized
  fun callJoined() {
    when (phase) {
      Phase.ANSWERED -> phase = Phase.IN_CALL
      Phase.RINGING -> phase = Phase.JOINED_WHILE_RINGING
      else -> return
    }
    step++
  }

  @Synchronized
  fun callEnded() {
    if (phase == Phase.NONE) return
    phase = Phase.NONE
    step++
  }

  // The wait numbered `number` ran out (the ring's time, or an answer's wait
  // for its call): true when it still stood, which is now down.
  @Synchronized
  fun expired(number: Long): Boolean {
    val waiting = phase == Phase.RINGING || phase == Phase.ANSWERED || phase == Phase.JOINED_WHILE_RINGING
    if (number != step || !waiting) return false
    phase = Phase.NONE
    step++
    return true
  }
}
