# Changelog

## 0.1.0

This is the first stable npm release of Agent Inside. Define a tool once and use it in an in-app assistant and an MCP server.

### Choose your packages

- [Core](https://www.npmjs.com/package/@agent-inside/core/v/0.1.0) runs tools, streams replies, tracks usage and supports approval and recovery. Start with `npm install @agent-inside/core@0.1.0`. A custom provider needs neither AI SDK nor Zod.
- [MCP](https://www.npmjs.com/package/@agent-inside/mcp/v/0.1.0) serves shared tools over Streamable HTTP. [Auth](https://www.npmjs.com/package/@agent-inside/auth/v/0.1.0) adds personal access tokens and OAuth integration.
- [OpenTelemetry](https://www.npmjs.com/package/@agent-inside/otel/v/0.1.0) connects execution to your telemetry setup. [NestJS](https://www.npmjs.com/package/@agent-inside/nestjs/v/0.1.0) registers agents and MCP servers for dependency injection.

### Execution and adoption

- A user correction can redirect a lookup during review. Read review considers partial evidence and the meaning of supplied arguments. OpenAI Chat and Responses request a single local tool call when the runtime allows one per step.
- Auth supports configurable personal token lifetimes, including fractional days. The default choices remain 7, 30 and 90 days. The MySQL adapter can record last use and show recently expired personal tokens. History never extends access or changes OAuth lifetimes.
- The runtime returns action receipts directly. Keep permissions and checks for current business state in the host. Use durable execution keys when a write must survive a restart.
- Moving from a source preview or alpha build? Replace local archives with matching 0.1.0 packages. MCP, NestJS and OpenTelemetry require Core 0.1.0. Review [peer dependencies](https://github.com/rdlabo-dev/agent-inside/blob/v0.1.0/docs/README.md#compatibility-before-10) and test stored snapshots and pending approvals before switching traffic. Keep snapshots private and preserve them unchanged.
- The original Serverless NestJS example remains available under [examples/serverless-nestjs](https://github.com/rdlabo-dev/agent-inside/tree/v0.1.0/examples/serverless-nestjs).

[Getting started](https://github.com/rdlabo-dev/agent-inside/tree/v0.1.0#readme) · [Examples](https://github.com/rdlabo-dev/agent-inside/tree/v0.1.0/examples) · [Execution guide](https://github.com/rdlabo-dev/agent-inside/blob/v0.1.0/docs/execution.md) · [Release PR](https://github.com/rdlabo-dev/agent-inside/pull/135) · [Read review](https://github.com/rdlabo-dev/agent-inside/pull/134)
