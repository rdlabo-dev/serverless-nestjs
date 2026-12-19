import dev.agentinside.Native

object Replay {
    @JvmStatic fun main(args: Array<String>) {
        val source = System.`in`.bufferedReader(Charsets.UTF_8)
        val turn = Native.open(args.single().toLong(), source.readLine().encodeToByteArray())
        check(turn != 0L)
        try {
            source.forEachLine { input ->
                println(checkNotNull(Native.step(turn, input.encodeToByteArray())).decodeToString(throwOnInvalidSequence = true))
            }
        } finally {
            Native.close(turn)
        }
    }
}
