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

// Rejecting the second read must discard the whole batch, including the accepted first read.
$batchReads = [];
$stock = Tool::read(function (string $sku) use (&$batchReads): int {
    $batchReads[] = $sku;
    return ['red' => 12, 'white' => 4][$sku];
}, 'stock');
$batchModel = function ($question, $request) use (&$batchReads) {
    static $retry = false;
    if (isset($request['review'])) {
        if (($request['review']['args']->sku ?? null) === 'blue') {
            $retry = true;
            return 'retry';
        }
        return 'accept';
    }
    if ($request['evidence']) {
        return ['text' => '12 and 4'];
    }
    check($batchReads === []);
    return ['calls' => [
        ['name' => 'stock', 'args' => ['sku' => 'red']],
        ['name' => 'stock', 'args' => ['sku' => $retry ? 'white' : 'blue']],
    ]];
};
check((new Agent($batchModel, [$stock]))->run('Count red and white separately.') === '12 and 4');
check($batchReads === ['red', 'white']);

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
    // Exercise the two claim guards once, on the otherwise successful write.
    if ($case->expected->writeCount === 1) {
        $allowed = false;
        stopped('thread_conflict', fn () => $agent->run('book', $journal, $pending));
        $allowed = true;
        $journal->lostRace = true;
        stopped('thread_conflict', fn () => $agent->run('book', $journal, $pending));
        $journal->lostRace = false;
        check($attempts === 0);
    }
    $preview = $case->resumedPreview;
    if ($case->expected->requiresNewApproval) {
        stopped('confirmation_required', fn () => $agent->run('book', $journal, $pending));
    } else {
        stopped('outcome_unknown', fn () => $agent->run('book', $journal, $pending));
        check($agent->run('book', $journal) === 'Updated');
    }
    check($attempts === $case->expected->executionCount && $writes === $case->expected->writeCount);
}
require __DIR__.'/chat.php';
require __DIR__.'/correction.php';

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
$lookup = Tool::read(fn (string $sku) => 12, 'stock');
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
    $proposal = null;
    $model = function ($question, $request) use ($scenario, &$allowed, &$reads, $inventory, &$proposal) {
        $evidence = $request['evidence'];
        check(count($evidence) === count($reads));
        foreach ($reads as $index => $sku) {
            check($evidence[$index]['call']['name'] === 'stock');
            check((array) $evidence[$index]['call']['args'] === ['sku' => $sku]);
            check($evidence[$index]['result'] === $inventory[$sku]);
        }
        if (isset($request['review'])) {
            $review = $request['review'];
            if (isset($review['args'])) {
                $review['args'] = (array) $review['args'];
            }
            ksort($review);
            ksort($proposal);
            check($review === $proposal);
            $proposal = null;
            $allowed = $scenario->name !== 'revoked';
            return array_shift($scenario->review);
        }
        check(!array_intersect(['tier', 'view', 'evidence'], array_keys($request['generate'])));
        check($proposal === null);
        $next = array_shift($scenario->generate);
        if (str_starts_with($next, '@')) {
            $proposal = ['name' => 'stock', 'args' => ['sku' => substr($next, 1)]];
            return ['calls' => [$proposal]];
        }
        $proposal = ['text' => $next];
        return $proposal;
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
    check($proposal === null && $reads === $scenario->reads && !$scenario->generate && !$scenario->review);
}
echo "PHP reads and approval fixtures passed\n";
