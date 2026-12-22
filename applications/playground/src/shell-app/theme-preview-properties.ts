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

/** Only narrow a comparison for a complete, single-category edit to known tokens. */
export function previewChange(
  previous: ReadonlyMap<string, string> | null,
  next: ReadonlyMap<string, string> | null,
): 'unchanged' | 'color' | 'radius' | 'all' {
  if (previous === null || next === null || previous.size !== next.size) return 'all';
  let change: 'unchanged' | 'color' | 'radius' = 'unchanged';
  for (const [name, value] of next) {
    if (!previous.has(name)) return 'all';
    if (previous.get(name) === value) continue;
    const category = categories.get(name);
    if (category !== 'color' && category !== 'radius') return 'all';
    if (change !== 'unchanged' && change !== category) return 'all';
    change = category;
  }
  return change;
}
