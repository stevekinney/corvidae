/**
 * The class a component stylesheet's first rule names, which its built CSS must still hold. Cinder
 * prefixes its classes with `cinder-`; other packages' stylesheets name their own (`.diff-review`).
 *
 * `verify-cinder-release.ts` copies this beside the release with the check that imports it.
 */
export function firstClass(stylesheet: string): string | undefined {
  const rules = stylesheet.replaceAll(/\/\*[\s\S]*?\*\//g, '');
  const layer = '@layer cinder.components {';
  const start = rules.indexOf(layer);
  if (start === -1) return undefined;
  // Past the layer's own name, whose `.components` reads as a class.
  const block = rules.slice(start + layer.length);
  return (/\.(cinder-[\w-]+)/.exec(block) ?? /\.([a-z_][\w-]*)/i.exec(block))?.[1];
}
