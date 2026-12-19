<?php

declare(strict_types=1);

use AgentInside\{Agent, Journal, Tool, TurnStopped};

require __DIR__.'/../../../vendor/autoload.php';

function check(bool $ok): void
{
    if (!$ok) {
        throw new RuntimeException('Unexpected result at line '.debug_backtrace()[0]['line']);
    }
}

function stopped(string $reason, callable $run): ?stdClass
{
    try {
        $run();
    } catch (TurnStopped $error) {
        check($error->getMessage() === $reason);
        return $error->pending;
    }
    throw new RuntimeException("Expected $reason");
}

$cases = json_decode(file_get_contents(__DIR__.'/../../../eval/turn/cases.json'), true, flags: JSON_THROW_ON_ERROR);
foreach (array_slice($cases, 0, 2) as $case) {
    $calls = [];
    $stock = Tool::read(function (string $sku) use (&$calls): int {
        $calls[] = "stock:$sku";
        return ['red' => 12, 'white' => 4][$sku];
    }, 'stock');
    $model = function ($q, $request) use ($case) {
        static $i = 0, $j = 0;
        return isset($request['review']) ? $case['reviews'][$j++][1] : $case['steps'][$i++];
    };
    check((new Agent($model, [$stock]))->run($case['question']) === $case['text']);
    check($calls === $case['calls']);
}

final class MemoryJournal implements Journal
{
    public ?stdClass $record = null;
    public bool $lostRace = false;
    public function operation(): string
    {
        return 'shop:booking:1';
    }
    public function load(): ?stdClass
    {
        return $this->record;
    }
    public function replace(?stdClass $previous, stdClass $next): bool
    {
        if ($this->lostRace || $previous !== $this->record) {
            return false;
        }
        $this->record = $next;
        return true;
    }
    public function reconcile(stdClass $call): array
    {
        return ['status' => 'completed', 'text' => 'Updated'];
    }
}

$fixture = json_decode(file_get_contents(__DIR__.'/../../../test/fixtures/tool-contract/approval.v1.json'), flags: JSON_THROW_ON_ERROR);
foreach ($fixture->cases as $case) {
    $journal = new MemoryJournal();
    $attempts = $writes = 0;
    $preview = $fixture->initialPreview;
    $allowed = true;
    $action = Tool::action(
        function (string $reservationId, int $guests, string $expectedVersion, string $idempotencyKey) use (&$attempts, &$writes, $case): string|array {
            check([$reservationId, $guests, $expectedVersion, $idempotencyKey] === ['123', 4, 'v1', 'shop:booking:1']);
            ++$attempts;
            if (($case->versionAtWrite ?? 'v1') !== $expectedVersion) {
                return ['status' => 'version_conflict'];
            }
            ++$writes;
            throw new RuntimeException('Disconnected after commit');
        },
        function (string $reservationId, int $guests) use (&$preview): array { return (array) $preview; },
        $fixture->tool
    );
    $model = function ($q, $request) use ($fixture) {
        check(!str_contains(json_encode($request), 'shop:booking'));
        return isset($request['review']) ? 'accept' : ['calls' => [['name' => $fixture->tool, 'args' => $fixture->input]]];
    };
    $agent = new Agent($model, [$action], '1', function () use (&$allowed) { return $allowed; });
    $pending = stopped('confirmation_required', fn () => $agent->run('book', $journal));
    check($pending !== null && $attempts === 0);
    $allowed = false;
    stopped('thread_conflict', fn () => $agent->run('book', $journal, $pending));
    $allowed = true;
    $journal->lostRace = true;
    stopped('thread_conflict', fn () => $agent->run('book', $journal, $pending));
    $journal->lostRace = false;
    $preview = $case->resumedPreview;
    if ($case->expected->requiresNewApproval) {
        stopped('confirmation_required', fn () => $agent->run('book', $journal, $pending));
    } else {
        stopped('outcome_unknown', fn () => $agent->run('book', $journal, $pending));
        check($agent->run('book', $journal) === 'Updated');
    }
    check($attempts === $case->expected->executionCount && $writes === $case->expected->writeCount);
}
echo "PHP reads and approval fixtures passed\n";

