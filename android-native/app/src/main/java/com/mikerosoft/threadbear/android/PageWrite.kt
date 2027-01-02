package com.mikerosoft.threadbear.android

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job

/**
 * One write a page asks for (a task saved, a comment posted). The app makes
 * it, so it goes on if the page closes, and it's kept with the page's nav
 * entry, so a rotation finds it still going rather than offering it twice.
 */
class PageWrite(private val model: AppModel) : ViewModel() {
    var going by mutableStateOf(false)
        private set
    /** Why it didn't go, to say on the page. */
    var refused by mutableStateOf<String?>(null)
    /** It went, which the page sets back once it's closed or emptied its box for it. */
    var done by mutableStateOf(false)
    /** Whether the page is there to say how it went. */
    internal var shown = false
    /** What's being written, or didn't go with the page closed. */
    private var words = ""
    private var job: Job? = null

    /** For the page to start with when it's opened again: [words], and one that didn't go only once. */
    fun left(): String = words.also { if (!going) words = "" }

    /** Makes the [write] of what's [typed]. [what] it does, for saying it couldn't: "save the task". */
    fun start(what: String, typed: String, write: suspend () -> Unit) {
        if (going) return
        going = true
        refused = null
        words = typed
        job = model.outlivingPage {
            try {
                write()
                words = ""
                done = true
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (shown) {
                    words = ""
                    refused = e.message ?: "Couldn't $what"
                } else model.noteOnceSeen("Couldn't $what “$typed”. ${e.message.orEmpty()}".trim())
            } finally {
                going = false
            }
        }
    }

    fun cancel() { job?.cancel() }
}

@Composable
fun rememberPageWrite(key: String): PageWrite {
    val model = LocalModel.current
    val write = viewModel(key = key) { PageWrite(model) }
    DisposableEffect(write) {
        write.shown = true
        // Why another go didn't work is old news by now.
        write.refused = null
        onDispose { write.shown = false }
    }
    return write
}
