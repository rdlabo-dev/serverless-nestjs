package dev.agentinside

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

enum class Verdict { Accept, Retry, Arguments, Lookup, Clarify, Blocked }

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

    init {
        require(reads.size == tools.size && reads.keys.none(String::isBlank))
    }

    private fun allowed(name: String): Read = reads[name]?.takeIf { it.enabled() } ?: throw SecurityException("Unavailable read")

    fun run(question: String): String {
        val catalog = Wire.catalog(reads.values.filter { it.enabled() })
        val rows = mutableListOf<Evidence>()
        var offered = emptyList<String>()
        var review = emptyList<Int>()

        fun prompt(
            instructions: String,
            indices: List<Int>,
        ): Prompt {
            offered.forEach(::allowed)
            val evidence = indices.map { rows[it].also { row -> allowed(row.call.name) } }
            return Prompt(question, instructions, offered.toList(), evidence)
        }

        Turn.open(catalog).use { turn ->
            var receipt = Wire.START
            while (true) {
                receipt =
                    when (val request = Wire.request(turn.step(receipt))) {
                        is Request.Generate -> {
                            offered = request.tools
                            review = request.review
                            Wire.proposal(model.generate(prompt(request.system, request.generation)))
                        }

                        is Request.Review -> {
                            Wire.verdict(model.review(prompt(request.rubric, review), request.proposal))
                        }

                        is Request.Execute -> {
                            val lookup = request.lookup
                            val count = allowed(lookup.name).execute(lookup.sku)
                            rows += Evidence(lookup, count)
                            Wire.result(count)
                        }

                        is Request.Complete -> {
                            rows.forEach { allowed(it.call.name) }
                            return request.text
                        }
                    }
            }
        }
    }
}
