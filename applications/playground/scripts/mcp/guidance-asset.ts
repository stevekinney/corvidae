/**
 * What the build writes for `get_guidance` and `find_tokens`, and the Worker reads through its
 * asset binding: one file listing the guidance topics, one file per topic, and one file holding
 * every token. Nothing here touches the file system, so the Worker bundles it. The files sit under
 * `/mcp-knowledge`, which the Worker answers 404 for a direct request (`mcp-endpoint.ts`).
 */

import { z } from 'zod';

import { KNOWLEDGE_DIRECTORY } from './knowledge-asset.ts';

/** The directory holding the guidance index and one file per topic. */
const GUIDANCE_DIRECTORY = `${KNOWLEDGE_DIRECTORY}/guidance`;

/** The URL path of the file that lists every guidance topic with its summary. */
export const GUIDANCE_INDEX_PATH = `${GUIDANCE_DIRECTORY}/index.json`;

/** The URL path of one topic's file. A topic is read only after the index has named it. */
export function guidanceTopicPath(topic: string): string {
  return `${GUIDANCE_DIRECTORY}/${topic}.json`;
}

/** The URL path of the file that holds every token. */
export const TOKENS_PATH = `${KNOWLEDGE_DIRECTORY}/tokens.json`;

/** A topic as the index lists it. */
const guidanceSummarySchema = z.object({
  topic: z.string().min(1),
  summary: z.string().min(1),
});

export const guidanceIndexSchema = z.object({ topics: z.array(guidanceSummarySchema).min(1) });

/** A page archetype as the authored brand book states it, with the components it composes by id. */
const archetypeSchema = z.object({
  name: z.string().min(1),
  purpose: z.string().min(1),
  /** Absent for an archetype whose page does not name one. */
  focalElement: z.string().optional(),
  components: z.array(z.string()),
});

/** One topic: the authored text, and the components that text names, by identifier. */
export const guidanceTopicSchema = guidanceSummarySchema.extend({
  /** The headings of the authored sections the text is projected from, in order. */
  sections: z.array(z.string()).min(1),
  text: z.string().min(1),
  components: z.array(z.string()),
  archetypes: z.array(archetypeSchema).optional(),
});

export type GuidanceSummary = z.infer<typeof guidanceSummarySchema>;
export type GuidanceArchetype = z.infer<typeof archetypeSchema>;
export type GuidanceTopic = z.infer<typeof guidanceTopicSchema>;

/** One token: its CSS variable, its resolved values in the light and dark themes, its description. */
const tokenSchema = z.object({
  /** The CSS custom property, such as `--cinder-accent-text`. */
  name: z.string().min(1),
  /** The first segment of the token's path: `accent` for `accent.text`. */
  namespace: z.string().min(1),
  category: z.string().nullable(),
  /** The component that owns the token, for a component token. */
  component: z.string().nullable(),
  description: z.string(),
  /** The resolved value in the light theme, or `null` when the theme declares none. */
  light: z.string().nullable(),
  dark: z.string().nullable(),
  /** The light and dark values with `var()` chains followed and `rem` converted to `px`. */
  resolved: z.object({ light: z.string().nullable(), dark: z.string().nullable() }),
  /** The ids of the components whose stylesheets read the token with `var()`, sorted. */
  readBy: z.array(z.string()),
});

export const tokensDocumentSchema = z.object({
  namespaces: z.array(z.string().min(1)).min(1),
  tokens: z.array(tokenSchema).min(1),
});

export type TokenRecord = z.infer<typeof tokenSchema>;
export type TokensDocument = z.infer<typeof tokensDocumentSchema>;
