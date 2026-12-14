import { draftSources, type SourceDraft } from './presentation/draft.js';
import { renderSources, type SourceReply } from './presentation/render.js';
import { tool } from './tools/registry.js';
import { ToolKind } from './tools/define.js';
import { surfaceSchema, type ReplyComponent, type SourceCatalog, type SourceValue } from './presentation/surface.js';
import { compose, authoring } from './presentation/compose.js';
export type { ReplyComponent, SourceCatalog, SourceValue } from './presentation/surface.js';
export { answerHistory } from './presentation/compose.js';

type Capabilities = {
  a2uiRendererCapabilities?: { '1.0'?: { supportedCatalogIds: readonly string[] } | undefined } | undefined;
};
type ReadSources = (ids: string[]) => Promise<{ message?: string; values: Map<string, SourceValue> }>;

/** One read-only A2UI catalog shared by the client schema and the server. */
export function createReplyCatalog<const Id extends string>(catalogId: Id, policy?: { links?: 'sources' }) {
  const restrictLinks = policy?.links === 'sources';
  const schema = surfaceSchema(catalogId);
  function createSurface(components: ReplyComponent[]) {
    return schema.parse({ version: '1.0', createSurface: { surfaceId: crypto.randomUUID(), catalogId, components } });
  }
  function supports(input: Capabilities) {
    return !!input.a2uiRendererCapabilities?.['1.0']?.supportedCatalogIds.includes(catalogId);
  }
  return {
    schema,
    createSurface,
    supports,
    /** Render trusted source IDs directly, with text alternatives for clients without cards. */
    render(ids: readonly string[], options: SourceReply) {
      return renderSources(createSurface, ids, options);
    },
    /** Draft from explicitly selected public values, falling back to their verified rendering. */
    draft(ids: readonly string[], options: SourceDraft) {
      return draftSources(createSurface, ids, options, restrictLinks);
    },
    /** Read-only renderer. Without a private context only text and layouts are available. */
    presentation<C extends object>(options: {
      sources: SourceCatalog;
      instructions?: string;
      progress?: string;
      read(ids: string[], context: C): ReturnType<ReadSources>;
    }) {
      return (input: Capabilities, context: C | null) => {
        if (!supports(input)) return;
        const sources = context ? options.sources : {};
        return {
          present_answer: tool({
            kind: ToolKind.Read,
            inputSchema: authoring,
            description: [
              'Compose a read-only answer. The message is the first paragraph. Use an empty components array for plain text. For a simple answer, list components in reading order; the server supplies their root Column. For a nested layout, define a tree with id root using Text, List, Row, Column, Card and source components in reading order. Refer to published facts, images, maps and links by source ID only.',
              options.instructions,
              'Available sources: ' + JSON.stringify(sources),
            ]
              .filter(Boolean)
              .join(' '),
            execute(args, { progress, abortSignal }) {
              return compose(
                createSurface,
                args,
                sources,
                async (ids) => {
                  if (!context) return { values: new Map() };
                  if (options.progress) await progress?.(options.progress);
                  abortSignal?.throwIfAborted();
                  return options.read(ids, context);
                },
                restrictLinks,
              );
            },
          }),
        };
      };
    },
    present(args: unknown, sources: SourceCatalog, read: ReadSources) {
      return compose(createSurface, args, sources, read, restrictLinks);
    },
  };
}
