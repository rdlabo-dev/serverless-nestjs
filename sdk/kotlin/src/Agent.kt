package dev.agentinside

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
        val readResults = mutableListOf<Evidence>()
        var offeredTools = emptyList<String>()
        var reviewPlan = emptyList<Int>()

        fun prompt(
            instructions: String,
            indices: List<Int>,
            generation: Request.Generate? = null,
        ): Prompt {
            offeredTools.forEach(::allowed)
            val evidence = indices.map { readResults[it].also { row -> allowed(row.call.name) } }
            return Prompt(question, instructions, offeredTools.toList(), evidence, generation?.required, generation?.rejectedSku)
        }

        Turn.open(catalog).use { turn ->
            var receipt = Wire.START
            while (true) {
                receipt =
                    when (val request = Wire.request(turn.step(receipt))) {
                        is Request.Generate -> {
                            offeredTools = request.tools
                            reviewPlan = request.review
                            val proposal = model.generate(prompt(request.system, request.generation, request))
                            if (proposal is Lookup && proposal.name !in offeredTools) {
                                throw SecurityException("Unavailable read")
                            }
                            Wire.proposal(proposal)
                        }

                        is Request.Review -> {
                            Wire.verdict(model.review(prompt(request.rubric, reviewPlan), request.proposal))
                        }

                        is Request.Execute -> {
                            val lookup = request.lookup
                            val count = allowed(lookup.name).execute(lookup.sku)
                            readResults += Evidence(lookup, count)
                            Wire.result(count)
                        }

                        is Request.Complete -> {
                            readResults.forEach { allowed(it.call.name) }
                            return request.text
                        }
                    }
            }
        }
    }
}
