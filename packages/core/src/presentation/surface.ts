import { validTree } from './tree.js';
import { z } from 'zod';

// A2UI 1.0, read-only catalog for one completed assistant turn.

export const source = z.discriminatedUnion('component', [
  z.object({ component: z.literal('Text'), text: z.string() }),
  z.object({ component: z.literal('Image'), url: z.string(), '@accessibility': z.object({ label: z.string() }) }),
  z.object({ component: z.literal('Link'), text: z.string(), url: z.string() }),
  z.object({
    component: z.literal('Map'),
    label: z.string(),
    latitude: z.number(),
    longitude: z.number(),
    attribution: z.string(),
    attributionUrl: z.string(),
  }),
]);
export type SourceValue = z.infer<typeof source>;
const component = z.intersection(
  z.object({ id: z.string() }),
  z.discriminatedUnion('component', [
    ...source.options,
    z.object({ component: z.enum(['Column', 'Row', 'List']), children: z.array(z.string()) }),
    z.object({ component: z.literal('Card'), child: z.string() }),
  ]),
);
export type ReplyComponent = z.infer<typeof component>;
export type SourceCatalog = Readonly<Record<string, { component: SourceValue['component']; description: string }>>;
export function surfaceSchema<const Id extends string>(catalogId: Id) {
  return z.object({
    version: z.literal('1.0'),
    createSurface: z.object({
      catalogId: z.literal(catalogId),
      surfaceId: z.string(),
      components: z.array(component).refine(validTree, 'Expected a single rooted, acyclic reply tree'),
    }),
  });
}
