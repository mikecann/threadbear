package com.mikerosoft.threadbear.kit

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest

/** Messages on their way from this phone, and what comes back to the reply box. */
class OutboxTest {
    private val mark = InlinePictures.MARK_STRING

    /** A phone whose server answers after [takes] ms, or can't be reached. */
    private class Phone(test: TestScope, var takes: Long = 100) {
        var offline = false
        val arrived = mutableListOf<String>()
        val said = mutableListOf<String>()
        val boxes = HashMap<String, BoxWords<String>>()
        val rows = HashMap<String, MutableStateFlow<CommandStatus?>>()
        fun row(id: String) = rows.getOrPut(id) { MutableStateFlow(CommandStatus(CommandState.PENDING)) }
        val outbox = Outbox(test.backgroundScope) { id, until -> row(id).first { it == null || until(it) } }

        fun giveBack(thread: String, words: BoxWords<String>) { boxes[thread] = (boxes[thread] ?: BoxWords("")) + words }
        fun send(thread: String, text: String, photos: List<String> = emptyList()) = outbox.send(
            thread, text, typed = text,
            go = {
                delay(takes)
                if (offline) throw TransportError.Network("no connection")
                arrived += text
                "c-$text"
            },
            failed = { said += "failed: $text"; giveBack(thread, BoxWords(text, photos)) },
            refused = { _, note -> said += "refused: $note"; giveBack(thread, BoxWords(text)) },
        )
        fun sending(thread: String) = outbox.sending.value[thread].orEmpty().map { it.text }
    }

    private fun TestScope.pass(ms: Long) { advanceTimeBy(ms); runCurrent() }

    @Test fun aMessageGoesThoughItsPageHasClosed() = runTest {
        val phone = Phone(this)
        // Send tapped on a page whose own work ends as it closes.
        val page = CoroutineScope(coroutineContext + Job())
        page.launch { phone.send("a", "hello"); awaitCancellation() }
        pass(10)
        page.cancel()
        assertEquals(listOf("hello"), phone.sending("a"), "a page opened again still shows it on its way")
        pass(150)
        assertEquals(listOf("hello"), phone.arrived)
        assertEquals(emptyList(), phone.said)
        // Taken: the transcript has it a moment later, and then it isn't shown twice.
        phone.row("c-hello").value = CommandStatus(CommandState.TAKEN)
        pass(1_600)
        assertEquals(emptyList(), phone.sending("a"))
        phone.row("c-hello").value = CommandStatus(CommandState.DONE)
        pass(10)
        assertTrue(phone.boxes.isEmpty())
    }

    @Test fun severalThatCantGoComeBackToTheirOwnThreadInTheOrderTheyWereSent() = runTest {
        val phone = Phone(this).apply { offline = true }
        phone.send("a", "one $mark", listOf("cat"))
        phone.send("b", "elsewhere")
        phone.send("a", "two")
        phone.send("a", "$mark three", listOf("dog"))
        pass(150)
        assertEquals(emptyList(), phone.sending("a"))
        assertEquals(BoxWords("one $mark\ntwo\n$mark three", listOf("cat", "dog")), phone.boxes["a"])
        assertEquals(BoxWords("elsewhere"), phone.boxes["b"])
    }

    @Test fun whatComesBackGoesUnderWhatsBeenTypedSince() {
        val sent = BoxWords("sent", listOf("dog"))
        // A photo with no mark gets one, so each mark still stands for its own photo.
        assertEquals(BoxWords("typed $mark\nsent $mark", listOf("cat", "dog")), BoxWords("typed", listOf("cat")) + sent)
        assertEquals(sent.copy(text = "sent $mark"), BoxWords<String>("  ") + sent)
        assertEquals(BoxWords("typed"), BoxWords<String>("typed") + BoxWords(""))
        // A mark whose photo has gone is nothing.
        assertEquals(BoxWords("hi"), BoxWords<String>("$mark ") + BoxWords("hi"))
    }

