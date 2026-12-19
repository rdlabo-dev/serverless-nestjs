<?php

declare(strict_types=1);

namespace AgentInside;

use Closure;
use InvalidArgumentException;
use stdClass;
use Throwable;

final readonly class Agent
{
    private Closure $model;
    private ?Closure $authorize;
    /** @var array<string, Tool> */
    private array $tools;

    public function __construct(
        callable $model,
        array $tools,
        private ?string $contractVersion = null,
        ?callable $authorize = null,
        private ?int $maxSteps = null,
    ) {
        $this->model = $model(...);
        $this->authorize = $authorize === null ? null : $authorize(...);
        $registered = [];
        foreach ($tools as $item) {
            $tool = $item instanceof Tool ? $item : Tool::read($item);
            if (isset($registered[$tool->name])) {
                throw new InvalidArgumentException("Duplicate tool: $tool->name");
            }
            if ($tool->isAction && trim($contractVersion ?? '') === '') {
                throw new InvalidArgumentException('Actions require a contract version');
            }
            $registered[$tool->name] = $tool;
        }
        $this->tools = $registered;
    }

    private function allowed(string $name): bool
    {
        return !$this->authorize || ($this->authorize)($name) === true;
    }

    private function tool(string $name): Tool
    {
        if (!isset($this->tools[$name]) || !$this->allowed($name)) {
            throw new TurnStopped('forbidden');
        }
        return $this->tools[$name];
    }

    private static function wire(mixed $data): string
    {
        return json_encode($data, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION);
    }

    /** Apply the Rust projection separately to generation and review. */
    private function evidence(array $readResults, stdClass $projection): array
    {
        $visible = [];
        foreach ((array) $projection as $index => $replacement) {
            $readResult = $readResults[$index];
            $this->tool($readResult['call']->name);
            $readResult['result'] = $replacement ?? $readResult['result'];
            // Never share mutable objects with the next reviewer.
            $copy = json_decode(self::wire($readResult), flags: JSON_THROW_ON_ERROR);
            $visible[(int) $index] = ['call' => (array) $copy->call, 'result' => $copy->result];
        }
        ksort($visible);
        return array_values($visible);
    }

    private function catalog(?Journal $journal): array
    {
        $catalog = [];
        foreach ($this->tools as $tool) {
            if (!$this->allowed($tool->name)) {
                continue;
            }
            $spec = ['name' => $tool->name, 'description' => $tool->description,
                'parameters' => $tool->parameters, 'kind' => $tool->isAction ? 'action' : 'read'];
            if ($tool->isAction) {
                if (!$journal) {
                    throw new InvalidArgumentException('Actions require a journal');
                }
                $spec['contractVersion'] = $this->contractVersion;
            }
            $catalog[$tool->name] = $spec;
        }
        return $catalog;
    }

    private function modelInput(stdClass $request, stdClass $generation, array $readResults): array
    {
        if (isset($request->review)) {
            $reviewPlan = $generation->view->review;
            return [
                'review' => (array) $request->review,
                'rubric' => $request->rubric,
                'evidence' => $this->evidence($readResults, $reviewPlan),
            ];
        }
        $generate = array_intersect_key((array) $generation, array_flip([
            'system', 'tools', 'maxParallelReads', 'replies', 'required', 'rejectedArguments',
        ]));
        return ['generate' => $generate, 'evidence' => $this->evidence($readResults, $generation->view->generation)];
    }

    /** Recheck access whenever a model receives a definition. */
    private function offeredTools(array $toolNames, array $catalog): array
    {
        $tools = [];
        foreach ($toolNames as $name) {
            $this->tool($name);
            $spec = $catalog[$name];
            unset($spec['contractVersion']);
            $tools[] = $spec;
        }
        return $tools;
    }

    private function write(Tool $tool, stdClass $args, string $revision, string $operationId): array
    {
        try {
            $result = $tool->invoke($args, $revision, $operationId);
            if ($result === ['status' => 'version_conflict']) {
                return $result;
            }
            if (!is_string($result)) {
                throw new InvalidArgumentException('Expected a public receipt');
            }
            // Encoding can fail after a successful write. Reconcile before retrying.
            self::wire($result);
            return [$result];
        } catch (Throwable $e) {
            throw new TurnStopped('outcome_unknown', previous: $e);
        }
    }

    private function execute(stdClass $request, ?string $claimedOperation, array &$readResults): array
    {
        $receipt = ['value' => [], 'resultBytes' => []];
        foreach ($request->execute as $call) {
            $tool = $this->tool($call->name);
            if ($tool->isAction) {
                if ($claimedOperation === null || !isset($request->expectedVersion)) {
                    throw new TurnStopped('thread_conflict');
                }
                return ['value' => $this->write($tool, $call->args, $request->expectedVersion, $claimedOperation)];
            }
            $encoded = self::wire($tool->invoke($call->args));
            $snapshot = json_decode($encoded, flags: JSON_THROW_ON_ERROR);
            $receipt['resultBytes'][] = strlen($encoded);
            $receipt['value'][] = $snapshot;
            $readResults[] = ['call' => $call, 'result' => $snapshot];
        }
        return $receipt;
    }

    private function stop(stdClass $request, ?Journal $journal, ?stdClass $savedOperation): never
    {
        $pending = $request->pending ?? null;
        if ($pending !== null) {
            $this->tool($pending->call->name);
            if (!$journal?->replace($savedOperation, $pending)) {
                throw new TurnStopped('thread_conflict');
            }
        }
        throw new TurnStopped($request->stop, $pending);
    }

    /** Supply the exact server-side record selected by an explicit human decision. */
    public function run(string $question, ?Journal $journal = null, ?stdClass $approved = null): string
    {
        $catalog = $this->catalog($journal);
        $turn = Turn::open($this->maxSteps, self::wire(array_values($catalog)));
        $savedOperation = $journal?->load();
        $operationId = $journal?->operation();
        if ($approved && !$savedOperation) {
            throw new TurnStopped('thread_conflict');
        }
        $receipt = ['value' => null, 'maxParallelReads' => 2];
        if ($journal) {
            $receipt['operation'] = $operationId;
            $receipt['journal'] = ['question' => $question, 'saved' => $savedOperation];
        }
        $generation = null;
        $readResults = [];
        $operationClaimed = false;
        $usedToolNames = [];
        while (true) {
            $request = json_decode($turn->step(self::wire($receipt)), flags: JSON_THROW_ON_ERROR);
            if (isset($request->generate) || isset($request->review)) {
                $generation = $request->generate ?? $generation ?? throw new TurnStopped('invalid_request');
                $input = $this->modelInput($request, $generation, $readResults);
                $value = ($this->model)($question, $input, $this->offeredTools($generation->tools, $catalog));
            } elseif (isset($request->preview)) {
                $call = $request->preview;
                $value = $this->tool($call->name)->preview($call->args);
            } elseif (isset($request->approve)) {
                $this->tool($request->approve->name);
                $value = $approved === null ? false : ['approved' => $approved,
                    'authorized' => true, 'valid' => true, 'revision' => $request->previewResult->revision];
            } elseif (isset($request->claim)) {
                $claim = $request->claim;
                $this->tool($claim->call->name);
                $operationClaimed = $journal->replace($savedOperation, $claim);
                $value = $operationClaimed ? ['claimed' => $claim, 'authorized' => true, 'valid' => true,
                    'revision' => $claim->previewResult->revision] : false;
            } elseif (isset($request->reconcile)) {
                $this->tool($request->reconcile->name);
                $usedToolNames[$request->reconcile->name] = true;
                $value = $journal->reconcile($request->reconcile);
            } elseif (isset($request->execute)) {
                $receipt = $this->execute($request, $operationClaimed ? $operationId : null, $readResults);
                foreach ($request->execute as $call) {
                    $usedToolNames[$call->name] = true;
                }
                continue;
            } elseif (isset($request->complete)) {
                foreach ($usedToolNames as $name => $_) {
                    $this->tool((string) $name);
                }
                return $request->complete;
            } else {
                $this->stop($request, $journal, $savedOperation);
            }
            $receipt = ['value' => $value];
        }
    }
}
