package dev.agentinside

import com.google.gson.Gson
import com.google.gson.JsonObject
import com.google.gson.JsonParser

internal sealed interface Request {
    data class Generate(
        val system: String,
        val tools: List<String>,
        val generation: List<Int>,
        val review: List<Int>,
        val required: String?,
        val rejectedSku: String?,
    ) : Request

    data class Review(
        val rubric: String,
        val proposal: Proposal,
    ) : Request

    data class Execute(
        val lookup: Lookup,
    ) : Request

    data class Complete(
        val text: String,
    ) : Request
}

/** Conversion for the private Rust receipt protocol, including the single-SKU schema. */
internal object Wire {
    private val gson = Gson()
    private val schema =
        mapOf(
            "type" to "object",
            "additionalProperties" to false,
            "properties" to mapOf("sku" to mapOf("type" to "string")),
            "required" to listOf("sku"),
        )

    fun catalog(reads: List<Read>): String = gson.toJson(reads.map { mapOf("name" to it.name, "kind" to "read", "parameters" to schema) })

    const val START = """{"value":null,"maxParallelReads":1}"""

    fun proposal(proposal: Proposal): String =
        when (proposal) {
            is Answer -> {
                receipt(mapOf("text" to proposal.text))
            }

            is Lookup -> {
                val call = mapOf("name" to proposal.name, "args" to mapOf("sku" to proposal.sku))
                receipt(mapOf("calls" to listOf(call)))
            }
        }

    fun verdict(verdict: Verdict): String = receipt(verdict.name.lowercase())

    fun result(count: Int): String = receipt(listOf(count))

    private fun receipt(value: Any): String = gson.toJson(mapOf("value" to value))

    private fun lookup(call: JsonObject): Lookup = Lookup(call["name"].asString, call.getAsJsonObject("args")["sku"].asString)

    // A null projection retains the original count. Never expose a replaced value.
    private fun indices(plan: JsonObject): List<Int> =
        plan
            .entrySet()
            .map { (index, replacement) ->
                check(replacement.isJsonNull) { "Unsupported count projection" }
                index.toInt()
            }.sorted()

    private enum class Step {
        Generate,
        Review,
        Execute,
        Complete,
        Stop,
        Preview,
        Approve,
        Claim,
        Reconcile,
        ;

        val key = name.lowercase()
    }

    fun request(json: String): Request {
        val request = JsonParser.parseString(json).asJsonObject
        val step = Step.entries.singleOrNull { request.has(it.key) } ?: error("Expected one runtime step")
        val value = request[step.key]
        return when (step) {
            Step.Generate -> {
                val generate = value.asJsonObject
                val view = generate.getAsJsonObject("view")
                Request.Generate(
                    generate["system"].asString,
                    generate.getAsJsonArray("tools").map { it.asString },
                    indices(view.getAsJsonObject("generation")),
                    indices(view.getAsJsonObject("review")),
                    generate["required"]?.takeUnless { it.isJsonNull }?.asString,
                    generate["rejectedArguments"]
                        ?.takeUnless { it.isJsonNull }
                        ?.asJsonObject
                        ?.get("sku")
                        ?.asString,
                )
            }

            Step.Review -> {
                val call = value.asJsonObject
                val proposal = if (call.has("text")) Answer(call["text"].asString) else lookup(call)
                Request.Review(request["rubric"].asString, proposal)
            }

            Step.Execute -> {
                Request.Execute(lookup(value.asJsonArray.single().asJsonObject))
            }

            Step.Complete -> {
                Request.Complete(value.asString)
            }

            Step.Preview, Step.Approve, Step.Claim, Step.Reconcile -> {
                error("Expected a read-only step")
            }

            Step.Stop -> {
                error(value.asString)
            }
        }
    }
}
