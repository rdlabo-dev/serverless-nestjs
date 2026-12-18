import {
  All,
  BadRequestException,
  Body,
  Controller,
  Headers,
  Inject,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Services } from './inventory.module.js';

export const INVENTORY_AGENT = Symbol('INVENTORY_AGENT');

// Synthetic principals for this example only. Use your session and MCP token verifier in production.
function authenticate(channel: 'CHAT' | 'MCP', bearer?: string) {
  for (const shop of ['east', 'west']) {
    const key = process.env['DEMO_' + channel + '_' + shop.toUpperCase()];
    if (key && bearer === 'Bearer ' + key) return { shop };
  }
  throw new UnauthorizedException();
}

@Controller()
export class InventoryController {
  constructor(@Inject(INVENTORY_AGENT) private readonly inside: Services) {}

  @Post('chat')
  async chat(
    @Headers('authorization') bearer: string | undefined,
    @Body('message') sku: unknown,
    @Res() res: ServerResponse,
  ) {
    const context = authenticate('CHAT', bearer);
    if (typeof sku !== 'string' || !sku.trim() || sku.length > 40) throw new BadRequestException();
    const turn = await this.inside.agent.run(sku, {
      context,
      scope: [context.shop],
      allowedTools: ['stock'],
    });
    await send(turn.toResponse(), res);
  }

  @All('mcp')
  async mcp(@Req() req: IncomingMessage, @Body() body: unknown, @Res() res: ServerResponse) {
    const context = authenticate('MCP', req.headers.authorization);
    const headers = new globalThis.Headers();
    for (const name of ['accept', 'content-type', 'origin', 'mcp-protocol-version', 'mcp-session-id']) {
      const value = req.headers[name];
      if (typeof value === 'string') headers.set(name, value);
    }
    const request = new Request('https://inventory.example/mcp', {
      method: req.method,
      headers,
      body: req.method === 'POST' ? JSON.stringify(body) : undefined,
    });
    await send(await this.inside.mcp.handle(request, { context, allowedTools: ['stock'] }), res);
  }
}

// API Gateway REST buffers the finite response to each request.
async function send(response: Response, res: ServerResponse) {
  res.statusCode = response.status;
  response.headers.forEach((value, key) => res.setHeader(key, value));
  res.end(Buffer.from(await response.arrayBuffer()));
}
