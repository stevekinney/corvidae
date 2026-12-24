/**
 * Sidecar CSS linter for per-component bundles.
 *
 * Component CSS files (`src/components/<name>/<name>.css`) are shipped verbatim
 * to `dist/components/<name>/<name>.css` as an opt-in sidecar that consumers
 * can pull in via `@lostgradient/cinder/<name>/styles`. The contract is:
 *
 *   1. Component CSS may only declare component-scoped rules and custom
 *      properties of the `--cinder-*` family.
 *   2. No `:root`, `html`, `body`, or bare universal `*` selectors at the
 *      effective top level — those belong in token / foundation layers.
 *   3. All rules must live inside a single top-level
 *      `@layer cinder.components { … }` wrapper so the layer assignment is
 *      intrinsic to the file and survives a direct subpath import
 *      (`@lostgradient/cinder/<name>/styles`). A bare top-level rule outside the wrapper is
 *      a violation. The one exception is an `@property` registration of the
 *      component's own `--cinder-*` or `--_cinder-*` property, which must sit
 *      outside the wrapper: a registration sets no style, so it has no layer to
 *      lose, and the pinned Bun rejects `@property` inside `@layer`.
 *   4. The FIRST non-comment node must be the cascade-layer order prelude
 *      `@layer cinder.tokens, cinder.foundation, cinder.components, cinder.utilities;`
 *      (see {@link LAYER_ORDER_PRELUDE}). Each component imports its own sidecar, so a
 *      sidecar can load BEFORE `@lostgradient/cinder`; the prelude guarantees the
 *      layer order is declared up front rather than inferred from insertion
 *      order (which would silently invert the cascade). Re-declaring the same
 *      order after `@lostgradient/cinder` already ran is a spec no-op.
 *   5. No `@import`. A component imports the sheets it needs in its `<script>`,
 *      its own last, so each sheet loads once however many components use it.
 *
 * Scoped descendants are allowed (e.g. `.button *`, `.alert :where(html)`).
 * The check distinguishes these from forbidden globals by walking the parsed
 * selector AST and inspecting the FIRST compound — the rule's "effective top
 * level" — rather than text-matching the raw selector string.
 *
 * Used as a pre-emit gate in `scripts/build.ts`: any violation aborts the
 * build before sidecars are copied into `dist/`.
 */

import { parse, type AtRule, type Container, type Document, type Root } from 'postcss';
import selectorParser from 'postcss-selector-parser';

export type CssViolation = {
  file: string;
  line: number;
  column: number;
  selector?: string;
  message: string;
};

/**
 * The single cascade layer every component CSS sidecar must self-declare.
 * Exported as the one source of truth so the build gate, the dist-side
 * verification, and the invariant test all agree on the name.
 */
export const COMPONENT_LAYER_NAME = 'cinder.components';

/**
 * The four cinder cascade layers, in priority order. Declared once at the top
 * of `src/styles/index.css` so `@layer` order is established before any
 * component CSS loads — and now ALSO prepended to every component sidecar so a
 * direct `@lostgradient/cinder/<name>/styles` import (or the build's injected
 * `import '@lostgradient/cinder/<name>/styles'`) that lands BEFORE `@lostgradient/cinder` cannot
 * invert the cascade. Re-declaring the same order is a spec no-op when the base
 * already ran, and establishes the correct order when the sidecar loads first.
 */
export const LAYER_ORDER = [
  'cinder.tokens',
  'cinder.foundation',
  'cinder.components',
  'cinder.utilities',
] as const;

/**
 * The exact `@layer` order-declaration statement (no block body) that must be
 * the FIRST line of every component CSS sidecar. Exported so the build, the
 * sidecar-rewrite script, and the invariant tests all agree on one string.
 */
export const LAYER_ORDER_PRELUDE = `@layer ${LAYER_ORDER.join(', ')};`;

/**
 * Whether a top-level AST node is the `@layer cinder.tokens, …;` order-
 * declaration prelude — a `@layer` at-rule with no block body whose params name
 * exactly the four cinder layers in priority order. Distinguished from the
 * `@layer cinder.components { … }` wrapper by the absence of a block body and
 * the multi-layer params.
 */
function isLayerOrderPreludeNode(node: { type: string }): boolean {
  if (node.type !== 'atrule') return false;
  // eslint-disable-next-line no-unsafe-type-assertion -- runtime-checked: node.type === 'atrule' above.
  const atRule = node as AtRule;
  return (
    atRule.name === 'layer' &&
    atRule.nodes === undefined &&
    // Normalize comma-separated layer names (collapse incidental whitespace
    // between them) before comparing, so incidental whitespace does not hide the prelude.
    atRule.params
      .split(',')
      .map((part) => part.trim())
      .join(', ') === LAYER_ORDER.join(', ')
  );
}

/**
 * Whether a top-level AST node is the `@layer cinder.components { … }` wrapper —
 * a `@layer` at-rule whose params name exactly the component layer AND that has
 * a block body (rejecting the statement form `@layer cinder.components;`).
 */
