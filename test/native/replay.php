<?php

declare(strict_types=1);

use AgentInside\Turn;

require __DIR__.'/../../vendor/autoload.php';

$turn = Turn::open((int) $argv[1], trim(fgets(STDIN)));
while (($line = fgets(STDIN)) !== false) {
    echo $turn->step($line), PHP_EOL;
}
$turn->close();
