<?php

declare(strict_types=1);

namespace AgentInside;

use Closure;
use InvalidArgumentException;
use ReflectionFunction;
use ReflectionNamedType;
use stdClass;

final readonly class Tool
{
    private const TYPES = ['int' => 'integer', 'bool' => 'boolean', 'string' => 'string'];

    public string $name;
    public array $parameters;
    public bool $isAction;

    public static function read(callable $execute, ?string $name = null, string $description = ''): self
    {
        return new self($execute(...), null, $name, $description);
    }

    public static function action(callable $execute, callable $preview, string $name, string $description = ''): self
    {
        return new self($execute(...), $preview(...), $name, $description);
    }

    private function __construct(
        private Closure $execute,
        private ?Closure $quote,
        ?string $name,
        public string $description,
    ) {
        $fn = new ReflectionFunction($execute);
        $this->name = $name ?? basename(str_replace('\\', '/', $fn->getName()));
        if (!preg_match('/^[a-zA-Z0-9_-]{1,64}$/D', $this->name)) {
            throw new InvalidArgumentException('Provide a tool name using letters, digits, underscores or hyphens');
        }

        $this->isAction = $quote !== null;
        $this->parameters = self::schema($fn, $this->isAction);
        if ($quote !== null && self::schema(new ReflectionFunction($quote), false) != $this->parameters) {
            throw new InvalidArgumentException('Preview and execute must accept the same named inputs');
        }
    }

    private static function schema(ReflectionFunction $fn, bool $action): array
    {
        $parameters = $fn->getParameters();
        if ($action) {
            foreach (['idempotencyKey', 'expectedVersion'] as $key) {
                $parameter = array_pop($parameters);
                if ($parameter?->getName() !== $key || (string) $parameter->getType() !== 'string'
                    || $parameter->isPassedByReference() || $parameter->isVariadic() || $parameter->isOptional()) {
                    throw new InvalidArgumentException('End the action with string $expectedVersion, string $idempotencyKey');
                }
            }
        }

        $properties = $required = [];
        foreach ($parameters as $parameter) {
            $key = $parameter->getName();
            $type = $parameter->getType();
            if (!$type instanceof ReflectionNamedType || $parameter->isVariadic() || $parameter->isPassedByReference()) {
                throw new InvalidArgumentException("Expected a typed value for $key");
            }
            $kind = self::TYPES[$type->getName()] ?? throw new InvalidArgumentException("Unsupported parameter type for $key");
            if (!$parameter->isOptional()) {
                $required[] = $key;
            } elseif ($parameter->getDefaultValue() !== null || !$type->allowsNull()) {
                throw new InvalidArgumentException("Use a nullable parameter with a null default for $key");
            }
            $properties[$key] = ['type' => $type->allowsNull() ? [$kind, 'null'] : $kind];
        }

        // PHP invokes these parameters by name. Required fields form a set.
        sort($required, SORT_STRING);
        return [
            'type' => 'object',
            'properties' => $properties ?: new stdClass(),
            'required' => $required,
            'additionalProperties' => false,
        ];
    }

    public function validate(stdClass $args): bool
    {
        $fields = (array) $this->parameters['properties'];
        if (array_diff($this->parameters['required'], array_keys((array) $args))) {
            return false;
        }
        foreach ((array) $args as $key => $value) {
            if ((is_int($value) && abs($value) >= 9007199254740992)
                || (is_string($value) && preg_match('//u', $value) !== 1)) {
                return false;
            }
            $kind = $value === null ? 'null' : self::TYPES[get_debug_type($value)] ?? null;
            if (!in_array($kind, (array) ($fields[$key]['type'] ?? []), true)) {
                return false;
            }
        }
        return true;
    }

    public function invoke(stdClass $args, ?string $expectedVersion = null, ?string $idempotencyKey = null): mixed
    {
        if (!$this->validate($args)) {
            throw new InvalidArgumentException("Invalid arguments for $this->name");
        }
        $inputs = (array) $args;
        if ($this->isAction) {
            if (trim($expectedVersion ?? '') === '' || trim($idempotencyKey ?? '') === '') {
                throw new InvalidArgumentException('Action requires an expected version and idempotency key');
            }
            $inputs['expectedVersion'] = $expectedVersion;
            $inputs['idempotencyKey'] = $idempotencyKey;
        }
        return ($this->execute)(...$inputs);
    }

    public function preview(stdClass $args): array
    {
        if (!$this->quote || !$this->validate($args)) {
            throw new InvalidArgumentException("Invalid preview for $this->name");
        }
        return ($this->quote)(...(array) $args);
    }
}
