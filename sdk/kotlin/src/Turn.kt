package dev.agentinside

/** One owner per turn. Use with Kotlin's use { ... } to release the native handle. */
class Turn private constructor(
    private var handle: Long,
) : AutoCloseable {
    companion object {
        internal fun open(catalogJSON: String): Turn = open(Native.defaultSteps(), catalogJSON)

        fun open(
            steps: Long,
            catalogJSON: String,
        ): Turn {
            require(steps in 0L..UInt.MAX_VALUE.toLong())
            val handle = Native.open(steps, catalogJSON.encodeToByteArray(throwOnInvalidSequence = true))
            require(handle != 0L) { "Invalid tool catalog" }
            return Turn(handle)
        }
    }

    @Synchronized
    fun step(receiptJSON: String): String {
        check(handle != 0L) { "Closed turn" }
        val bytes = Native.step(handle, receiptJSON.encodeToByteArray(throwOnInvalidSequence = true))
        return checkNotNull(bytes) { "Invalid receipt or finished turn" }.decodeToString(throwOnInvalidSequence = true)
    }

    @Synchronized
    override fun close() {
        if (handle != 0L) {
            Native.close(handle)
            handle = 0L
        }
    }
}
