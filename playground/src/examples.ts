export const files = ['tools', 'agent', 'mcp'] as const;
export type FileName = (typeof files)[number];

export function setupExample(file: Exclude<FileName, 'tools'>, language: 'ts' | 'py', demo: string) {
  if (language === 'py') {
    if (file === 'agent')
      return `from agent_inside import Agent
from tools import tools${demo === 'walkthrough' ? ', actions' : ''}


def start(model):
    agent = Agent(model, tools=tools${demo === 'walkthrough' ? ', actions=actions' : ''})
    return agent.start_thread()
`;

    return `from agent_inside import Agent
from agent_inside.mcp import create_mcp_server
from tools import tools

app = create_mcp_server(
    "${demo}",
    tools=Agent(None, tools=tools),
    allowed_hosts=["127.0.0.1:*"],
)
`;
  }

  const shared = demo === 'shared';
  if (file === 'agent')
    return `import { createAgent } from '@agent-inside/core';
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