function isComponentLayerNode(node: { type: string }): boolean {
  if (node.type !== 'atrule') return false;
  // The `type === 'atrule'` runtime check guarantees this is a postcss AtRule,
  // but the loose `{ type: string }` param type can't carry that narrowing.
  // eslint-disable-next-line no-unsafe-type-assertion -- runtime-checked: node.type === 'atrule' above.
  const atRule = node as AtRule;
  return (
    atRule.name === 'layer' &&
    atRule.params.trim() === COMPONENT_LAYER_NAME &&
    atRule.nodes !== undefined
  );
}

/**
 * Whether a top-level AST node registers one of Cinder's own custom properties. A registration sets
 * no style and applies to the whole document wherever it sits, so it may stay outside the component
 * layer.
 */
function isPropertyRegistrationNode(node: { type: string }): boolean {
  if (node.type !== 'atrule') return false;
  // eslint-disable-next-line no-unsafe-type-assertion -- runtime-checked: node.type === 'atrule' above.
  const atRule = node as AtRule;
  return atRule.name === 'property' && /^--_?cinder-[\w-]+$/.test(atRule.params.trim());
}

/**
 * Whether the sheet is the layer-order prelude and one component layer, with nothing outside them but
 * registrations of Cinder's own custom properties.
 */
export function isSingleComponentLayer(root: Root): boolean {
  const rest = root.nodes.filter(
    (node) =>
      node.type !== 'comment' &&
      !isLayerOrderPreludeNode(node) &&
      !isPropertyRegistrationNode(node),
  );
  return rest.length === 1 && isComponentLayerNode(rest[0]!);
}

const FUNCTIONAL_PSEUDOS = new Set([':is', ':where', ':not', ':has', ':matches']);

/**
 * Decide whether a compound selector contains a class anchor — directly, or
 * recursively inside a functional pseudo like `:is(.button)` / `:where(.button)`.
 * Component CSS sidecars must always start with a class anchor so the rules
 * stay scoped to the component. Everything else (`:root`, `html`, `body`,
 * universal `*`, bare attribute selectors, raw tags) is global at the top
 * level and belongs in the foundation / tokens layer.
 */
function compoundHasClassAnchor(nodes: readonly selectorParser.Node[]): boolean {
  for (const node of nodes) {
    if (node.type === 'combinator') break;
    if (node.type === 'class') return true;
    // Attribute selectors anchored to the `data-cinder-*` namespace are the
    // documented convention for state-driven scoping in cinder (see
    // `steps.css`: `[data-cinder-state='current'] .cinder-steps__marker`).
    // The `data-cinder-` prefix is component-scoped by namespace, equivalent
    // in intent to a `.cinder-*` class anchor.
    if (node.type === 'attribute' && node.attribute.toLowerCase().startsWith('data-cinder-')) {
      return true;
    }
    // `:is(.button)` and `:where(.button-icon, .button-label)` are valid
    // scoped anchors — recurse into the functional pseudo's argument selectors.
    if (node.type === 'pseudo' && FUNCTIONAL_PSEUDOS.has(node.value.toLowerCase())) {
      for (const inner of node.nodes ?? []) {
        if (compoundHasClassAnchor(inner.nodes)) return true;
      }
    }
  }
  return false;
}

/**
 * Render the first compound of a parsed selector back to a string for use in
 * a violation message. We stop at the first combinator so the message points
 * at the offending anchor rather than the whole selector chain.
 */
function describeFirstCompound(nodes: readonly selectorParser.Node[]): string {
  const compoundParts: string[] = [];
  for (const node of nodes) {
    if (node.type === 'combinator') break;
    compoundParts.push(String(node));
  }
  const joined = compoundParts.join('').trim();
  return joined === '' ? '(empty)' : joined;
}

/**
 * Inspect a single CSS selector and decide whether its FIRST compound is
 * suitably component-scoped. Returns the offending compound as a string when
 * the selector targets a global; returns `null` when the compound is anchored
 * to a class (or to a class nested inside `:is()` / `:where()` / `:not()` /
 * `:has()`).
 *
 * The "first compound must have a class anchor" rule is strict by design:
 * - Rejects `:root`, `html`, `body`, raw `button`, `[data-theme]`, `*:focus`,
 *   `:where(:root)`, `:is(html, body)`, etc.
 * - Accepts `.cinder-button`, `.cinder-button:hover`, `.button[data-state]`,
 *   `:where(.button, .button-icon)`, etc.
 * - Scoped descendants like `.button *`, `.button > [data-slot]` start with
 *   `.button` so they pass.
 */
function firstCompoundIsGlobal(selectorString: string): string | null {
  let offendingCompound: string | null = null;
  selectorParser((root) => {
    root.each((selector) => {
      if (!compoundHasClassAnchor(selector.nodes)) {
        offendingCompound = describeFirstCompound(selector.nodes);
      }
    });
  }).processSync(selectorString);
  return offendingCompound;
}

export async function checkComponentCss(file: string): Promise<CssViolation[]> {
  const source = await Bun.file(file).text();
  return checkComponentCssSource(source, file);
}

