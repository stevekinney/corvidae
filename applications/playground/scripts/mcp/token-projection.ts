/**
 * The tokens the Cinder MCP server answers `find_tokens` with, projected from the token corpus:
 * the registry says which tokens exist and what each is for, and the evaluated light and dark
 * themes say what each resolves to. Pure, so the projection is tested without the corpus; the build
 * reads both through `@lostgradient/tokens` and `@lostgradient/cinder` exports
 * (`write-knowledge-assets.ts`).
 */

import { z } from 'zod';

import { tokensDocumentSchema, type TokensDocument } from './guidance-asset.ts';

/** One record of the tokens workspace's `registry.json`, as far as the server reads it. */
export const registryEntrySchema = z.object({
  path: z.string().min(1),
  cssProperty: z.string().min(1),
  category: z.string().optional(),
  component: z.string().optional(),
  public: z.boolean(),
  deprecated: z.union([z.boolean(), z.string()]),
  description: z.string().optional(),
});

export const registrySchema = z.object({ entries: z.array(registryEntrySchema) });

export type RegistryEntry = z.infer<typeof registryEntrySchema>;

/** CSS custom property to its resolved value, for one theme. */
export type ThemeValues = Readonly<Record<string, string | undefined>>;

/**
 * The public tokens, each with its value in the light and in the dark theme. A deprecated token is
 * left out, since an agent that finds one would use it. `namespaces` lists each first path segment
 * once, in order.
 */
export function projectTokens(
  entries: readonly RegistryEntry[],
  light: ThemeValues,
  dark: ThemeValues,
): TokensDocument {
  const tokens = entries
    .filter((entry) => entry.public && entry.deprecated === false)
    .map((entry) => ({
      name: entry.cssProperty,
      namespace: entry.path.split('.')[0]!,
      category: entry.category ?? null,
      component: entry.component ?? null,
      description: entry.description ?? '',
      light: light[entry.cssProperty] ?? null,
      dark: dark[entry.cssProperty] ?? null,
    }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
  return tokensDocumentSchema.parse({
    namespaces: [...new Set(tokens.map((token) => token.namespace))].toSorted(),
    tokens,
  });
}
