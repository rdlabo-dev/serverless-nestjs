#!/bin/sh
# Run after eval/turn/build.sh and test/native/check.sh in a clean checkout.
set -eu
cd "$(dirname "$0")/../.."
composer validate --strict
composer install --no-interaction
composer check
composer test
(cd runtime && node ../test/native/check.mjs PHP php -d ffi.enable=1 ../test/native/replay.php)
composer --working-dir=examples/php-laravel validate --strict
composer --working-dir=examples/php-laravel install --no-interaction
composer --working-dir=examples/php-laravel test
sh sdk/php/archive.sh
