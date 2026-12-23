import type { CorpusEntry } from '../../src/tokens/runtime/corpus.ts';
import type { ValueResolver } from '../../src/tokens/runtime/resolve.ts';
import { serializeEntryValue } from '../../src/tokens/runtime/value-entry.ts';

const normalizeCss = (value: string): string =>
  value
    .replace(/\s+/g, ' ')
    .replace(/\(\s/g, '(')
    .replace(/\s([),])/g, '$1')
    .trim();

/** `value` as it reads under one `color-scheme`: every `light-dark(a, b)` replaced by its arm. */
export function selectThemeArm(value: string, arm: 'light' | 'dark'): string {
  const marker = 'light-dark(';
  let text = value;
  for (;;) {
    const start = text.lastIndexOf(marker);
    if (start === -1) return normalizeCss(text);
    let depth = 0;
    let comma = -1;
    let end = -1;
    for (let index = start + marker.length; index < text.length; index += 1) {
      const character = text[index];
      if (character === '(') depth += 1;
      else if (character === ')' && depth > 0) depth -= 1;
      else if (character === ')') {
        end = index;
        break;
      } else if (character === ',' && depth === 0 && comma === -1) comma = index;
    }
    if (comma === -1 || end === -1) throw new Error(`Malformed light-dark() in "${value}".`);
    const chosen =
      arm === 'light' ? text.slice(start + marker.length, comma) : text.slice(comma + 1, end);
    text = text.slice(0, start) + chosen.trim() + text.slice(end + 1);
  }
}

/**
 * The themed tokens whose `:root` value already says what both theme blocks would, so all three
 * scopes can share one declaration. `light-dark()` in a custom property is not resolved where it is
 * declared: it travels as text and reads the `color-scheme` of the element that finally uses it.
 *
 * Writing each theme's arm as a literal instead is what makes the copies necessary: a literal in a
 * dark scope is inherited by a light one nested inside it, so that one has to restate every value.
 */
export function sharedThemePaths(
  dark: Map<string, CorpusEntry>,
  light: Map<string, CorpusEntry>,
  baseIndex: Map<string, CorpusEntry>,
  resolvers: Record<'base' | 'dark' | 'light', ValueResolver>,
): Set<string> {
  const shared = new Set<string>();
  for (const [path, darkEntry] of dark) {
    const lightEntry = light.get(path);
    const base = baseIndex.get(path);
    if (lightEntry === undefined || base === undefined) continue;
    const root = serializeEntryValue(base, baseIndex, resolvers.base);
    const agrees = (entry: CorpusEntry, arm: 'light' | 'dark') =>
      selectThemeArm(serializeEntryValue(entry, baseIndex, resolvers[arm]), arm) ===
      selectThemeArm(root, arm);
    if (agrees(darkEntry, 'dark') && agrees(lightEntry, 'light')) shared.add(path);
  }
  return shared;
}
