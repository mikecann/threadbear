package com.mikerosoft.threadbear.android

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.mikerosoft.threadbear.kit.Answers
import com.mikerosoft.threadbear.kit.ApprovalOption
import com.mikerosoft.threadbear.kit.AskAnswer
import com.mikerosoft.threadbear.kit.BackendApi
import com.mikerosoft.threadbear.kit.BoxWords
import com.mikerosoft.threadbear.kit.CarryOnRow
import com.mikerosoft.threadbear.kit.PendingApproval
import com.mikerosoft.threadbear.kit.PendingCommand
import com.mikerosoft.threadbear.kit.PhoneBackend
import com.mikerosoft.threadbear.kit.PhoneThread
import com.mikerosoft.threadbear.kit.Question
import com.mikerosoft.threadbear.kit.RunnerKeyPins
import com.mikerosoft.threadbear.kit.SecretAnswer
import com.mikerosoft.threadbear.kit.SecretSeal
import com.mikerosoft.threadbear.kit.CommandKey
import com.mikerosoft.threadbear.kit.CommandState
import com.mikerosoft.threadbear.kit.LocalSend
import com.mikerosoft.threadbear.kit.MarkSeenGate
import com.mikerosoft.threadbear.kit.MessageImage
import com.mikerosoft.threadbear.kit.MessagePage
import com.mikerosoft.threadbear.kit.OpenAt
import com.mikerosoft.threadbear.kit.ThreadChange
import com.mikerosoft.threadbear.kit.ThreadDetail
import com.mikerosoft.threadbear.kit.ThreadReader
import com.mikerosoft.threadbear.kit.ThreadScroll
import com.mikerosoft.threadbear.kit.TransportError
import com.mikerosoft.threadbear.kit.WaitingSend
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.retryWhen
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** What the thread screen shows: still loading, the thread, or gone. */
sealed class Loaded {
    data object Loading : Loaded()
    data object Gone : Loaded()
    data class Here(val detail: ThreadDetail) : Loaded()
}

