<?php

declare(strict_types=1);

namespace AgentInside\Tests;

use AgentInside\{Agent, ChatCompletions};
use PhpParser\Node;
use PhpParser\Node\Name;
use PHPStan\Analyser\Scope;
use PHPStan\Rules\Rule;
use PHPStan\Rules\RuleErrorBuilder;

/** @implements Rule<Name> */
final class DependencyRule implements Rule
{
    public function getNodeType(): string
    {
        return Name::class;
    }

    public function processNode(Node $node, Scope $scope): array
    {
        $source = $scope->getClassReflection()?->getName();
        $target = $scope->resolveName($node);
        if (!$source || $source === $target || !str_starts_with($target, 'AgentInside\\')) {
            return [];
        }
        // Only the orchestrator may use other SDK classes. Adapters are injected.
        if ($source === Agent::class && $target !== ChatCompletions::class) {
            return [];
        }
        return [RuleErrorBuilder::message("$source must not depend on $target")
            ->identifier('agentInside.dependency')->build()];
    }
}
