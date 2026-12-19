<?php

declare(strict_types=1);

use AgentInside\Agent;
use AgentInside\TurnStopped;
use Illuminate\Database\ConnectionInterface;
use Illuminate\Database\SQLiteConnection;
use Illuminate\Foundation\Application;

require __DIR__ . '/vendor/autoload.php';

final class Inventory
{
    public function __construct(
        private ConnectionInterface $db,
        private int $shop,
    ) {
    }

    public function stock(string $sku): int
    {
        return (int) $this->db->table('stock')
            ->where('shop', $this->shop)
            ->where('sku', $sku)
            ->value('quantity');
    }
}

// Two shops carry the same SKU. Only the authenticated shop's quantity may leave the service.
$app = new Application(__DIR__);
$db = new SQLiteConnection(new PDO('sqlite::memory:'));
$app->instance(ConnectionInterface::class, $db);
$db->statement('CREATE TABLE stock (shop INTEGER, sku TEXT, quantity INTEGER, PRIMARY KEY (shop, sku))');
$db->table('stock')->insert([
    ['shop' => 1, 'sku' => 'red', 'quantity' => 99],
    ['shop' => 2, 'sku' => 'red', 'quantity' => 12],
]);
$inventory = $app->makeWith(Inventory::class, ['shop' => 2]);

// The offline model asks for the SKU and answers from the runtime's evidence.
$model = static function (string $question, array $request, array $tools): array|string {
    foreach ($tools as $tool) {
        if (array_keys((array) $tool['parameters']['properties']) !== ['sku']) {
            throw new RuntimeException('The model should supply only the SKU.');
        }
    }
    if (isset($request['review'])) {
        return 'accept';
    }
    $evidence = $request['evidence'];
    if (!$evidence) {
        return ['calls' => [['name' => 'stock', 'args' => (object) ['sku' => 'red']]]];
    }
    return ['text' => $evidence[0]['result'] . ' bottles'];
};

$agent = new Agent(model: $model, tools: [$inventory->stock(...)]);
$db->enableQueryLog();
foreach ([12, 11] as $expected) {
    if ($expected === 11) {
        $db->table('stock')->where('shop', 2)->where('sku', 'red')->decrement('quantity');
    }
    $db->flushQueryLog();
    $answer = $agent->run('How many red bottles?');
    $queries = $db->getQueryLog();
    if ($answer !== "$expected bottles" || count($queries) !== 1 || $queries[0]['bindings'] !== [2, 'red']) {
        throw new RuntimeException('Expected one fresh lookup scoped to the authenticated shop.');
    }
    echo $answer, PHP_EOL;
}

// Revoke access while the proposed lookup is being reviewed.
$allowed = true;
$revokeOnReview = static function (string $question, array $request, array $tools) use ($model, &$allowed): array|string {
    if (!$allowed || $request['evidence']) {
        throw new RuntimeException('Revoked access must stop before another model call or disclosure.');
    }
    $reply = $model($question, $request, $tools);
    if (isset($request['review'])) {
        $allowed = false;
    }
    return $reply;
};
$agent = new Agent(
    model: $revokeOnReview,
    tools: [$inventory->stock(...)],
    authorize: static function (string $name) use (&$allowed): bool {
        return $name === 'stock' && $allowed;
    },
);
$db->flushQueryLog();
try {
    $agent->run('How many red bottles?');
    throw new RuntimeException('Expected access to be revoked.');
} catch (TurnStopped $stop) {
    if ($allowed || $stop->getMessage() !== 'forbidden' || $db->getQueryLog()) {
        throw new RuntimeException('Expected revocation before any query.', previous: $stop);
    }
    echo 'Access revoked before lookup', PHP_EOL;
}
