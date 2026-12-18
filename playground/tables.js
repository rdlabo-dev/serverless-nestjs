import { tool, ToolKind } from '@agent-inside/core';
import { z } from 'zod';

export const tools = {
  tables: tool({
    enabled: true,
    kind: ToolKind.Read,
    description: 'Find tables tonight',
    inputSchema: z.object({ guests: z.int().min(1) }),
    outputSchema: z.array(z.string()),
    execute({ guests }) {
      if (guests > 6) return [];
      if (guests > 4) return ['8 pm'];
      return ['7 pm', '8 pm'];
    },
  }),
};
