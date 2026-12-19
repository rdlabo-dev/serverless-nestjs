<?php

declare(strict_types=1);

namespace AgentInside;

use stdClass;

/** Bind to one authenticated principal, tenant and operation. Keep JSON objects intact. */
interface Journal
{
    public function operation(): string;

    /** Null only if the operation has never been recorded. */
    public function load(): ?stdClass;

    /** Atomically compare and persist. Recheck permission and expiry before claiming. */
    public function replace(?stdClass $previous, stdClass $next): bool;

    /** Return a business receipt with status and, for completed writes, public text. */
    public function reconcile(stdClass $call): array;
}