/**
 * One open thread (the iPhone's ThreadView state): the thread's row, its
 * newest messages live, what's waiting to send, and sending and stopping.
 * [at]: the message a search opened it at.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ThreadViewModel(private val model: AppModel, val threadId: String, at: OpenAt?, saved: SavedStateHandle) : ViewModel() {
    private val markSeenGate = MarkSeenGate()

    /**
     * From API 2: the thread's messages as far back as it's been scrolled,
     * and the one a search opened it at. The live page below is taken in by
     * the screen as it comes, so that stays a WhileSubscribed query. That the
     * view is at the message, or the reader's, outlives the app being closed
     * for memory.
     */
    val reader = ThreadReader(
        viewModelScope, model.connected, at?.seq, arrived = saved.get<Boolean>("arrived") == true, ended = { saved["arrived"] = true },
    ) { before ->
        val b = model.backend.value ?: throw TransportError.Server("Not connected.")
        b.olderMessages(threadId, before, ThreadReader.ROWS, model.apiVersion >= BackendApi.LOGIN_NOTES)
    }

    /** Who scrolls it: here, as what the reader's on outlives a rotation. */
    val scroll = ThreadScroll(reader)

    init { viewModelScope.launch { model.backend.drop(1).collect { reader.freshConnection() } } }

    val loaded: StateFlow<Loaded> = model.backend.flatMapLatest { b ->
        if (b == null) flowOf(Loaded.Gone) else flow {
            // A thread made a moment ago can open before its row is written:
            // "not found" means "not yet" for a while before it means gone.
            var seen = false
            var waited = 0
            while (true) {
                var gone = false
                b.thread(threadId).collect { d ->
                    if (d == null) {
                        gone = true
                        if (seen || waited >= 15) emit(Loaded.Gone)
                    } else {
                        seen = true
                        emit(Loaded.Here(d))
                        markSeen(d)
                    }
                }
                if (!gone || seen || waited >= 15) break
                waited++
                delay(1000)
            }
        }.retryWhen { cause, _ -> if (cause is TransportError.Unauthorized) false else { delay(2000); true } }
            .catch { model.report(it) }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), Loaded.Loading)

    /**
     * API 2: the newest messages and tool lines, live from Convex. From API
     * 79 with the runner's notes (a login that ran out, a stopped message
     * saved), asked for again once phone:me says the backend has them.
     */
    val page: StateFlow<MessagePage?> = model.backendAnd { (it in 1 until BackendApi.MESSAGE_PAGES) to (it >= BackendApi.LOGIN_NOTES) }.flatMapLatest { (b, gate) ->
        val (older, notes) = gate
        // Asked for again with notes once phone:me answers: start the history
        // over, or the note-less rows above the new page's top would stay as
        // older ones and the notes among them never be read.
        if (notes && askedWithoutNotes) reader.startOver()
        askedWithoutNotes = !notes
        if (b == null || older) flowOf(null)
        else b.messages(threadId, FIRST_PAGE, notes).retryWhen { cause, _ -> cause !is TransportError.Unauthorized && run { delay(2000); true } }
            .catch { model.report(it) }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)

    /** API 57: this thread's messages from the phone the runner hasn't taken. */
    val waiting: StateFlow<List<WaitingSend>> = model.backendAnd { it in 1 until BackendApi.WAITING_SENDS }.flatMapLatest { (b, older) ->
        if (b == null || older) flowOf(emptyList())
        else b.waiting(threadId).retryWhen { cause, _ -> cause !is TransportError.Unauthorized && run { delay(2000); true } }
            .catch { emit(emptyList()) }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    /** The live page was last asked for without notes (before phone:me answered). */
    private var askedWithoutNotes = false
    /** Before API 2: the oldest seq when Load earlier was tapped, until older messages arrive or the runner says it couldn't. */
    val loadingBefore = MutableStateFlow<Int?>(null)

    /**
     * API 37: pictures of rows read once. A picture can finish uploading
     * after its row went into a chunk or slid off the live page, and neither
     * is read again. This follows only from the first row read once.
     */
    val lateImages: StateFlow<List<MessageImage>> = combine(model.backendAnd { it in 1 until BackendApi.IMAGES }, reader.history.map { it?.lateImagesFrom }.distinctUntilChanged()) { (b, older), from -> Triple(b, older, from) }
        .flatMapLatest { (b, older, from) ->
            if (b == null || from == null || older) flowOf(emptyList())
            else b.images(threadId, from).retryWhen { cause, _ -> cause !is TransportError.Unauthorized && run { delay(2000); true } }
                .catch { emit(emptyList()) }
        }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    /**
     * A backend before API 2: the runner pages older messages in, and they
     * turn up in the thread's own query; this only watches for a failure,
     * or the Mac being asleep.
     */
    fun loadEarlier(before: Int?) {
        val b = model.backend.value ?: return
        if (before == null || loadingBefore.value == before) return
        loadingBefore.value = before
        viewModelScope.launch {
            try {
                val id = b.loadEarlier(threadId, before)
                val status = b.command(id).first { it == null || it.state == CommandState.DONE || it.state == CommandState.FAILED }
                if (status?.state == CommandState.FAILED) {
                    model.note(status.note ?: "The Mac couldn't send older messages.")
                    loadingBefore.value = null
                    return@launch
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                model.report(e)
            }
            // Done (or gone): if nothing older arrived, let it be tapped again.
            delay(2000)
            if (loadingBefore.value == before) loadingBefore.value = null
        }
    }

    /** Sent from here and not listed by the backend yet: the app's (AppModel.outbox), so a page opened again shows them too. */
    val locals: StateFlow<List<LocalSend>> = model.outbox.sending.map { it[threadId].orEmpty() }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), model.outbox.sending.value[threadId].orEmpty())

    private fun markSeen(d: ThreadDetail) {
        if (markSeenGate.shouldSend(d.thread)) {
            // Opening it reads it, as on the Mac. Once per visit.
            viewModelScope.launch { runCatching { model.backend.value?.update(threadId, ThreadChange.MarkSeen) }.onFailure(markSeenGate::failed) }
        }
    }

    /**
     * Sends a message (AppModel.sendMessage, which goes on if this page
     * closes), and the view goes to the end, where it shows. [box] is what
     * was in the reply box; [onCard] is what was typed on a card, which keeps
     * it, so it's only put in the reply box once this page has gone.
     */
    fun send(
        text: String,
        answers: List<AskAnswer> = emptyList(),
        photos: List<PickedPhoto> = emptyList(),
        box: BoxWords<PickedPhoto>? = null,
        onCard: String = "",
        onSent: () -> Unit = {},
        cardBack: () -> Unit = {},
        onFailed: () -> Unit = {},
    ) {
        // Not this, which would keep the whole page for as long as the Mac's asleep.
        val closed = closed
        val typed = { box ?: BoxWords<PickedPhoto>(onCard).takeIf { closed.get() } }
        if (model.sendMessage(threadId, text, answers, photos, box?.text ?: onCard, typed, onSent, cardBack, onFailed)) scroll.toEnd()
        else if (box != null) model.replyBox(threadId).putBack(box)
    }

    private val closed = AtomicBoolean(false)
    override fun onCleared() = closed.set(true)

    // Cards. A tapped answer spins until its card goes (the thread's row
    // moves on, or five seconds after it's done), and comes back with why if
    // the runner refuses it, or saying so if the Mac hasn't picked it up.
    // Kept in AppModel.commands, so leaving the thread and coming back doesn't
    // offer the buttons again meanwhile.

    /** The cards being answered, by approval id, and the choice tapped on each. */
    val answering: StateFlow<Map<String, String>> = model.commands.entries.map { pending ->
        pending.entries.mapNotNull { (key, entry) -> if (key is CommandKey.Card && entry.state.locked) key.approvalId to (entry.value ?: "") else null }.toMap()
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyMap())
    /** The card of asks (by its asksSeq) and the done card (by the reply's seq) answered from here. */
    val answeredAsks = MutableStateFlow<Double?>(null)
    val answeredDone = MutableStateFlow<Int?>(null)

    private fun answerCard(cardId: String, choice: String, call: suspend (PhoneBackend) -> String) {
        val b = model.backend.value ?: return
        model.commands.start(CommandKey.Card(cardId), choice, settleMs = 5_000, send = { call(b) }) { state ->
            val failure = state.failure("the runner refused it")
            if (failure != null) model.note("Didn't go through: $failure") else model.said(state, "")
        }
    }

    fun respond(approvalId: String, option: ApprovalOption) =
        answerCard(approvalId, option.wire) { it.respond(threadId, approvalId, option) }

    fun answer(approvalId: String, questions: List<Question>, chosen: Map<Int, Set<String>>, typed: String) {
        val answers = Answers.build(questions, chosen, typed)
        if (answers.isEmpty()) return
        answerCard(approvalId, "answer") { it.answer(threadId, approvalId, Answers.forWire(questions, answers), Answers.summary(questions, answers)) }
    }

    /** Sealed here to the paired Mac's key; refused if the card's key isn't that one. */
    fun secret(card: PendingApproval.Secret, runnerId: String, value: String?) {
        if (value == null) {
            answerCard(card.id, "decline") { it.secret(threadId, card.id, SecretAnswer.Decline) }
            return
        }
        if (RunnerKeyPins.check(card.key, model.runnerKey(runnerId)) != RunnerKeyPins.Verdict.TRUSTED) {
            model.note("This Mac's key isn't one this phone was paired with. Answer it on the Mac.")
            return
        }
        val sealed = try { SecretSeal.seal(value, card.key, card.id) } catch (e: CancellationException) { throw e } catch (e: Exception) { model.report(e); return }
        answerCard(card.id, "secret") { it.secret(threadId, card.id, SecretAnswer.Sealed(sealed)) }
    }

    /** The picked answers on the card of asks, with anything typed, as the Mac's one message. */
    fun sendAsks(thread: PhoneThread, picks: Map<Int, Int>, extra: String = "") {
        val asks = thread.asks ?: return
        val answers = AskAnswer.answers(asks, picks).map { it.second }
        if (answers.isEmpty() && extra.isBlank()) return
        val seq = thread.asksSeq
        answeredAsks.value = seq
        // Refused: the card comes back (unless another's been answered since).
        val answered = answeredAsks
        val back = { answered.compareAndSet(seq, null); Unit }
        send(AskAnswer.message(asks, picks, extra), answers, onCard = extra, cardBack = back, onFailed = back)
    }

    /** The ticked follow-ups, then a question about the ones asked about, as the Mac's one message. */
    fun sendFollowUps(followUps: List<String>, explain: List<String>, lastSeq: Int?) {
        if (followUps.isEmpty() && explain.isEmpty()) return
        answeredDone.value = lastSeq
        val answered = answeredDone
        val back = { answered.compareAndSet(lastSeq, null); Unit }
        send(AskAnswer.followUpMessage(followUps, explain = explain), cardBack = back, onFailed = back)
    }

    /**
     * The done card rows being started in new threads from here: a spinner,
     * no more taps, while the command is locked (on its way, as every
     * control's); one that's timed out stops spinning and isn't offered again.
     */
    val carryingOn: StateFlow<Set<CarryOnRow>> = model.commands.entries.map { pending ->
        pending.mapNotNullTo(HashSet()) { (key, entry) ->
            (key as? CommandKey.CarryOn)?.takeIf { it.threadId == threadId && entry.state.locked }?.row
        }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptySet())

    /** A follow-up started in a new thread: that thread's id, if the runner named it, for the snackbar's Open. */
    val carriedOn = MutableSharedFlow<String?>(extraBufferCapacity = 4)

    /**
     * The done card rows started from here, with the new thread each went
     * to if the runner named it (CarryOnOffer): its menu opens that thread
     * rather than starting another. Only the card that's up keeps them.
     */
    val carried = MutableStateFlow<Map<CarryOnRow, String?>>(emptyMap())

    /** A new done card is up: the rows started from the old ones go. */
    fun keepCarriedFor(card: Int?) = carried.update { rows -> rows.filterKeys { it.card == card } }

    /**
     * Starts a done card row in a new thread of its own (API 166), staying
     * here: the row's own words, which the runner checks are still on the
     * card. False if one for that row is already on its way. [failed] hears
     * a start that failed (not one that timed out, which may well have
     * gone), to put the row's picks back.
     */
    fun carryOn(row: CarryOnRow, failed: () -> Unit): Boolean {
        val b = model.backend.value ?: return false
        // Let go once done: the snackbar says so, and the row's menu opens the new thread.
        return model.commands.start(CommandKey.CarryOn(threadId, row), row.text, settleMs = 0, send = { b.carryOn(threadId, row.index, row.text) }) { state ->
            when (state) {
                is PendingCommand.Done -> {
                    val made = state.result?.threadId?.takeIf { it.isNotEmpty() }
                    carried.update { it + (row to made) }
                    carriedOn.tryEmit(made)
                }
                is PendingCommand.Failed -> {
                    carried.update { it - row }
                    failed()
                    model.said(state, "The runner couldn't start that thread.")
                }
                // The backend has it: it may yet start, so it isn't offered again.
                is PendingCommand.TimedOut -> {
                    if (state.id != null) carried.update { if (row in it) it else it + (row to null) }
                    model.said(state, "The runner couldn't start that thread.")
                }
                else -> Unit
            }
        }
    }

    /**
     * While the page is up: each send in the waiting list that the app isn't
     * following already (made before it last started, or on another phone) is
     * from now on, page or no page. One the runner refuses says why and gives
     * its words back, as one of this app's does (AppModel.sendMessage). A
     * cancel ends as "Cancelled", which says nothing.
     */
    suspend fun followWaiting(): Nothing = waiting.collect { list -> list.forEach { model.followSend(threadId, it) } }

    val cancelling: StateFlow<Set<String>> = model.cancelling

    /** Takes a waiting message back; its words go back in the box. */
    fun cancel(send: WaitingSend) = model.takeBack(threadId, send)

    companion object {
        const val FIRST_PAGE = 80
    }
}
