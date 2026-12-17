# NestJS on AWS Lambda

To serve the same stock lookup in chat and MCP, start with the [inventory demo](#inventory-demo).
To check the deployment first, run the basic route below.

A minimal NestJS 12 app with one route, `GET /`. Use Node.js 26.
The ESM and Nest CLI settings follow the [Nest TypeScript starter](https://github.com/nestjs/typescript-starter).

```sh
npm ci
npm start
```

Open http://localhost:3000/ to see `Hello World!`.
Use `npm run start:dev` for watch mode.

Both [local startup](src/main.ts) and the [Lambda handler](src/index.ts)
use the same [Nest module](src/app.module.ts).

## Deploy

Configure AWS credentials and sign in to Serverless Framework v4 with
`npx serverless login`. Review [serverless.yml](serverless.yml) before
running `npm run deploy`. It creates a public API Gateway REST API and a
Lambda function in us-east-1.

## Inventory demo

The original [standalone version](https://github.com/rdlabo-dev/agent-inside/tree/serverless-nestjs-standalone/examples/serverless-nestjs)
and its build commands remain available. This project tests both modes in CI.
No need to change your NestJS application or install Agent Inside to use the default route.

From the **repository root** with Node.js 26, install the local package builds.
The package installer uses npm tarballs without changing the standalone lockfile.

```sh
npm ci
npm ci --prefix examples/typescript/serverless-nestjs
node scripts/install-nest-example.mjs
cd examples/typescript/serverless-nestjs
npm run build:inventory
ENABLE_INVENTORY=1 node test/lambda.mjs
ENABLE_INVENTORY=1 DEMO_CHAT_EAST=local-chat DEMO_MCP_EAST=local-mcp npm run start:prod
```

Try the local server from another terminal.

```sh
curl http://localhost:3000/chat -H 'Authorization: Bearer local-chat' -H 'Content-Type: application/json' -d '{"message":"red"}'
curl http://localhost:3000/mcp -H 'Authorization: Bearer local-mcp' -H 'Accept: application/json, text/event-stream' -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"stock","arguments":{"sku":"red"}}}'
```

Both return a count of 12. The [offline provider](src/assistant/offline.ts) takes a literal SKU.
[One registration](src/assistant/inventory.module.ts) binds both endpoints to the same tool.
The [controller](src/assistant/inventory.controller.ts) selects a shop per request.
The test invokes the Lambda handler with API Gateway REST events, including two shops and invalid credentials.
The example buffers MCP replies. It does not provide a persistent event stream.

Keep the demo local. Replace both demo credentials and the scripted provider before enabling any real integration.
For a clean standalone deployment run `npm ci` in this directory and leave `ENABLE_INVENTORY` unset.
The default Serverless configuration deploys only the standalone mode.
