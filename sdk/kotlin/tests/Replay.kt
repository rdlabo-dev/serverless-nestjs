package dev.agentinside

fun main(args: Array<String>) {
    val source = System.`in`.bufferedReader(Charsets.UTF_8)
    Turn.open(args.single().toLong(), source.readLine()).use { turn ->
        source.forEachLine { println(turn.step(it)) }
    }
}