    @Test fun oneTheRunnerRefusesIsSaidAndComesBackThoughItsPageHasClosed() = runTest {
        val phone = Phone(this)
        phone.send("a", "hello")
        pass(150)
        phone.row("c-hello").value = CommandStatus(CommandState.TAKEN)
        pass(2_000)
        phone.row("c-hello").value = CommandStatus(CommandState.FAILED, "The thread is gone")
        pass(10)
        assertEquals(listOf("refused: The thread is gone"), phone.said)
        assertEquals(BoxWords("hello"), phone.boxes["a"])
    }

    @Test fun oneFromBeforeTheAppStartedIsFollowedOnceThoughItsPageCloses() = runTest {
        val phone = Phone(this)
        val said = mutableListOf<String?>()
        // Seen in the waiting list each time it changes.
        repeat(3) { phone.outbox.follow("a", "c-old") { said += it } }
        pass(10)
        phone.row("c-old").value = CommandStatus(CommandState.FAILED, "gone")
        pass(10)
        assertEquals(listOf<String?>("gone"), said)
    }

    @Test fun oneOfOursInTheWaitingListBeforeItsSendHasAnsweredIsntAStrangers() = runTest {
        val phone = Phone(this)
        phone.send("a", "hello")
        phone.outbox.follow("a", "c-hello") { phone.said += "a stranger's: $it" }
        // Refused before the send has heard its own id.
        phone.row("c-hello").value = CommandStatus(CommandState.FAILED, "gone")
        pass(50)
        assertEquals(emptyList(), phone.said)
        pass(100)
        assertEquals(listOf("refused: gone"), phone.said)
    }

    @Test fun aStrangersRefusalIsSaidThoughOneOfOursNeverHearsBack() = runTest {
        val phone = Phone(this, takes = 600_000)
        phone.send("a", "hello")
        phone.outbox.follow("a", "c-old") { phone.said += "old: $it" }
        phone.row("c-old").value = CommandStatus(CommandState.FAILED, "gone")
        pass(21_000)
        assertEquals(listOf("old: gone"), phone.said)
    }

    @Test fun oneTakenBackIsntShownAsOnItsWay() = runTest {
        val phone = Phone(this)
        phone.send("a", "hello")
        pass(150)
        phone.outbox.forget("a", "c-hello")
        assertEquals(emptyList(), phone.sending("a"))
    }

    @Test fun whatsTypedAndWhatMayNotHaveGoneIsKeptForWhenTheAppsEnded() = runTest {
        val phone = Phone(this)
        phone.send("a", "look $mark", listOf("cat"))
        phone.send("b", "$mark", listOf("dog"))
        // A card's answer: the card is still there, but it may not have gone.
        phone.outbox.send("e", "Yes", go = { awaitCancellation() }, failed = {}, refused = { _, _ -> })
        val boxes = mapOf("a" to BoxWords<String>("newer"), "c" to BoxWords("    half $mark written", listOf("cat")), "d" to BoxWords(" "))
        assertEquals(
            mapOf("a" to KeptReply("newer\nlook", mayHaveGone = true), "b" to KeptReply("", mayHaveGone = true), "c" to KeptReply("    half  written"), "e" to KeptReply("", mayHaveGone = true)),
            phone.outbox.kept(boxes),
        )
        // The server has them: only the boxes are left to keep.
        pass(150)
        assertEquals(mapOf("a" to KeptReply("newer"), "e" to KeptReply("", mayHaveGone = true)), phone.outbox.kept(mapOf("a" to BoxWords<String>("newer"))))
    }

    @Test fun anotherPairingGetsNothingOfTheOldOnes() = runTest {
        val phone = Phone(this)
        phone.send("a", "hello")
        phone.outbox.clear()
        pass(5_000)
        assertEquals(emptyList(), phone.arrived)
        assertEquals(emptyList(), phone.said)
        assertEquals(emptyList(), phone.sending("a"))
        // It still sends, to the new one.
        phone.send("a", "again")
        pass(150)
        assertEquals(listOf("again"), phone.arrived)
    }

    @Test fun oneEndedStraightAwayByAnotherPairingStillLetsGoOfItsPhotos() = runTest {
        var letGo = false
        val outbox = Outbox(backgroundScope) { _, _ -> null }
        outbox.send("a", "hello", go = { try { awaitCancellation() } finally { letGo = true } }, failed = {}, refused = { _, _ -> })
        outbox.clear()
        pass(10)
        assertTrue(letGo)
    }
}
