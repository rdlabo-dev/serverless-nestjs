package dev.agentinside

internal object Native {
    init {
        System.loadLibrary("inside_kotlin")
    }

    external fun defaultSteps(): Long

    external fun open(
        steps: Long,
        catalog: ByteArray,
    ): Long

    external fun step(
        handle: Long,
        receipt: ByteArray,
    ): ByteArray?

    external fun close(handle: Long)
}
