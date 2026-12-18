export const files = ['tools', 'agent', 'mcp'] as const;
export type FileName = typeof files[number];

export function setupExample(file: Exclude<FileName, 'tools'>, language: 'ts' | 'py', demo: string) {
  if (language === 'py') {
    if (file === 'agent') return `from agent_inside import Agent
from tools import tools


def build_agent(provider):
    return Agent(provider, tools=tools)
`;

    return `from mcp.server.fastmcp import FastMCP
from tools import tools

server = FastMCP("${demo}")

for tool in tools:
    server.add_tool(tool)
`;
  }

  const shared = demo === 'shared';
  if (file === 'agent') return `import { createAgent } from '@agent-inside/core';
import { type AiSdkConnection } from '@agent-inside/core/ai-sdk';
import { ${shared ? 'auth, ' : ''}tools } from './tools';

export function start(model: AiSdkConnection) {
  const agent = createAgent({
    model,
    tools,${shared ? '\n    auth,' : ''}
    limits: { maxSteps: 5, maxRetries: 0, maxTokens: 12000, maxOutputTokens: 800, timeoutMs: 60000 },
    onEvent: event => console.log(event),
  });
  return agent.startThread(${shared ? "{ principal: 'alice' }" : ''});
}
`;

  return `import { createMcpServer } from '@agent-inside/mcp';
import { tools } from './tools';

export const server = createMcpServer({
  name: '${demo}',
  version: '1.0.0',
  tools,
});
`;
}
