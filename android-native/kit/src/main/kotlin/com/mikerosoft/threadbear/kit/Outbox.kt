package com.mikerosoft.threadbear.kit

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * A message sent from here that the backend hasn't listed as waiting yet:
 * shown at once. [typed] is the words to keep if the app's ended before the
 * server has answered.
 */
data class LocalSend(val key: Long, val text: String, val commandId: String? = null, val typed: String = "")

/** What's in a reply box: words, with a mark for each photo (InlinePictures), and the photos. */
data class BoxWords<Photo>(val text: String, val photos: List<Photo> = emptyList()) {
    val isEmpty: Boolean get() = photos.isEmpty() && InlinePictures.normalized(text, 0).isBlank()

    /** Both, these first, each from a line of its own, as the iPhone joins two boxes. */
    operator fun plus(below: BoxWords<Photo>): BoxWords<Photo> = BoxWords(
        listOf(this, below).filterNot { it.isEmpty }.joinToString("\n") { InlinePictures.normalized(it.text, it.photos.size) },
        photos + below.photos,
    )
}

/** What to keep of a thread's reply box in case the app's ended: its words, and whether some are of a message that [mayHaveGone]. */
data class KeptReply(val text: String, val mayHaveGone: Boolean = false)

/**
 * Every message on its way from this phone, by thread. The app holds it, not
 * the thread's page, whose own work ends as it closes: a message sent with no
 * connection and then left with Back was never sent, and nothing said so
 * (F-Droid's reviewer, 1 Jan 2027).
 *
 * Not thread-safe: use it from one thread, as [PendingCommands].
 */
class Outbox(
    private val scope: CoroutineScope,
    /** The command's first status the test takes, or null once it's gone or can't be read. */
    private val statusOf: suspend (commandId: String, until: (CommandStatus) -> Boolean) -> CommandStatus?,
) {
    private val _sending = MutableStateFlow<Map<String, List<LocalSend>>>(emptyMap())
    /** By thread: sent, and not yet in the backend's waiting list or the transcript. */
    val sending: StateFlow<Map<String, List<LocalSend>>> = _sending

    /** Every send and watch, so another pairing can end them. */
    private val work = SupervisorJob(scope.coroutineContext[Job])
    private var nextKey = 0L
    /** Commands [send] made, which it follows to their end itself. */
    private val own = HashSet<String>()
    private val followed = HashSet<String>()

    /**
     * Shows [shown] on its way, makes [go] (the send, answering with its
     * command's id) and follows it to its end. [failed] is one that never got
     * there, [refused] one the runner then failed, with its note.
     */
    fun send(
        threadId: String,
        shown: String,
        typed: String = "",
        go: suspend () -> String,
        went: () -> Unit = {},
        failed: (Exception) -> Unit,
        refused: (commandId: String, note: String?) -> Unit,
    ) {
        val key = nextKey++
        _sending.update { it + (threadId to it[threadId].orEmpty() + LocalSend(key, shown, typed = typed)) }
        // Started here and now, so one ended straight away by another pairing still gets to let go of its photos.
        scope.launch(work, CoroutineStart.UNDISPATCHED) {
            val id = try {
                go()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                drop(threadId) { it.key == key }
                failed(e)
                return@launch
            }
            own += id
            _sending.update { all -> all + (threadId to all[threadId].orEmpty().map { if (it.key == key) it.copy(commandId = id) else it }) }
            went()
            val first = statusOf(id) { it.state != CommandState.PENDING }
            // The waiting list or the transcript has it by now.
            if (first != null && first.state != CommandState.FAILED) delay(CAUGHT_UP_MS)
            drop(threadId) { it.key == key }
            val last = if (first?.state == CommandState.TAKEN) statusOf(id, ::ended) else first
            if (last?.state == CommandState.FAILED) refused(id, last.note)
        }
    }

    /**
     * One in the thread's waiting list, for how it ends if it isn't one [send]
     * follows already: sent before the app last started, or on another phone.
     * Followed once, however often it's seen.
     */
    fun follow(threadId: String, commandId: String, refused: (note: String?) -> Unit) {
        if (commandId in own || !followed.add(commandId)) return
        scope.launch(work) {
            val last = statusOf(commandId, ::ended)
            if (last?.state != CommandState.FAILED) return@launch
            // The list can have one of ours before its send has heard its id.
            withTimeoutOrNull(ANSWERED_MS) { sending.first { all -> all[threadId].orEmpty().none { it.commandId == null } } }
            if (commandId !in own) refused(last.note)
        }
    }

    private fun ended(status: CommandStatus) = status.state == CommandState.DONE || status.state == CommandState.FAILED

    /** Taken back: not on its way any more. */
    fun forget(threadId: String, commandId: String) = drop(threadId) { it.commandId == commandId }

    private fun drop(threadId: String, which: (LocalSend) -> Boolean) = _sending.update { all ->
        val left = all[threadId].orEmpty().filterNot(which)
        if (left.isEmpty()) all - threadId else all + (threadId to left)
    }

    /**
     * By thread, what to keep of the reply [boxes] in case the app's ended:
     * their words, and under them those of any message the server hasn't said
     * it has. Words only: the photos went with the app.
     */
    fun kept(boxes: Map<String, BoxWords<*>>): Map<String, KeptReply> = (boxes.keys + sending.value.keys).associateWith { threadId ->
        val unsure = sending.value[threadId].orEmpty().filter { it.commandId == null }
        val words = (listOfNotNull(boxes[threadId]?.text) + unsure.map { it.typed }).map { InlinePictures.normalized(it, 0).trimEnd() }.filter { it.isNotEmpty() }
        KeptReply(words.joinToString("\n"), mayHaveGone = unsure.isNotEmpty())
    }.filterValues { it.text.isNotEmpty() || it.mayHaveGone }

    /** Another server, or none: nothing of this one's goes on. */
    fun clear() {
        work.cancelChildren()
        _sending.value = emptyMap()
        own.clear()
        followed.clear()
    }

    private companion object {
        /** How long the waiting list or the transcript has to show what was taken. */
        const val CAUGHT_UP_MS = 1_500L
        /** How long a send has to hear its id: what it waits for a connection (PhoneBackend.write), and some. */
        const val ANSWERED_MS = 20_000L
    }
}
