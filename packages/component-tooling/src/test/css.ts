/**
 * CSS test helpers. Internal — not part of the public package surface.
 */

import { parse, type AtRule } from 'postcss';

import { COMPONENT_LAYER_NAME } from '../../scripts/check-component-css.ts';

/**
 * Strip the outer `@layer cinder.components { … }` wrapper from a component CSS
 * sidecar, returning the inner rules as flat CSS.
 *
 * Component CSS files self-declare `@layer cinder.components { … }` so the layer
 * assignment survives a direct subpath import. happy-dom's CSS engine does NOT
 * apply rules nested inside a cascade-layer block to `getComputedStyle` or
 * expose them as top-level `CSSStyleRule`s in `sheet.cssRules`. Tests that
 * inject a sidecar into a `<style>` to assert on computed values or rule
 * structure therefore strip the wrapper first — they assert on the CSS the file
 * declares, not on layer cascade behavior (which happy-dom cannot model).
 *
 * Parsing is done with PostCSS (a real CSS tokenizer) rather than a hand-rolled
 * brace scan, so braces inside `content`, quoted strings, `url()`, or comments
 * cannot corrupt the result. Every `@layer cinder.components` block is unwrapped
 * (hoisting its children to the top level); content outside the wrapper and
 * wrappers with any other name are left untouched. Source with no such wrapper
 * is returned unchanged.
 *
 * The hoisted rules are dedented by one indentation level so the result is
 * byte-for-byte the flat CSS the file would have been WITHOUT the wrapper —
 * i.e. top-level declarations sit at two-space indent, not the four-space
 * indent they carry while nested inside the layer block. Tests assert on that
 * flat shape (`getComputedStyle` plus exact-substring matches), so the dedent
 * keeps the helper faithful to "the CSS this file declares".
 */
export function stripCinderComponentsLayer(css: string): string {
  const root = parse(css);
  let stripped = false;
  root.walkAtRules('layer', (atRule: AtRule) => {
    if (atRule.params.trim() !== COMPONENT_LAYER_NAME || atRule.nodes === undefined) return;
    atRule.replaceWith(atRule.nodes);
    stripped = true;
  });
  const output = root.toString();
  if (!stripped) return output;
  // Remove exactly one level (two spaces) of leading indentation from every
  // line that has it — the wrapper added exactly one level uniformly, so this
  // restores the original flat indentation without disturbing relative nesting.
  return output.replace(/^ {2}/gm, '');
}

/**
 * Inject one or more component CSS sidecars into a single `<style>` element
 * appended to `document.head`, so a test can assert real `getComputedStyle`
 * values instead of grepping CSS source text. Pass each sidecar's raw file
 * contents (the `@layer cinder.components { … }` wrapper and all) — this
 * function strips that wrapper itself via {@link stripCinderComponentsLayer}
 * before injecting, since happy-dom's CSS engine does not apply
 * layer-nested rules to `getComputedStyle`. Returns a cleanup function that
 * removes the injected `<style>` — call it in a `finally` block or
 * `afterEach` so styles never leak across tests.
 */
export function injectStrippedStyles(...cssTexts: string[]): () => void {
  const style = document.createElement('style');
  style.textContent = cssTexts.map(stripCinderComponentsLayer).join('\n');
  document.head.append(style);
  return () => style.remove();
}

/**
 * `selector` on one line, with no space inside a parenthesis. The formatter wraps a long `:is()` or
 * `:not()`, and happy-dom's `matches()` rejects a selector with that whitespace in it.
 */
export function collapseSelector(selector: string): string {
  return selector.replace(/\s+/g, ' ').replace(/\(\s/g, '(').replace(/\s\)/g, ')').trim();
}

/**
 * Declarations of the first rule whose selector list contains exactly `selector`
 * (whitespace-normalised), as a property-to-value map. happy-dom cannot resolve
 * `var()` shorthands or flex alignment through `getComputedStyle`, so tests that
 * pin what a component sidecar declares read the parsed rule instead. Looks
 * through the `@layer cinder.components` wrapper and any nested `@media` block.
 */
export function declarationsFor(css: string, selector: string): Map<string, string> {
  const wanted = selector.replace(/\s+/g, ' ').trim();
  const found = new Map<string, string>();
  let matched = false;
  parse(css).walkRules((rule) => {
    if (matched) return;
    // `rule.selectors` splits on top-level commas only, so `:is(a, b)` stays one selector.
    const selectors = rule.selectors.map((entry) => entry.replace(/\s+/g, ' ').trim());
    if (!selectors.includes(wanted)) return;
    matched = true;
    rule.walkDecls((declaration) => {
      found.set(declaration.prop, declaration.value);
    });
  });
  return found;
}

/**
 * Declarations of the rules whose whole selector (whitespace-normalised) is `selector`, inside the
 * at-rules named `name` whose prelude is exactly `params`, such as a container or media query. The
 * selector is compared whole, so one that holds a comma inside `:is()` still matches.
 */
export function atRuleDeclarationsFor(
  css: string,
  name: string,
  params: string,
  selector: string,
): Map<string, string> {
  const wanted = selector.replace(/\s+/g, ' ').trim();
  const found = new Map<string, string>();
  parse(css).walkAtRules(name, (atRule) => {
    if (atRule.params !== params) return;
    atRule.walkRules((rule) => {
      if (rule.selector.replace(/\s+/g, ' ').trim() !== wanted) return;
      rule.walkDecls((declaration) => {
        found.set(declaration.prop, declaration.value);
      });
    });
  });
  return found;
}