require __DIR__."/chat.php";
$replies = [
    completion('stock', '{"sku":"red"}'),
    completion('decide', '{"choice":"accept"}'),
    ['choices' => [['finish_reason' => 'stop', 'message' => ['content' => '12 bottles']]]],
    completion('decide', '{"choice":"accept"}'),
];
$chat = new AgentInside\ChatCompletions('fixture', function ($payload) use (&$replies) {
    check(!str_contains(json_encode($payload), 'hiddenTool'));
    return array_shift($replies);
});
$hidden = Tool::read(fn () => throw new LogicException(), 'hiddenTool');
$lookup = Tool::read(fn (string $sku) => 12, 'stock');
check((new Agent($chat, [$lookup, $hidden], authorize: fn ($name) => $name !== 'hiddenTool'))
    ->run('Stock?') === '12 bottles');
check($replies === []);

// A role can change while the reviewer is running.
$allowed = true;
$checks = function () use (&$allowed) { return $allowed; };
$revoke = function ($question, $request) use (&$allowed) {
    if (isset($request['review'])) {
        if (isset($request['review']['text'])) {
            $allowed = false;
        }
        return 'accept';
    }
    return $request['evidence'] ? ['text' => '12'] : ['calls' => [['name' => 'stock','args' => ['sku' => 'red']]]];
};
$agent = new Agent($revoke, [$lookup], authorize: $checks);
stopped('forbidden', fn () => $agent->run('How many?'));

$raw = AgentInside\Turn::open(1, '[]');
check(isset(json_decode($raw->step('{"value":null}'))->generate));
$raw->close();
$raw->close();
try {
    $raw->step('{"value":null}');
    check(false);
} catch (RuntimeException $closed) {
    check($closed->getMessage() === 'Closed turn');
}

$scenarios = file_get_contents(__DIR__.'/../../../test/fixtures/tool-contract/agent-reads.v1.json');
foreach (json_decode($scenarios, flags: JSON_THROW_ON_ERROR) as $scenario) {
    $inventory = ['red' => 12, 'white' => 4];
    $reads = [];
    $allowed = true;
    $stock = Tool::read(function (string $sku) use (&$reads, $inventory): int {
        $reads[] = $sku;
        return $inventory[$sku];
    }, 'stock');
    $model = function ($question, $request) use ($scenario, &$allowed, &$reads, $inventory) {
        $evidence = $request['evidence'];
        check(count($evidence) === count($reads));
        foreach ($reads as $index => $sku) {
            check($evidence[$index]['call']['name'] === 'stock');
            check((array) $evidence[$index]['call']['args'] === ['sku' => $sku]);
            check($evidence[$index]['result'] === $inventory[$sku]);
        }
        if (isset($request['review'])) {
            $allowed = $scenario->name !== 'revoked';
            return array_shift($scenario->review);
        }
        check(!array_intersect(['tier', 'view', 'evidence'], array_keys($request['generate'])));
        $next = array_shift($scenario->generate);
        return str_starts_with($next, '@')
            ? ['calls' => [['name' => 'stock', 'args' => ['sku' => substr($next, 1)]]]]
            : ['text' => $next];
    };
    $authorize = function () use (&$allowed) {
        return $allowed;
    };
    $agent = new Agent($model, [$stock], authorize: $authorize, maxSteps: null);
    if ($scenario->name === 'revoked') {
        stopped('forbidden', fn () => $agent->run('Stock?'));
    } else {
        $expected = end($scenario->generate);
        check($agent->run('Stock?') === $expected);
    }
    check($reads === $scenario->reads && !$scenario->generate && !$scenario->review);
}
require __DIR__.'/correction.php';