export function checkComponentCssSource(source: string, file: string): CssViolation[] {
  const violations: CssViolation[] = [];

  let root: Root;
  try {
    root = parse(source, { from: file });
  } catch (error) {
    violations.push({
      file,
      line: 1,
      column: 1,
      message: `Could not parse CSS: ${error instanceof Error ? error.message : String(error)}`,
    });
    return violations;
  }

  // A bundler inlines an `@import` into every sheet that names it, so a shared component's rules ship
  // once per importer. A module graph loads each sheet once.
  root.walkAtRules('import', (atRule) => {
    violations.push({
      file,
      line: atRule.source?.start?.line ?? 1,
      column: atRule.source?.start?.column ?? 1,
      message:
        "Component CSS may not use `@import`: a bundler copies the imported rules into every sheet that names them. Import the stylesheet in the component's `<script>`, before the component's own.",
    });
  });

  // Bun 1.4 warns on a nested `@property`, and the application builds fail on any warning.
  root.walkAtRules('property', (atRule) => {
    if (atRule.parent?.type === 'root') return;
    violations.push({
      file,
      line: atRule.source?.start?.line ?? 1,
      column: atRule.source?.start?.column ?? 1,
      message: `\`@property ${atRule.params}\` must sit at the top level of the sheet, outside \`@layer ${COMPONENT_LAYER_NAME}\`: Bun rejects it inside another at-rule.`,
    });
  });

  const topLevel = root.nodes.filter((node) => node.type !== 'comment');

  // Declare the layer order first, even when this sheet loads before the aggregator.
  if (!topLevel.some(isLayerOrderPreludeNode)) {
    const target = topLevel[0] ?? root;
    violations.push({
      file,
      line: target.source?.start?.line ?? 1,
      column: target.source?.start?.column ?? 1,
      message: `Component CSS sidecar must begin with the cascade-layer order prelude \`${LAYER_ORDER_PRELUDE}\` as its first line, so a sidecar loaded before \`@lostgradient/cinder\` does not invert the cascade. Add it by hand, or with the sidecar-prelude rewrite.`,
    });
  } else if (!isLayerOrderPreludeNode(topLevel[0]!)) {
    const target = topLevel[0]!;
    violations.push({
      file,
      line: target.source?.start?.line ?? 1,
      column: target.source?.start?.column ?? 1,
      message: `The cascade-layer order prelude \`${LAYER_ORDER_PRELUDE}\` must be the FIRST line of the sidecar (before any \`@layer ${COMPONENT_LAYER_NAME} { … }\` block).`,
    });
  }

  // Direct subpath imports must keep their layer even without the Cinder aggregator.
  if (!isSingleComponentLayer(root)) {
    const offender = topLevel.find(
      (node) =>
        !isComponentLayerNode(node) &&
        !isLayerOrderPreludeNode(node) &&
        !isPropertyRegistrationNode(node),
    );
    const target = offender ?? root;
    violations.push({
      file,
      line: target.source?.start?.line ?? 1,
      column: target.source?.start?.column ?? 1,
      message: `Component CSS sidecar rules must live inside a single top-level \`@layer ${COMPONENT_LAYER_NAME} { … }\` wrapper so the layer assignment survives a direct subpath import. Wrap the file contents in \`@layer ${COMPONENT_LAYER_NAME} { … }\`.`,
    });
  }

  root.walkRules((rule) => {
    // Rules nested under another rule (CSS nesting) are inherently scoped to a
    // parent compound — they cannot define globals at the effective top level.
    if (rule.parent?.type === 'rule') return;

    // `@keyframes` selectors are stop markers (`from`, `to`, `50%`), not
    // descendant selectors that target the document tree. The keyframes rule
    // itself is scoped via its `animation-name` consumer.
    for (
      let ancestor: Container | Document | undefined = rule.parent;
      ancestor && ancestor.type !== 'root';
      ancestor = ancestor.parent
    ) {
      if (ancestor.type === 'atrule') {
        // eslint-disable-next-line no-unsafe-type-assertion -- runtime-checked: ancestor.type === 'atrule' above narrows this postcss node to an AtRule.
        const atRule = ancestor as AtRule;
        if (/^(-\w+-)?keyframes$/i.test(atRule.name)) return;
      }
    }

    // Rules nested under at-rules other than `@layer` (e.g. `@media`,
    // `@supports`, `@container`) are still subject to their own top-level
    // selector rules.
    for (const rawSelector of rule.selectors) {
      const offending = firstCompoundIsGlobal(rawSelector);
      if (offending !== null) {
        violations.push({
          file,
          line: rule.source?.start?.line ?? 1,
          column: rule.source?.start?.column ?? 1,
          selector: rawSelector,
          message: `Selector \`${rawSelector}\` is not anchored to a class — its first compound is \`${offending}\`. Component CSS sidecars must scope rules to component classes (or class lists nested in \`:is()\` / \`:where()\`); tokens, resets, and globals belong in the foundation layer.`,
        });
      }
    }
  });

  return violations;
}

export function formatViolation(violation: CssViolation): string {
  const location = `${violation.file}:${violation.line}:${violation.column}`;
  // The selector, when present, is already embedded in `message`, so the
  // formatted line is the same shape either way.
  return `${location}  ${violation.message}`;
}
