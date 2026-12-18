# Agent Inside Playground

Choose TypeScript or Python, **Restaurant** and **Mock model**. Ask
“A table for four tonight?” The restaurant offers 7 pm or 8 pm.
Select **5 guests**. Only 8 pm remains.

In **Inspector** below the chat, switch between **Run 1** and **Run 2**.
Under **Model**, compare **Arguments** and **Tool result**. Select **JSON**
to see the full data for the current tab.

- **Model** shows the tools offered to the model, the arguments and the result. The `guests` argument changes from 4 to 5.
- **Reviewer** shows which proposals were accepted or rejected.
- **Events** shows what the SDK actually ran.
- **MCP** previews schemas generated at build time. For actual client calls, see the [TypeScript](../examples/typescript/tables.mjs) and [Python](../examples/python/shared.py) examples.

Changing the language or demo starts a new thread. The mock uses the selected
SDK with scripted replies and simulated token counts. No API key is needed.

| Demo | What to look for |
| --- | --- |
| Inventory | Compare **Red** (12 bottles), **Blue** (8) and **Rosé** (0). |
| Shared | **Stock red** returns 12. **Shortage red** returns 8 more needed to reach 20. Both reads use the same staff permission. |
| Walkthrough | Select **Check red** to see the reviewer reject blue before execution. **Use six** follows up on the previous answer. **Cases** shows reasoning. **Reserve** stops before saving. **Budget** exhausts the allowance. This demo uses the mock only. |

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

Use Node 24. From the repository root run:

```sh
npm ci
cd playground
npm ci
npm test
npm start
```

On first use, Python loads Pyodide and the shared Rust WebAssembly runtime
(about 14 MB before compression). A worker runs the SDK from this checkout. To regenerate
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
