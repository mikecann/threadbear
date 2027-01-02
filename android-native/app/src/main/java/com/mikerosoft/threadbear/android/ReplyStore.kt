package com.mikerosoft.threadbear.android

import android.content.Context
import android.util.AtomicFile
import com.mikerosoft.threadbear.kit.KeptReply
import org.json.JSONArray
import org.json.JSONObject

/**
 * The words in each thread's reply box, and of messages the server hasn't
 * said it has, for when Android ends the app. Private to this pairing, as
 * [StartStore]. No backup, token or attachments.
 */
internal class ReplyStore(context: Context) {
    /** [title] is the thread's when it was saved, as nothing's loaded when it's read. */
    data class Row(val threadId: String, val title: String?, val reply: KeptReply)

    private val file = AtomicFile(context.noBackupFilesDir.resolve("replies.json"))
    private var owner = ""
    private var saved = emptyList<Row>()
    val isOpen: Boolean get() = owner.isNotEmpty()

    fun title(threadId: String): String? = saved.firstOrNull { it.threadId == threadId }?.title

    fun clear() {
        owner = ""
        saved = emptyList()
        file.delete()
    }

    fun load(url: String, token: String): List<Row> {
        owner = pairingOwner(url, token)
        val data = try { file.readFully() } catch (_: java.io.FileNotFoundException) { return emptyList() }
        val root = JSONObject(String(data, Charsets.UTF_8))
        if (root.getString("owner") != owner) {
            file.delete()
            return emptyList()
        }
        val rows = root.getJSONArray("replies")
        saved = List(rows.length()) { i ->
            val row = rows.getJSONObject(i)
            Row(row.getString("thread"), row.optString("title").ifEmpty { null }, KeptReply(row.getString("text"), row.optBoolean("mayHaveGone")))
        }
        return saved
    }

    fun save(rows: List<Row>) {
        check(isOpen)
        if (rows == saved) return
        val replies = JSONArray()
        for (row in rows) replies.put(JSONObject().put("thread", row.threadId).put("title", row.title).put("text", row.reply.text).put("mayHaveGone", row.reply.mayHaveGone))
        val output = file.startWrite()
        try {
            output.write(JSONObject().put("owner", owner).put("replies", replies).toString().toByteArray())
            file.finishWrite(output)
        } catch (e: Exception) {
            file.failWrite(output)
            throw e
        }
        saved = rows
    }
}
