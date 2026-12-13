export {
  tool,
  definePermissions,
  bindTools,
  type PermissionCatalog,
  type PermissionedTool,
  type PortableRead,
  type PortableTools,
  type ToolServices,
  type ToolOperation,
} from './tools/registry.js';
export { defineTool, ToolKind } from './tools/define.js';
export type { ToolContext, ActionProjection, ToolDeclaration, ToolDefinition, ReadTool } from './tools/terminal.js';
export { defineTerminalTool, defineRead, defineAction, defineProposal } from './tools/terminal.js';
