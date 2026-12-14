# serverless-nestjs

Run the same NestJS 12 application locally and on AWS Lambda behind an
API Gateway REST API. The sample returns `Hello World!` from `GET /`.

## Quick start

Use Node.js 26 and npm. All CLI tools are local dependencies.

```sh
git clone https://github.com/rdlabo-dev/serverless-nestjs.git
cd serverless-nestjs
nvm use  # optional, if you use nvm
npm ci
npm run start:dev
```

Open http://localhost:3000/ or run `curl http://localhost:3000/`.
Set `PORT` to change the local port. No AWS credentials or Serverless
account are needed to run Nest, Swagger, or the tests.

## Development

| Command | Purpose |
| --- | --- |
| `npm run start:swagger` | Serve Swagger UI at http://localhost:3001/api and OpenAPI JSON at /api-json. |
| `npm run verify` | Type-check, lint, build, and run unit, HTTP, and Lambda tests. |
| `npm run build` | Compile TypeScript to dist/ with Nest decorator metadata. |
| `npm run test:lambda` | Invoke the built handler with API Gateway events, including a warm request and a 404. |

The local server and [Lambda handler](src/index.ts) use the same
[AppModule](src/app.module.ts). The handler caches the initialized
Express adapter for warm invocations. A failed initialization can be retried.
Swagger is a separate development entry point and stays out of the Lambda.

## Serverless Framework

[Serverless Framework v4](https://www.serverless.com/framework/docs/guides/upgrading-v4)
requires authentication. Run `npx serverless login` or configure a Serverless
access key in your environment. Configure AWS credentials for deployment.
Review the service name, region, and CORS policy in [serverless.yml](serverless.yml)
before deploying. The sample uses us-east-1, a public endpoint, and permissive CORS.

```sh
npm run offline                  # curl http://localhost:3000/dev/
npm run package -- --stage dev   # write deployment artifacts to .serverless/
npm run deploy -- --stage dev    # creates or updates AWS resources
```

Stop the local Nest server before running Serverless Offline on the same port.
Each command rebuilds the application. Restart Offline after source changes.
Use the endpoint printed by deployment to test the deployed service.
To remove that stack and its resources, run `npx serverless remove --stage dev`.

## Upgrading an existing checkout

Switch to Node.js 26 and run `npm ci`. The Lambda runtime moved from
Node.js 12 to 26 and the adapter from aws-serverless-express to
@codegenie/serverless-express. The handler path, REST API routes, service
name, and default region are unchanged. Remove any old globally installed
CLI from your workflow by using the npm scripts above.
