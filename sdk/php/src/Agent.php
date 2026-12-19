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
        private int $maxSteps = 5,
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
    private function evidence(array $rows, stdClass $plan): array
    {
        $visible = [];
        foreach ((array) $plan as $index => $replacement) {
            $row = $rows[$index];
            $this->tool($row['call']->name);
            $row['result'] = $replacement ?? $row['result'];
            // Never share mutable objects with the next reviewer.
            $copy = json_decode(self::wire($row), flags: JSON_THROW_ON_ERROR);
            $visible[(int) $index] = ['call' => (array) $copy->call, 'result' => $copy->result];
        }
        ksort($visible);
        return array_values($visible);
    }

    /** Supply the exact server-side record selected by an explicit human decision. */
    public function run(string $question, ?Journal $journal = null, ?stdClass $approved = null): string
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
        $turn = Turn::open($this->maxSteps, self::wire(array_values($catalog)));
        $saved = $journal?->load();
        $operation = $journal?->operation();
        if ($approved && !$saved) {
            throw new TurnStopped('thread_conflict');
        }
        $receipt = ['value' => null, 'maxParallelReads' => 2];
        if ($journal) {
            $receipt['operation'] = $operation;
            $receipt['journal'] = ['question' => $question, 'saved' => $saved];
        }
        $offered = [];
        $plan = null;
        $rows = [];
        $claimed = false;
        $used = [];
        while (true) {
            $request = json_decode($turn->step(self::wire($receipt)), flags: JSON_THROW_ON_ERROR);
            $receipt = [];
            if (isset($request->generate) || isset($request->review)) {
                if (isset($request->generate)) {
                    $generate = (array) $request->generate;
                    $plan = $generate['view'];
                    $offered = [];
                    foreach ($generate['tools'] as $name) {
                        $this->tool($name);
                        $spec = $catalog[$name];
                        unset($spec['contractVersion']);
                        $offered[] = $spec;
                    }
                    unset($generate['view'], $generate['evidence']);
                    $evidence = $this->evidence($rows, $plan->generation);
                    $input = ['generate' => $generate, 'evidence' => $evidence];
                } else {
                    if ($plan === null) {
                        throw new TurnStopped('invalid_request');
                    }
                    foreach ($offered as $spec) {
                        $this->tool($spec['name']);
                    }
                    $input = ['review' => (array) $request->review, 'rubric' => $request->rubric,
                        'evidence' => $this->evidence($rows, $plan->review)];
                }
                $value = ($this->model)($question, $input, $offered);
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
                $claimed = $journal->replace($saved, $claim);
                $value = $claimed ? ['claimed' => $claim, 'authorized' => true, 'valid' => true,
                    'revision' => $claim->previewResult->revision] : false;
            } elseif (isset($request->reconcile)) {
                $this->tool($request->reconcile->name);
                $used[$request->reconcile->name] = true;
                $value = $journal->reconcile($request->reconcile);
            } elseif (isset($request->execute)) {
                $value = [];
                foreach ($request->execute as $call) {
                    $tool = $this->tool($call->name);
                    $used[$call->name] = true;
                    if ($tool->isAction) {
                        if (!$claimed || !isset($request->expectedVersion)) {
                            throw new TurnStopped('thread_conflict');
                        }
                        try {
                            $result = $tool->invoke($call->args, $request->expectedVersion, $operation);
                            $value = $result === ['status' => 'version_conflict'] ? $result : [$result];
                            self::wire($value);
                            if (!is_string($result) && $result !== ['status' => 'version_conflict']) {
                                throw new InvalidArgumentException('Expected a public receipt');
                            }
                        } catch (Throwable $e) {
                            throw new TurnStopped('outcome_unknown', previous: $e);
                        }
                        break;
                    }
                    $result = $tool->invoke($call->args);
                    $encoded = self::wire($result);
                    $receipt['resultBytes'][] = strlen($encoded);
                    $result = json_decode($encoded, flags: JSON_THROW_ON_ERROR);
                    $value[] = $result;
                    $rows[] = ['call' => $call, 'result' => $result];
                }
            } elseif (isset($request->complete)) {
                foreach ($used as $name => $_) {
                    $this->tool((string) $name);
                }
                return $request->complete;
            } else {
                $pending = $request->pending ?? null;
                if ($pending) {
                    $this->tool($pending->call->name);
                }
                if ($pending && !$journal->replace($saved, $pending)) {
                    throw new TurnStopped('thread_conflict');
                }
                throw new TurnStopped($request->stop, $pending);
            }
            $receipt['value'] = $value;
        }
    }
}
