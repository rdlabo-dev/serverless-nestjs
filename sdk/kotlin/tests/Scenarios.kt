package dev.agentinside

import com.google.gson.Gson
import com.google.gson.JsonParser
import java.io.File

private data class Scenario(
    val name: String,
    val generate: List<String>,
    val review: List<String>,
    val reads: List<String>,
)

internal fun scenarios() {
    val fixture = File("../test/fixtures/tool-contract/agent-reads.v1.json")
    for (scenario in Gson().fromJson(fixture.readText(), Array<Scenario>::class.java)) {
        val inventory = mapOf("red" to 12, "white" to 4)
        val completed = mutableListOf<Evidence>()
        val generations = scenario.generate.iterator()
        val reviews = scenario.review.iterator()
        var allowed = true
        val read =
            Read("stock", enabled = { allowed }) { sku ->
                val count = inventory.getValue(sku)
                completed += Evidence(Lookup("stock", sku), count)
                count
            }
        val model =
            object : Model {
                override fun generate(prompt: Prompt): Proposal {
                    check(prompt.evidence == completed)
                    val next = generations.next()
                    return if (next.startsWith('@')) Lookup("stock", next.drop(1)) else Answer(next)
                }

                override fun review(
                    prompt: Prompt,
                    proposal: Proposal,
                ): Verdict {
                    check(prompt.evidence == completed)
                    if (scenario.name == "revoked") allowed = false
                    val next = reviews.next()
                    check(
                        JsonParser
                            .parseString(prompt.instructions)
                            .asJsonObject
                            .getAsJsonObject("criteria")
                            .has(next),
                    )
                    return Verdict.entries.single { it.name.lowercase() == next }
                }
            }
        val answer = runCatching { Agent(model, listOf(read)).run(scenario.name) }
        if (scenario.name == "revoked") {
            check(answer.exceptionOrNull() is SecurityException)
        } else {
            check(answer.getOrThrow() == scenario.generate.last())
        }
        check(!generations.hasNext() && !reviews.hasNext())
        check(completed.map { it.call.sku } == scenario.reads)
        println("Kotlin ${scenario.name} passed")
    }
}
