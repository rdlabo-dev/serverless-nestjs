"""Run results and provider responses shared by the Python host and adapters."""

import uuid
from dataclasses import dataclass, field


@dataclass(frozen=True)
class Usage:
    input_tokens: int | None
    output_tokens: int | None
    total_tokens: int | None
    cost: float | None
    calls: tuple = field(default=(), compare=False)


@dataclass(frozen=True)
class Result:
    text: str | None
    finish_reason: str
    usage: Usage
    run_id: str = field(default_factory=lambda: str(uuid.uuid4()), compare=False)
    error_code: str | None = None
    retry_after_ms: int | None = None
    output: object = None
    proposal: dict | None = None
    approval_id: str | None = None
    trace: tuple = field(default=(), compare=False, repr=False)

    @property
    def status(self) -> str:
        if self.finish_reason in ("confirmation_required", "proposal"):
            return "interrupted"
        if self.finish_reason in ("completed", "max_steps", "budget_exceeded", "cancelled"):
            return self.finish_reason
        return "error"


@dataclass(frozen=True)
class Metered:
    value: object
    tokens: int | None
    charge: dict | None = None


@dataclass(frozen=True)
class ProviderFailure:
    reason: str | None = None
    retry_after_ms: int | None = None
    replay_safe: bool = False
    status: int | None = None
    code: str | None = None
