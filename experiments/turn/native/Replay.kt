// JNI uses byte arrays because Java's modified UTF-8 is not JSON UTF-8.
object Replay {
    init { System.loadLibrary("turn_jni") }
    private external fun open(steps: Long, catalog: ByteArray): Long
    private external fun step(handle: Long, receipt: ByteArray): ByteArray?
    private external fun close(handle: Long)

    @JvmStatic fun main(args: Array<String>) {
        val source = System.`in`.bufferedReader(Charsets.UTF_8)
        val turn = open(args.single().toLong(), source.readLine().encodeToByteArray())
        check(turn != 0L)
        try {
            source.forEachLine { input ->
                println(checkNotNull(step(turn, input.encodeToByteArray())).decodeToString(throwOnInvalidSequence = true))
            }
        } finally {
            close(turn)
        }
    }
}
