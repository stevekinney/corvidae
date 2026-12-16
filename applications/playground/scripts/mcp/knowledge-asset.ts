/**
 * A component's detail among the static assets: one JSON file per component, written by the build
 * (`write-knowledge-assets.ts`) and read by the Worker through its asset binding. Nothing here
 * touches the file system, so the Worker bundles it.
 */

import { z } from 'zod';

const ASSET_DIRECTORY = '/mcp-knowledge';

/** `@lostgradient/chat` is `chat`: the package's name without its scope. */
function packageSegment(packageName: string): string {
  return packageName.replace(/^@[^/]+\//u, '');
}

/** The URL path of one component's detail, which the manifest's own id and package name build. */
export function knowledgeAssetPath(packageName: string, componentId: string): string {
  return `${ASSET_DIRECTORY}/${packageSegment(packageName)}/${componentId}.json`;
}

/** What the `get_component` tool adds to a component's manifest entry. */
export const knowledgeAssetSchema = z.object({
  props: z.record(z.string(), z.unknown()),
  variables: z.array(z.string()),
  examples: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        description: z.string(),
        code: z.string(),
        featured: z.boolean().optional(),
      }),
    )
    .optional(),
  constraints: z.record(z.string(), z.unknown()).optional(),
});

export type KnowledgeAsset = z.infer<typeof knowledgeAssetSchema>;
