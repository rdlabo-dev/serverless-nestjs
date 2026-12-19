<?php

declare(strict_types=1);

use AgentInside\{Agent, ChatCompletions, Tool};

$fixtures = file_get_contents(__DIR__.'/../../../test/fixtures/tool-contract/argument-correction.v1.json');
foreach (json_decode($fixtures, true, flags: JSON_THROW_ON_ERROR) as $case) {
    $reads = [];
    $stock = Tool::read(function (string $sku) use (&$reads): int {
        $reads[] = $sku;
        return ['red' => 12, 'white' => 4][$sku];
    }, 'stock');

    $attempts = 0;
    $reviews = 0;
    $post = function (array $payload) use ($case, &$attempts, &$reviews): array {
        check(!str_contains(json_encode($payload, JSON_THROW_ON_ERROR), 'hiddenTool'));
        $messages = $payload['messages'];
        if ($payload['model'] === 'judge') {
            ++$reviews;
            $state = json_decode($messages[1]['content'], true, flags: JSON_THROW_ON_ERROR);
            check(!isset($state['rejectedArguments']));
            check($state['proposal']['name'] === 'stock');
            $sku = $state['proposal']['args']['sku'];
            $choice = $sku !== $state['question'] ? 'arguments' : 'accept';
            return completion('decide', json_encode(['choice' => $choice], JSON_THROW_ON_ERROR));
        }

        $question = $messages[1]['content'];
        ++$attempts;
        $data = isset($messages[2]) ? json_decode($messages[2]['content'], true, flags: JSON_THROW_ON_ERROR) : null;
        if ($data === null) {
            check($attempts === 1);
            check(count($messages) === 2 && !isset($payload['tool_choice']));
            $sku = $case['initialSku'];
        } elseif (isset($data['rejectedArguments'])) {
            check(isset($messages[2]) && $messages[2]['role'] === 'user');
            check($data === ['rejectedArguments' => ['sku' => $case['initialSku']]]);
            check($data['rejectedArguments']['sku'] !== $question);
            check(count($messages) === 3 && $question === $case['question']);
            check($payload['tool_choice']['function']['name'] === 'stock');
            check($payload['parallel_tool_calls'] === false);
            $sku = $question;
        } else {
            check(count($messages) === 3 && !isset($payload['tool_choice']));
            check(array_keys($data) === ['evidence']);
            $text = $data['evidence'][0]['result'].' bottles';
            return ['choices' => [['finish_reason' => 'stop', 'message' => ['content' => $text]]]];
        }
        return completion('stock', json_encode(['sku' => $sku], JSON_THROW_ON_ERROR));
    };
    $hidden = Tool::read(fn () => throw new LogicException(), 'hiddenTool');
    $agent = new Agent(new ChatCompletions('small', $post, 'judge'), [$stock, $hidden], authorize: fn ($name) => $name === 'stock');
    $answer = $agent->run($case['question']);
    check($answer === ($case['question'] === 'red' ? '12 bottles' : '4 bottles'));
    check($reads === [$case['question']] && $attempts === 3 && $reviews === 2);
}
