# NestJS on AWS Lambda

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
