#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/source/runtime" "$work/source/sdk/php" "$work/app"
cp composer.json LICENSE "$work/source/"
cp -R runtime/Cargo.toml runtime/Cargo.lock runtime/include runtime/src "$work/source/runtime/"
cp -R sdk/php/bin sdk/php/src "$work/source/sdk/php/"
cd "$work/source"
composer archive --format=zip --dir="$work" --file=distribution
cd "$work/app"
php -r '
$package = json_decode(file_get_contents("../source/composer.json"), true, flags: JSON_THROW_ON_ERROR);
$package["version"] = "dev-main";
$package["dist"] = ["type"=>"zip", "url"=>"file://".realpath("../distribution.zip")];
echo json_encode(["repositories"=>[["type"=>"package","package"=>$package]],
    "require"=>["agent-inside/core"=>"dev-main"]], JSON_THROW_ON_ERROR);
' > composer.json
composer install --no-interaction
test -s vendor/agent-inside/core/runtime/include/turn.h
vendor/bin/agent-inside-build
unset AGENT_INSIDE_LIBRARY
php -d ffi.enable=1 -r '
require "vendor/autoload.php";
$model = fn($q, $r) => isset($r["review"]) ? "accept" : ["text"=>"Ready"];
if ((new AgentInside\Agent($model, []))->run("Ready?") !== "Ready") exit(1);
'
