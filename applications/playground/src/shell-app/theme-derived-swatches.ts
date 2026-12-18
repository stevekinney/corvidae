/**
 * The colors a derived token resolves to in the theme, for the token list's swatches (UX audit
 * B2). A derived value names other properties ("from accent.solid", a mix of two tokens), and
 * drawn on the builder's own page it would read the builder's tokens, not the theme's. So a
 * hidden element carries the theme's own values for the shown context, and each derived color
 * is read back from it as a computed color.
 */

/** A color no token resolves to: a probe still showing it did not resolve. */
const UNRESOLVED = 'rgb(1, 2, 3)';

export function resolveDerivedColors(
  host: HTMLElement,
  values: ReadonlyMap<string, string>,
  properties: readonly string[],
): ReadonlyMap<string, string> {
  const view = host.ownerDocument.defaultView;
  if (view === null) return new Map();
  host.replaceChildren();
  host.removeAttribute('style');
  host.style.color = UNRESOLVED;
  for (const [name, value] of values) host.style.setProperty(name, value);
  const probes = properties.flatMap((property) => {
    if (!(values.get(property)?.includes('var(') ?? false)) return [];
    const probe = host.ownerDocument.createElement('span');
    probe.style.color = `var(${property})`;
    host.append(probe);
    return [[property, probe] as const];
  });
  const resolved = new Map<string, string>();
  for (const [property, probe] of probes) {
    const color = view.getComputedStyle(probe).color;
    if (color !== '' && color !== UNRESOLVED) resolved.set(property, color);
  }
  host.replaceChildren();
  return resolved;
}
