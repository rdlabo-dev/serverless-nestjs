package inventory

import dev.agentinside.Agent
import dev.agentinside.Answer
import dev.agentinside.Lookup
import dev.agentinside.Model
import dev.agentinside.Prompt
import dev.agentinside.Proposal
import dev.agentinside.Read
import dev.agentinside.Verdict

private object OfflineModel : Model {
    override fun generate(prompt: Prompt): Proposal {
        check(prompt.tools == listOf("stock"))
        if (prompt.evidence.isEmpty()) return Lookup("stock", "red")
        val row = prompt.evidence.single()
        check(row.call == Lookup("stock", "red") && row.count != 99)
        return Answer("${row.count} bottles")
    }

    override fun review(
        prompt: Prompt,
        proposal: Proposal,
    ): Verdict {
        check(prompt.evidence.none { it.count == 99 })
        return Verdict.Accept
    }
}

fun main() {
    val stock = mutableMapOf(("north" to "red") to 12, ("south" to "red") to 99)
    val signedInShop = "north"
    var reads = 0

    fun count(sku: String): Int {
        reads++
        return stock.getValue(signedInShop to sku)
    }

    val agent = Agent(OfflineModel, listOf(Read("stock", execute = ::count)))
    val question = "How many red bottles?"
    val before = agent.run(question)
    check(before == "12 bottles" && reads == 1)
    // The checkout records the sale outside the agent.
    val item = signedInShop to "red"
    stock[item] = stock.getValue(item) - 1
    val after = agent.run(question)
    check(after == "11 bottles" && reads == 2)
    println("$before -> $after")
}
