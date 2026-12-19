package dev.agentinside

import com.google.gson.JsonParser

private fun inventory() {
    var bottles = 12
    var allowed = true
    var revoke = false
    val stock =
        Read("stock", enabled = { allowed }) { sku ->
            check(sku == "赤🍷")
            bottles
        }
    val model =
        object : Model {
            override fun generate(prompt: Prompt): Proposal {
                check(prompt.tools == listOf("stock"))
                val row = prompt.evidence.singleOrNull() ?: return Lookup("stock", "赤🍷")
                if (revoke) allowed = false
                return Answer(row.count.toString())
            }

            override fun review(
                prompt: Prompt,
                proposal: Proposal,
            ): Verdict {
                val choices =
                    JsonParser
                        .parseString(prompt.instructions)
                        .asJsonObject
                        .getAsJsonObject("criteria")
                        .keySet()
                check(Verdict.entries.map { it.name.lowercase() }.containsAll(choices)) { "Missing runtime verdicts for $choices" }
                return Verdict.Accept
            }
        }
    val agent = Agent(model, listOf(stock))
    check(agent.run("赤は何本？") == "12")

    // Use the raw protocol for a separate, host-authorized write.
    val catalog =
        """
        [{"name":"reserve","kind":"action","contractVersion":"v1","parameters":{
            "type":"object","properties":{"sku":{"type":"string"}},"required":["sku"],"additionalProperties":false
        }}]
        """.trimIndent()
    val call = """{"name":"reserve","args":{"sku":"赤🍷"}}"""
    val preview = """{"revision":"v1","summary":"Reserve","changes":{"count":{"before":12,"after":11}}}"""

    // Only a successful claim may cause a write, even when a response also has the expected field.
    fun Turn.exchange(
        receipt: String,
        expectExecution: Boolean = false,
    ) = JsonParser.parseString(step(receipt)).asJsonObject.also {
        check(it.has("execute") == expectExecution) { "Unexpected dispatch in $it" }
    }

    fun Turn.reply(value: String) = exchange("""{"value":$value}""")

    fun Turn.start(saved: String) =
        exchange("""{"value":null,"operation":"shop:reserve:1","journal":{"question":"reserve","saved":$saved}}""")

    Turn.open(catalog).use {
        check(it.start("null").has("generate"))
        val invalid = it.reply("""{"calls":[{"name":"reserve","args":{"sku":12}}]}""")
        check(!invalid.has("review"))
    }
    val pending =
        Turn.open(catalog).use {
            check(it.start("null").has("generate"))
            check(it.reply("""{"calls":[$call]}""").has("review"))
            check(it.reply("\"accept\"").has("preview"))
            check(it.reply(preview).has("approve"))
            it.reply("false").getAsJsonObject("pending")
        }
    Turn.open(0, catalog).use {
        check(it.start(pending.toString()).has("preview"))
        check(it.reply(preview.replace("11", "10"))["stop"].asString == "confirmation_required")
    }
    val claimed =
        Turn.open(0, catalog).use {
            check(it.start(pending.toString()).has("preview"))
            val approved = it.reply(preview)["pending"]
            check(approved == pending)
            val facts = """"authorized":true,"valid":true,"revision":"v1""""
            val claim = it.reply("""{"approved":$approved,$facts}""")["claim"]
            val write = it.exchange("""{"value":{"claimed":$claim,$facts}}""", expectExecution = true)
            check(write["expectedVersion"].asString == "v1")
            check(write["execute"].asJsonArray.single() == JsonParser.parseString(call))
            bottles--
            claim // Drop the response. Only the persisted claim survives.
        }
    Turn.open(0, catalog).use {
        val request = it.start(claimed.toString())
        check(request.has("reconcile"))
        check(it.reply("""{"status":"completed","text":"Reserved"}""")["complete"].asString == "Reserved")
    }
    check(agent.run("赤は何本？") == "11")
    revoke = true
    check(runCatching { agent.run("赤は何本？") }.exceptionOrNull() is SecurityException)
}

fun main() {
    val conflicting = """{"complete":"partial","stop":"max_steps"}"""
    check(runCatching { Wire.request(conflicting) }.isFailure)

    val mixed = """{"complete":"partial","claim":{}}"""
    check(runCatching { Wire.request(mixed) }.isFailure)
    val turn = Turn.open(1, "[]")
    turn.close()
    turn.close()
    check(runCatching { turn.step("{}") }.isFailure)
    check(runCatching { Turn.open(-1, "[]").close() }.isFailure)
    check(runCatching { Turn.open(UInt.MAX_VALUE.toLong() + 1, "[]").close() }.isFailure)
    check(runCatching { Turn.open(1, "invalid").close() }.isFailure)
    inventory()
    scenarios()
    corrections()
    println("Kotlin inventory 12 -> 11, approval, recovery, revocation and ownership passed")
}
