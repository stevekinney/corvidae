/**
 * The tokens the Cinder MCP server answers `find_tokens` with, projected from the token corpus:
 * the registry says which tokens exist and what each is for, and the evaluated light and dark
 * themes say what each resolves to. Pure, so the projection is tested without the corpus; the build
 * reads both through `@lostgradient/cinder` exports
 * (`write-knowledge-assets.ts`).
 */

import { z } from 'zod';

import { tokensDocumentSchema, type TokensDocument } from './guidance-asset.ts';

/** One record of the tokens workspace's `registry.json`, as far as the server reads it. */
const registryEntrySchema = z.object({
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

/** The root font size `rem` is converted at: the browser default, which Cinder's scale assumes. */
const ROOT_FONT_SIZE = 16;
/** The most `var()` hops one value is followed through, so a cycle in a corpus cannot loop. */
const MAX_VARIABLE_DEPTH = 32;

/** The end of the parenthesis that opens at `open`, or -1 when it never closes. */
function closingParenthesis(text: string, open: number): number {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1;
    else if (text[index] === ')' && (depth -= 1) === 0) return index;
  }
  return -1;
}

/**
 * `value` with every `var(--name, fallback)` replaced by what it names in `theme`, followed to a
 * final value; a name `theme` lacks takes its fallback, and one with neither is left as written.
 */
function substituteVariables(value: string, theme: ThemeValues, depth: number): string {
  let result = '';
  let cursor = 0;
  for (let start = value.indexOf('var('); start !== -1; start = value.indexOf('var(', cursor)) {
    const end = closingParenthesis(value, start + 3);
    if (end === -1) break;
    const inner = value.slice(start + 4, end);
    const comma = inner.indexOf(',');
    const name = (comma === -1 ? inner : inner.slice(0, comma)).trim();
    const fallback = comma === -1 ? undefined : inner.slice(comma + 1).trim();
    const named = theme[name];
    const replacement =
      depth >= MAX_VARIABLE_DEPTH
        ? undefined
        : named !== undefined
          ? substituteVariables(named, theme, depth + 1)
          : fallback === undefined
            ? undefined
            : substituteVariables(fallback, theme, depth + 1);
    result += value.slice(cursor, start) + (replacement ?? value.slice(start, end + 1));
    cursor = end + 1;
  }
  return result + value.slice(cursor);
}

/** `value` with each `rem` length converted to `px` at the root font size. */
function remToPixels(value: string): string {
  return value.replaceAll(/(?<![\w.-])(-?(?:\d+\.?\d*|\.\d+))rem\b/g, (_match, rem: string) => {
    const pixels = Math.round(Number(rem) * ROOT_FONT_SIZE * 10_000) / 10_000;
    return `${pixels}px`;
  });
}

/** One theme's value for a custom property, with its `var()` chain followed and `rem` in `px`. */
function resolveValue(value: string | undefined, theme: ThemeValues): string | null {
  return value === undefined ? null : remToPixels(substituteVariables(value, theme, 0));
}

/**
 * The public tokens, each with its value in the light and in the dark theme as written, the value
 * those resolve to (`var()` chains followed, `rem` converted to `px` at a 16px root), and the
 * components whose stylesheets read it. A deprecated token is left out, since an agent that finds
 * one would use it. `namespaces` lists each first path segment once, in order.
 */
export function projectTokens(
  entries: readonly RegistryEntry[],
  light: ThemeValues,
  dark: ThemeValues,
  readBy: ReadonlyMap<string, readonly string[]>,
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
      resolved: {
        light: resolveValue(light[entry.cssProperty], light),
        dark: resolveValue(dark[entry.cssProperty], dark),
      },
      readBy: [...(readBy.get(entry.cssProperty) ?? [])],
    }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
  return tokensDocumentSchema.parse({
    namespaces: [...new Set(tokens.map((token) => token.namespace))].toSorted(),
    tokens,
  });
}
