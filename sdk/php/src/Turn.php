<?php

declare(strict_types=1);

namespace AgentInside;

use FFI;
use RuntimeException;

/** Experimental. One owner per turn. Keep the library and the PHP host on the same revision. */
final class Turn
{
    private readonly FFI $ffi;
    private ?FFI\CData $handle;

    public static function open(?int $steps, string $catalog): self
    {
        return new self($steps, $catalog);
    }

    private function __construct(?int $steps, string $catalog)
    {
        if (PHP_INT_SIZE !== 8 || ($steps !== null && ($steps < 0 || $steps > 4294967295))) {
            throw new RuntimeException('Expected 64-bit PHP and a uint32 step limit');
        }
        $library = getenv('AGENT_INSIDE_LIBRARY') ?: dirname(__DIR__, 3).'/runtime/target/native/release/libturn_probe.'
            .(PHP_OS_FAMILY === 'Darwin' ? 'dylib' : 'so');
        if (!is_file($library) || !str_starts_with($library, '/')) {
            throw new RuntimeException('Run vendor/bin/agent-inside-build or set AGENT_INSIDE_LIBRARY to an absolute path');
        }
        $header = file_get_contents(dirname(__DIR__, 3).'/runtime/include/turn.h');
        if ($header === false) {
            throw new RuntimeException('Missing Rust turn header');
        }
        // PHP FFI provides stdint and stddef types but has no C preprocessor.
        $this->ffi = FFI::cdef(preg_replace('/^#.*$/m', '', $header), $library);
        $steps ??= $this->ffi->turn_default_steps(); // @phpstan-ignore method.notFound (declared dynamically by FFI::cdef)
        $this->handle = $this->ffi->turn_open($steps, $catalog, strlen($catalog)) // @phpstan-ignore method.notFound (declared dynamically by FFI::cdef)
            ?? throw new RuntimeException('Invalid tool catalog');
    }

    private function __clone()
    {
    }

    public function step(string $receipt): string
    {
        if (!isset($this->handle)) {
            throw new RuntimeException('Closed turn');
        }
        $output = $this->ffi->turn_step($this->handle, $receipt, strlen($receipt)) // @phpstan-ignore method.notFound (declared dynamically by FFI::cdef)
            ?? throw new RuntimeException('Invalid or closed turn');
        return is_string($output) ? $output : FFI::string($output);
    }

    public function close(): void
    {
        if (isset($this->handle)) {
            $this->ffi->turn_close($this->handle); // @phpstan-ignore method.notFound (declared dynamically by FFI::cdef)
            $this->handle = null;
        }
    }

    public function __destruct()
    {
        $this->close();
    }
}
