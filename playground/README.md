# Agent Inside Playground

[Open the Playground](https://docs.rdlabo.dev/projects/agent-inside/playground/). **Restaurant** automatically checks
availability for four guests. Select **5 guests**, then compare **Run 1** and
**Run 2** in **Inspector → Model**. The `guests` argument changes from 4 to 5,
and the available times narrow from 7 pm and 8 pm to 8 pm.

**Mock model** runs the selected SDK with scripted replies and simulated
token counts. Changing the language or demo starts a new thread.
**MCP** previews schemas generated at build time. It never connects to a server.

## Use a live model

Select OpenRouter or Vercel AI Gateway and paste a temporary, spend-limited
key into the password field. The browser sends requests directly to the
selected provider. Use synthetic data. A single Send can share conversation
history, schemas and results across several paid model and review requests.
Provider access, browser cross-origin support and model availability apply.
Selecting a provider, resetting the conversation or clicking a live suggestion
does not start inference. Select Mock model or reload to discard the key.
A turn admits up to five steps with a 12,000-token threshold. A call in progress
can exceed that threshold. Set a spending limit with your provider.

ChatGPT sign-in is available only in the [local Playground](../CONTRIBUTING.md#playground-development).
