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
    val required: String? = null,
    val rejectedSku: String? = null,
)

enum class Verdict { Accept, Retry, Arguments, Lookup, Clarify, Blocked }

interface Model {
    fun generate(prompt: Prompt): Proposal

    fun review(
        prompt: Prompt,
        proposal: Proposal,
    ): Verdict
}
