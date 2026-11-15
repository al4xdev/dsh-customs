package dev.alex.dsh.companion.render

import dev.alex.dsh.companion.protocol.AssistantLive
import dev.alex.dsh.companion.protocol.AssistantState
import dev.alex.dsh.companion.protocol.SessionEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Test

class RichSurfaceCacheTest {
    private fun live(turn: Long, step: Long, text: String, n: Long) =
        AssistantLive("attempt-$turn-$step", turn, step, n, text, emptyList(), emptySet(), mapOf(0L to text))

    private fun source(records: List<SessionEvent>, revision: Long, live: AssistantLive?, show: Boolean = false) =
        TranscriptSource("cache-fixture", 1, revision, records, AssistantState(1, 1, true, live, null), show)

    private val base = listOf(RichFixtures.user(0, "Pergunta"), RichFixtures.call(1, "bash", """{"command":"ls"}""", "c1"),
        RichFixtures.result(2, RichFixtures.content("ok"), "c1"))

    @Test fun cachedProjectionEqualsFullProjectionAcrossTokensAndRecordChanges() {
        val cache = RichTranscriptProjection.SurfaceCache()
        var previous: TranscriptPresentationFrame? = null
        var records = base
        var revision = 1L
        fun check(s: TranscriptSource) {
            val cached = projectTranscript(s, previous, cache)
            assertEquals(projectTranscript(s), cached)
            previous = cached
        }
        val text = StringBuilder()
        repeat(40) { i -> text.append("token$i "); check(source(records, revision, live(1, 1, text.toString(), i.toLong()))) }
        // A durable record arrives (same turn/step as the live attempt: the placeholder must now be hidden).
        records = records + RichFixtures.assistant(3, text.toString()).let { it.copy(data = kotlinx.serialization.json.buildJsonObject {
            put("turn", kotlinx.serialization.json.JsonPrimitive(1)); put("step", kotlinx.serialization.json.JsonPrimitive(1))
            put("message", (it.data as kotlinx.serialization.json.JsonObject)["message"]!!) }) }
        revision++
        check(source(records, revision, live(1, 1, text.toString(), 41)))
        // Next step starts streaming over the new records.
        repeat(10) { i -> check(source(records, revision, live(1, 2, "novo $i", i.toLong()))) }
        // No live attempt, then the model-context toggle, then a different record set with a new revision.
        check(source(records, revision, null))
        check(source(records, revision, live(1, 2, "x", 1), show = true))
        records = records + RichFixtures.user(10, "Outra"); revision++
        check(source(records, revision, live(2, 0, "y", 1)))
    }

    @Test fun recordsPartIsReusedWhileOnlyTheLiveTextGrows() {
        val cache = RichTranscriptProjection.SurfaceCache()
        projectTranscript(source(base, 1, live(1, 1, "a", 1)), null, cache)
        val first = cache.base
        projectTranscript(source(base, 1, live(1, 1, "ab", 2)), null, cache)
        assertSame(first, cache.base)
        projectTranscript(source(base + RichFixtures.user(9, "nova"), 2, live(1, 1, "ab", 2)), null, cache)
        assert(cache.base !== first)
    }
}
