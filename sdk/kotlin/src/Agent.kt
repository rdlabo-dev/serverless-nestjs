package dev.agentinside

import com.google.gson.Gson
import com.google.gson.JsonObject
import com.google.gson.JsonParser

class Read(
    val name: String,
    val enabled: () -> Boolean = { true },
    val execute: (String) -> Int,
)

sealed interface Proposal

data class Lookup(
    val name: String,
    val sku: String,
) : Proposal

data class Answer(
    val text: String,
) : Proposal

data class Evidence(
    val call: Lookup,
    val count: Int,
)

data class Prompt(
    val question: String,
    val instructions: String,
    val tools: List<String>,
    val evidence: List<Evidence>,
)

enum class Verdict { Accept, Retry }

interface Model {
    fun generate(prompt: Prompt): Proposal

    fun review(
        prompt: Prompt,
        proposal: Proposal,
    ): Verdict
}

/** Experimental single-SKU reads. Rust alone dispatches a reviewed proposal. */
class Agent(
    private val model: Model,
    tools: List<Read>,
) {
    private val reads = tools.associateBy { it.name }
    private val gson = Gson()

    init {
        require(reads.size == tools.size && reads.keys.none(String::isBlank))
    }

    private fun allowed(name: String): Read = reads[name]?.takeIf { it.enabled() } ?: throw SecurityException("Unavailable read")

    private fun describe(read: Read) =
        mapOf(
            "name" to read.name,
            "kind" to "read",
            "parameters" to
                mapOf(
                    "type" to "object",
                    "additionalProperties" to false,
                    "properties" to mapOf("sku" to mapOf("type" to "string")),
                    "required" to listOf("sku"),
                ),
        )

    private fun proposal(call: JsonObject): Proposal =
        if (call.has("text")) {
            Answer(call["text"].asString)
        } else {
            Lookup(call["name"].asString, call.getAsJsonObject("args")["sku"].asString)
        }

    private fun encode(proposal: Proposal): Any =
        when (proposal) {
            is Answer -> mapOf("text" to proposal.text)
            is Lookup -> mapOf("calls" to listOf(mapOf("name" to proposal.name, "args" to mapOf("sku" to proposal.sku))))
        }

    fun run(question: String): String {
        val catalog = reads.values.filter { it.enabled() }.map(::describe)
        val rows = mutableListOf<Evidence>()
        var offered = emptyList<String>()
        var view = JsonObject()

        fun prompt(
            instructions: String,
            stage: String,
        ): Prompt {
            offered.forEach(::allowed)
            val evidence =
                view.getAsJsonObject(stage).asMap().entries.sortedBy { it.key.toInt() }.map { (index, replacement) ->
                    check(replacement.isJsonNull) { "Unsupported count projection" }
                    rows[index.toInt()].also { row -> allowed(row.call.name) }
                }
            return Prompt(question, instructions, offered.toList(), evidence)
        }
        Turn.open(5, gson.toJson(catalog)).use { turn ->
            var receipt = """{"value":null,"maxParallelReads":1}"""
            while (true) {
                val request = JsonParser.parseString(turn.step(receipt)).asJsonObject
                val value: Any =
                    when {
                        request.has("generate") -> {
                            val generation = request.getAsJsonObject("generate")
                            offered = generation.getAsJsonArray("tools").map { it.asString }
                            view = generation.getAsJsonObject("view")
                            encode(model.generate(prompt(generation["system"].asString, "generation")))
                        }

                        request.has("review") -> {
                            val review = prompt(request["rubric"].asString, "review")
                            model.review(review, proposal(request.getAsJsonObject("review"))).name.lowercase()
                        }

                        request.has("execute") -> {
                            val lookup = proposal(request.getAsJsonArray("execute").single().asJsonObject) as Lookup
                            val count = allowed(lookup.name).execute(lookup.sku)
                            rows += Evidence(lookup, count)
                            listOf(count)
                        }

                        request.has("complete") -> {
                            rows.forEach { allowed(it.call.name) }
                            return request["complete"].asString
                        }

                        else -> {
                            error(request["stop"]?.asString ?: "Unexpected turn request")
                        }
                    }
                receipt = gson.toJson(mapOf("value" to value))
            }
        }
    }
}
