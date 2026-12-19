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

    fun request(json: String): Request {
        val request = JsonParser.parseString(json).asJsonObject
        return when {
            request.has("generate") -> {
                val generate = request.getAsJsonObject("generate")
                val view = generate.getAsJsonObject("view")
                Request.Generate(
                    generate["system"].asString,
                    generate.getAsJsonArray("tools").map { it.asString },
                    indices(view.getAsJsonObject("generation")),
                    indices(view.getAsJsonObject("review")),
                )
            }

            request.has("review") -> {
                val call = request.getAsJsonObject("review")
                val proposal = if (call.has("text")) Answer(call["text"].asString) else lookup(call)
                Request.Review(request["rubric"].asString, proposal)
            }

            request.has("execute") -> {
                Request.Execute(lookup(request.getAsJsonArray("execute").single().asJsonObject))
            }

            request.has("complete") -> {
                Request.Complete(request["complete"].asString)
            }

            else -> {
                error(request["stop"]?.asString ?: "Unexpected turn request")
            }
        }
    }
}
