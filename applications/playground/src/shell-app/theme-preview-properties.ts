import { TOKEN_REGISTRY } from '@lostgradient/cinder';

/**
 * The custom properties a theme may set on the preview frame: the public `--cinder-*`
 * surface of the shipped token registry. The count is derived, never hardcoded, so the
 * registry stays the single source of truth.
 */
export const PUBLIC_THEME_PROPERTIES: ReadonlySet<string> = new Set(
  TOKEN_REGISTRY.entries.filter((entry) => entry.public).map((entry) => entry.cssProperty),
);

const categories = new Map(
  TOKEN_REGISTRY.entries.map((entry) => [entry.cssProperty, entry.category]),
);

/**
 * What kind of change `next` makes. Only a complete, single-category edit to known tokens narrows
 * the comparison. Colors that change together with the corners or the type are a whole theme
 * arriving (a ready-made theme, an import, another of your themes), never one token's edit.
 */
export function previewChange(
  previous: ReadonlyMap<string, string> | null,
  next: ReadonlyMap<string, string> | null,
): 'unchanged' | 'color' | 'radius' | 'all' | 'theme' {
  if (previous === null || next === null || previous.size !== next.size) return 'all';
  const changed = new Set<string | undefined>();
  for (const [name, value] of next) {
    if (!previous.has(name)) return 'all';
    if (previous.get(name) !== value) changed.add(categories.get(name));
  }
  if (changed.size === 0) return 'unchanged';
  if (changed.has('color') && (changed.has('radius') || changed.has('typography'))) return 'theme';
  if (changed.size > 1) return 'all';
  if (changed.has('color')) return 'color';
  return changed.has('radius') ? 'radius' : 'all';
}
