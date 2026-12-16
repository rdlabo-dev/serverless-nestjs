# @agent-inside/core

**Define tools once. Use them in your app and over MCP.**

A valid tool call can still ask for the wrong item. In the
[offline demo](../../README.md#watch-a-mistake-get-caught), the reviewer catches
a blue bottle lookup and only the requested red lookup reaches inventory.

- [Start a conversation](../../README.md#first-conversation) with a complete
  single-file example using OpenRouter.
- [Share tools and permissions](../../examples/shared.mjs) across chat and MCP.
- [Choose a provider](../../docs/providers/README.md) for your app.

## Install Core

```sh
npm install @agent-inside/core@0.1.0
```

The root entry works with custom providers without AI SDK or Zod. Add
`zod@^4.5.4` for Workers AI. For AI SDK models, install `ai@^6.0.191` and
`zod@^4.5.4` and import `createAgent` from `@agent-inside/core/ai-sdk`.

[Public API](../../docs/api.md) · [Peer dependencies](../../docs/README.md#compatibility-before-10) · [Source map](src/README.md)
