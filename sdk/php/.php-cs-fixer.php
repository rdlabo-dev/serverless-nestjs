<?php

declare(strict_types=1);

use PhpCsFixer\Config;
use PhpCsFixer\Finder;

$files = Finder::create()
    ->in([__DIR__.'/src', __DIR__.'/tests'])
    ->append([__FILE__, __DIR__.'/../../test/native/replay.php', __DIR__.'/../../examples/php-laravel/inventory.php']);

return (new Config())->setRules(['@PSR12' => true])->setFinder($files);
