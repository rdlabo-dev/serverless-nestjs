# PHP (Experimental)

This source-only prototype has no stable release.

Give the agent the same function your shop already calls. Keep the shop ID
and database connection inside the function. The model supplies only the SKU.

## Try it offline

Target 64-bit PHP 8.2–8.5 with FFI, Composer 2 and Rust 1.100.1.
Start in the repository root on Linux or macOS. No API key is needed.

```sh
composer install --no-dev
sdk/php/bin/agent-inside-build
composer test
```

The tests exercise real Rust decisions with scripted replies. Try the
[Laravel example](../../examples/php-laravel/README.md) to read inventory
from SQLite. The result changes from 12 bottles to 11 after a sale. The
other shop's inventory stays private. A third lookup loses access during review
and stops before querying SQLite or calling the model again.

For an existing app before the first Packagist release, point Composer
at a local checkout of this branch. Replace the path with your checkout.

```sh
composer config repositories.agent-inside path /absolute/path/to/agent-inside
composer require 'agent-inside/core:@dev'
vendor/bin/agent-inside-build
```

Build the library on the target platform during deployment, once per SDK
upgrade. The build command uses the bundled Cargo.lock and requires access
to Cargo dependencies. At run time, PHP loads the matching library
and reads `runtime/include/turn.h` from the Composer package. Keep this
header in the package even if you deploy the library separately and set
`AGENT_INSIDE_LIBRARY` to its absolute path. Never load a library selected
by a request.
The C ABI is private to the matching checkout.

The examples run in a trusted CLI process with `php -d ffi.enable=1`.
Check your deployment's FFI policy before adopting this SDK. If your host
forbids FFI, this binding cannot run there. Avoid enabling it globally
on shared servers.

## Check the SDK

The syntax floor is PHP 8.2. The SDK checks (`composer test`) passed on
Linux arm64 with the native Rust library loaded through FFI on these CLI
builds (NTS):

| PHP | Composer | Additional checks |
| --- | --- | --- |
| 8.2.37 | 2.5.5 | Laravel inventory, PSR-12, PHPStan |
| 8.3.38, 8.4.29, 8.5.14 | 2.9.3 | SDK tests only |

After `composer install` at the repository root, run `composer check` for
PSR-12 formatting, PSR-4 autoloading and PHPStan level 5. The
[dependency rule](../../sdk/php/tests/DependencyRule.php) permits only
`Agent` to reference other SDK classes and keeps the Chat Completions
adapter outside it. This prevents static cycles. Use `composer format`
to apply formatting. The [full check](../../sdk/php/check.sh) runs these
checks. The pinned tools are development dependencies only. Applications
that require the package do not install them.

## Connect a model

In Laravel, use your configured HTTP client to send Chat Completions
requests. Authorization, timeouts and credentials stay in your app.
This example makes model calls when run.

```php
use AgentInside\Agent;
use AgentInside\ChatCompletions;
use Illuminate\Support\Facades\Http;

$model = new ChatCompletions(
    config('services.chat.model'),
    fn(array $payload): array => Http::withToken(config('services.chat.key'))
        ->timeout(30)->post(config('services.chat.url'), $payload)->throw()->json(),
);

$agent = new Agent(model: $model, tools: [$inventory->stock(...)]);
echo $agent->run('How many red bottles do we have?');
```

Use a named function or method with typed `string`, `int` or `bool`
parameters. Nullable optional parameters default to null. Wrap anonymous
functions in `Tool::read($fn, 'stock')`. Return only JSON values suitable for
the model. For a custom model, see the [offline callable](../../examples/php-laravel/inventory.php).
The shared Rust runtime supplies the step limit when you omit `maxSteps`.
A separate reviewer checks each proposed tool call before execution.
Text replies go directly to the caller after a final access check. The host
must decide whether the answer satisfies the request.
When a reviewer flags conflicting arguments, Chat Completions requests
the same tool again. It sends the rejected values as separate untrusted
`rejectedArguments` data for that correction only. The original question
remains the source of the requested value.
An accepted proposal alone cannot approve a write.

## Confirm a change

Supply a [Journal](../../sdk/php/src/Journal.php) for one operation scoped
to the authenticated user and tenant. Use a distinct, stable operation ID
as the business idempotency key. Keep the question and record in trusted
storage and preserve JSON object types when loading them.

```php
use AgentInside\Tool;
use AgentInside\TurnStopped;

$update = Tool::action(
    execute: fn(int $guests, string $expectedVersion, string $idempotencyKey) =>
        $booking->updateOnce($guests, $expectedVersion, $idempotencyKey),
    preview: fn(int $guests) => $booking->quote($guests),
    name: 'updateBooking',
);
$agent = new Agent($model, [$update], contractVersion: 'booking-v1',
    authorize: fn(string $name): bool => $booking->canEdit());

try {
    $answer = $agent->run($question, $journal);
} catch (TurnStopped $stop) {
    if (!$stop->pending) {
        throw $stop;
    }
    // Keep the full pending record on the server. Show only the public quote.
    $quote = $stop->pending->previewResult;
}
```

- Match preview and execution inputs by name, type and required status.
  Input order can differ. Keep `$expectedVersion` and `$idempotencyKey`
  last on the execution method only.
- Return a revision, summary, changes and optional warnings from the quote.
  Present the target, changes and warnings. Keep revision and operation IDs private.
- On explicit consent, load the exact record shown to that person and call
  `$agent->run($question, $journal, approved: $record)`. Never accept a record
  supplied by the browser or model. If the quote changes, show the new
  interruption. On refusal, close the operation in the host.
- Implement `replace` as an atomic compare-and-swap. Verify ownership, expiry
  and current rights in the same transaction before accepting a claim.
  Return false for a stale record. Never return null on a failed load.
- Enforce the version and idempotency key in the service. Return a public
  string receipt or `['status' => 'version_conflict']` for a rejected write.
  After a lost response, keep the claim and resume with the same journal.
  Look up the business ledger in `reconcile`. Return `completed` with public
  `text` only on proof of success, `not_executed` on proof of no effect,
  or `unknown` otherwise. Do not issue a new write to reconstruct a receipt.

The [fixture tests](../../sdk/php/tests/agent.php) use an in-memory journal
for illustration. PHP currently runs synchronous turns and versioned actions.
Streaming, MCP serving, conversation history, budgets and standalone proposal
tools are outside this binding.

## API coverage

Compare the [TypeScript](../typescript/reference.md) and
[Python](../python/reference.md) APIs before porting a workflow.

| Operation | Experimental PHP | TypeScript | Python |
| --- | --- | --- | --- |
| Run a lookup | `(new Agent(...))->run($question)` returns text | `createAgent(...).run(...)` | `Agent(...).run(...)` |
| Define inputs | Named callable or `Tool::read` with scalar parameters | Standard Schema | Typed Python parameters |
| Check access | Agent-level `authorize` receives the tool name | Tool-level `enabled` | Tool-level `enabled` |
| Restrict results | Return only public fields from the callable | `toModelOutput`, `paginate` | `to_model_output`, `paginate` |
| Resume a write | Catch `TurnStopped`, store via `Journal`, pass the approved record to `run` | `resume` with an interrupt | `resume` with an interrupt |
| Stream a turn | Synchronous only | `runStreamed` | `run_streamed` |

PHP also exposes the native protocol through `Turn::open($steps, $catalogJson)`,
`step($receiptJson)` and `close()`.

A raw turn has one owner. Send the catalog once, then one JSON receipt per step.
Close it in a finally block. A raw client must enforce authorization, preserve
claims and supply authenticated facts independently of model output.
