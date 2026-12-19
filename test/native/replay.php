<?php
declare(strict_types=1);

use AgentInside\NativeTurn;

require __DIR__.'/../../vendor/autoload.php';

$turn = new NativeTurn((int) $argv[1], trim(fgets(STDIN)));
while (($line = fgets(STDIN)) !== false) {
    echo $turn->step($line), PHP_EOL;
}
