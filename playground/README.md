# Agent Inside Playground

Start with **Mock model**. Select TypeScript or Python to run the displayed tools with the corresponding SDK,
scripted replies and simulated token counts. Changing the language or demo starts a new thread.
Inspector shows the model tools, review decisions and SDK events for each turn.

Switch **Chat → MCP** to compare the same tool source with its public inputs and outputs.
**Server setup** shows where the server receives the tools. Choose **Tool source** to return.
The lower panel shows the TypeScript `tools/list` result array captured at build time or a
static preview of Python read tools. Browsing these definitions makes no model or tool calls.
Switch back to **Chat** to resume your conversation and draft. Changing demo or language
starts a new thread. The first scripted lookup waits until you open Chat.
Walkthrough always uses Mock model. Your previous connection resumes when you leave it.

Python loads Pyodide and the shared Rust WebAssembly runtime on first use
(about 14 MB before compression). The four read-only demo scenarios run in a
worker. The walkthrough stops at confirmation and never writes.

| Demo | Try |
| --- | --- |
| Restaurant | Ask for a table for four tonight. |
| Inventory | Check red (12), blue (8) or an unknown SKU (0). |
| Shared | Compare Stock red and Shortage red with the same simulated staff permission. |
| Walkthrough | Follow the five chips in order. Inspect the rejected blue SKU, history, reasoning, unapproved reservation and budget exhaustion. Mock only. |

## Use an account

Select OpenRouter or Vercel AI Gateway and paste a temporary, spend-limited
key into the password field. The browser sends requests directly to the
selected provider. Use synthetic data. A single Send can share conversation
history, schemas and results across several paid model and review requests.
Provider access, browser cross-origin support and model availability apply.
Selecting a provider, resetting the conversation or clicking a live suggestion
does not start inference. Select Mock model or reload to discard the key.
A turn admits up to five steps with a 12,000-token threshold. A call in progress
can exceed that threshold. Set a spending limit with your provider.

## Development

With Chrome installed, run `npm run build` and then `node --test views.test.js` to check view switching offline.

Use Node 24. From the repository root run:

```sh
npm ci
npm run build
cd playground
npm ci
npm test
npm start
```

The browser runs the Python SDK sources from this checkout. To regenerate
the Python bridge after a Rust change, install wasm-bindgen-cli 0.2.105 and
the wasm32-unknown-unknown Rust target, then run `sh python/build.sh`.
The checked-in WASM bridge covers the four demos, not the full native API.

The app consumes the built SDK packages from this checkout. Rebuild them and
repeat npm ci here after SDK changes. To host the static app, run npm run build
and serve dist/ over HTTPS at a directory URL ending in a slash.

## Local ChatGPT sign-in

After setup, run `npm run chatgpt` in playground/ and open the printed
127.0.0.1 URL. Select ChatGPT, then Continue with ChatGPT. After authorizing
plan usage, select a model in Chat. Only Send starts inference. In this mode the local server runs the selected SDK. This uses the
[local open-source OAuth flow](https://developers.openai.com/siwc/token-sharing-open-source).
Remote hosting requires a separate OpenAI integration.

This single-user helper listens on IPv4 loopback. It remembers a host ID, issued
client ID and verified account subject in ~/.config/agent-inside-playground/registration.json.
OAuth tokens stay in server memory. The session lasts at most one hour, with no
automatic refresh. Select Mock model to disconnect or stop the local process.
Reloading drops the tab handle. Reauthorize to resume. To switch accounts stop
the server and move the registration file aside. Disconnecting locally does not
revoke the grant in ChatGPT.
