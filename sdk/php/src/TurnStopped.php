<?php

declare(strict_types=1);

namespace AgentInside;

use RuntimeException;
use stdClass;

final class TurnStopped extends RuntimeException
{
    public function __construct(string $reason, public readonly ?stdClass $pending = null, ?\Throwable $previous = null)
    {
        parent::__construct($reason, 0, $previous);
    }
}
