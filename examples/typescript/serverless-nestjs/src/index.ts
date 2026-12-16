import { configure as serverlessExpress } from '@codegenie/serverless-express';
import { NestFactory } from '@nestjs/core';
import type {
  APIGatewayProxyEvent,
  APIGatewayProxyResult,
  Context,
} from 'aws-lambda';
import { applicationModule } from './app.module.js';

async function bootstrap() {
  const app = await NestFactory.create(await applicationModule(), {
    cors: true,
    abortOnError: false,
  });
  await app.init();
  return serverlessExpress<APIGatewayProxyEvent, APIGatewayProxyResult>({
    app: app.getHttpAdapter().getInstance(),
    respondWithErrors: false,
  });
}

let server: ReturnType<typeof bootstrap> | undefined;

export async function handler(
  event: APIGatewayProxyEvent,
  context: Context,
): Promise<APIGatewayProxyResult> {
  // Share initialization across warm invocations, but allow a failed bootstrap to retry.
  server ??= bootstrap().catch((error) => {
    server = undefined;
    throw error;
  });
  const proxy = await server;
  const response = await proxy(event, context, () => {});
  if (!response) throw new Error('Expected a Lambda proxy response');
  return response;
}
