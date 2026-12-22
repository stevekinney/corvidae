import { join, relative } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { parse, type ChildNode } from 'postcss';

import {
  COMPONENT_LAYER_NAME,
  isSingleComponentLayer,
} from '@lostgradient/component-tooling/scripts/check-component-css.ts';
import {
  cinderSource,
  cinderSourceDirectories,
} from '@lostgradient/component-tooling/test/cinder-source.test-support.ts';

/**
 * Every component CSS file that reaches the cascade must carry its own
 * `@layer cinder.components { … }` wrapper so the layer assignment is intrinsic
 * to the file and survives a direct subpath import (`@lostgradient/cinder/<name>/styles`),
 * rather than depending on the aggregator's `@import … layer(cinder.components)`.
 *
 * Without an intrinsic wrapper, a consumer importing a component's CSS directly
 * (or the `index.css` aggregator after it drops the `layer()` qualifier on
 * `components.css`) lands those rules OUTSIDE any cascade layer — the highest
 * priority — making them un-overridable by utilities or consumer styles. That
 * silently breaks the cascade contract.
 *
 * This asserts the structural invariant directly against the parsed CSS AST:
 * after ignoring comments, the only top-level node in each file is a single
 * `@layer cinder.components` block. No style-producing rule or at-rule may live
 * outside it. The shape check is shared with the build gate
 * (`isSingleComponentLayer` in `check-component-css.ts`) so both agree.
 */

const repoRoot = join(import.meta.dir, '..', '..');

/** The foundation workspace, beside Cinder: it owns the shared partials under `src/styles/components`. */
const FOUNDATION = '../foundation';

/**
 * Files under `directory` (one package root, as a path from Cinder's), as paths from Cinder's
 * package root.
 */
async function scanGlob(pattern: string, directory = '.'): Promise<string[]> {
  const glob = new Bun.Glob(pattern);
  const files: string[] = [];
  for await (const file of glob.scan(join(repoRoot, directory))) {
    if (file.includes('.test.')) continue;
    files.push(join(directory, file));
  }
  return files;
}

/** Cinder's package root and each family workspace's, as paths from Cinder's package root. */
const CINDER_PACKAGES = cinderSourceDirectories().map((source) =>
  relative(repoRoot, join(source, '..')),
);

/** `scanGlob` across Cinder and every family workspace: a component's files live in its family. */
async function scanCinder(pattern: string): Promise<string[]> {
  const perPackage = await Promise.all(CINDER_PACKAGES.map((root) => scanGlob(pattern, root)));
  return perPackage.flat();
}

/**
 * CSS files imported DIRECTLY by component source (`import './foo.css'` in a
 * `.svelte` or `.ts`) rather than through the `@lostgradient/cinder` aggregator. These
 * still reach a consumer's cascade, so they are subject to the same invariant.
 *
 * `markdown-editor.svelte` used to import `prosemirror.css` this way — a
 * non-sidecar CSS file living under a component's own directory rather than
 * matching the `<name>/<name>.css` convention. That component (and
 * `prosemirror.css` with it) moved to `@lostgradient/editor` — see
 * `documentation/decisions/package-boundaries.md` — so cinder currently has no
 * component with a non-sidecar direct CSS import. The scan still runs (and
 * still feeds `wrappedCssFiles()` below) so it keeps catching the pattern the
 * moment a future component reintroduces one.
 */
async function directlyImportedComponentCss(): Promise<string[]> {
  const sources = await scanCinder('src/components/**/*.{svelte,ts}');
  const importPattern = /import\s+['"](\.[^'"]+\.css)['"]/g;
  const found = new Set<string>();
  for (const source of sources) {
    const absolute = join(repoRoot, source);
    const text = await Bun.file(absolute).text();
    for (const match of text.matchAll(importPattern)) {
      // Resolve the relative specifier against the importing file's directory,
      // then re-express it relative to the package root for comparison.
      const resolved = join(source, '..', match[1]!);
      found.add(resolved);
    }
  }
  return [...found];
}

/**
 * The full set of component CSS files subject to the wrapper invariant:
 * per-component sidecars under `src/components/`, the shared partials under
 * `src/styles/components/`, and any CSS imported directly by component source.
 */
async function wrappedCssFiles(): Promise<string[]> {
  const sidecars = await scanCinder('src/components/**/*.css');
  const partials = await scanGlob('src/styles/components/**/*.css', FOUNDATION);
  const directImports = await directlyImportedComponentCss();
  const union = new Set([...sidecars, ...partials, ...directImports]);
  return [...union].toSorted();
}

function describeShape(source: string, file: string): string {
  const root = parse(source, { from: file });
  return root.nodes
    .filter((node) => node.type !== 'comment')
    .map((node) =>
      node.type === 'atrule'
        ? `@${node.name} ${node.params}`.trim()
        : node.type === 'rule'
          ? node.selector
          : node.type,
    )
    .join(' | ');
}

async function isWrapped(file: string): Promise<boolean> {
  const path = join(repoRoot, file);
  const source = await Bun.file(path).text();
  return isSingleComponentLayer(parse(source, { from: path }));
}

describe('component CSS @layer invariant', () => {
  test('discovers a substantial set of component CSS files', async () => {
    const files = await wrappedCssFiles();
    expect(files.length).toBeGreaterThan(100);
  });

  // Whole-tree CSS parsing can exceed Bun's 5s default under CPU contention.
  test('every component CSS file wraps its rules in a single @layer cinder.components block', async () => {
    const files = await wrappedCssFiles();
    const offenders: string[] = [];

    for (const file of files) {
      if (!(await isWrapped(file))) {
        const source = await Bun.file(join(repoRoot, file)).text();
        offenders.push(`${file} → ${describeShape(source, file)}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  test('directly-imported component CSS discovery finds only real, wrapped files', async () => {
    // Codex flagged that CSS imported by a component's source — not via the
    // aggregator — could be a coverage hole. cinder has no non-sidecar direct
    // CSS import today (the one example, prosemirror.css, moved to
    // @lostgradient/editor with markdown-editor.svelte), so this asserts the
    // discovery mechanism is still sound rather than pinning a specific file:
    // every path it finds exists and carries the wrapper.
    const directImports = await directlyImportedComponentCss();
    for (const file of directImports) {
      expect(await Bun.file(join(repoRoot, file)).exists()).toBe(true);
      expect(await isWrapped(file)).toBe(true);
    }
  });
});

/**
 * Layer-membership regression for direct subpath imports.
 *
 * This is the structural precondition for the documented override behavior: a
 * consumer that imports a component's CSS file DIRECTLY (e.g. `@lostgradient/cinder`,
 * NOT `@lostgradient/cinder`) and declares its own `@layer app` override after
 * `@layer cinder.components, app;` expects `@layer app` to win. That only holds
 * if the directly-imported file's rules are INSIDE `@layer cinder.components`.
 * Before this fix, `badge.css` held bare rules: a direct import dropped them
 * outside any layer, where they outrank every layered rule and the override
 * silently loses.
 *
 * This asserts MEMBERSHIP (every cascade-relevant rule lives in
 * `cinder.components`) against the parsed AST — NOT real cascade resolution,
 * which needs a browser. Layer membership is the only thing this change
 * controls; the named-layer ordering remains the consumer's responsibility.
 */
describe('direct-subpath layer membership regression', () => {
  /**
   * Walk a parsed file and collect every style rule's enclosing top-level
   * layer name (or `null` when a rule sits outside any layer). `@keyframes`
   * stops are not document-targeting style rules, so they are skipped.
   */
  function topLevelLayerOfEveryRule(source: string, file: string): (string | null)[] {
    const root = parse(source, { from: file });
    const layers: (string | null)[] = [];

    const visit = (nodes: ChildNode[], layer: string | null): void => {
      for (const node of nodes) {
        if (node.type === 'rule') {
          layers.push(layer);
        } else if (node.type === 'atrule') {
          if (node.name === 'layer' && node.nodes) {
            visit(node.nodes, node.params.trim());
          } else if (/^(-\w+-)?keyframes$/i.test(node.name)) {
            // animation stops, not document-targeting rules
          } else if (node.nodes) {
            // @media / @supports / @container inherit the enclosing layer
            visit(node.nodes, layer);
          }
        }
      }
    };

    visit(root.nodes, null);
    return layers;
  }

  async function assertEveryRuleInComponentLayer(file: string): Promise<void> {
    const source = await Bun.file(join(repoRoot, file)).text();
    const layers = topLevelLayerOfEveryRule(source, file);
    expect(layers.length).toBeGreaterThan(0);
    // Not a single rule may sit outside the layer — that is the un-overridable
    // landmine this task removes.
    expect(layers.every((layer) => layer === COMPONENT_LAYER_NAME)).toBe(true);
  }

  test('badge.css rules all live in @layer cinder.components (override precondition)', async () => {
    await assertEveryRuleInComponentLayer(
      relative(repoRoot, cinderSource('components', 'badge', 'badge.css')),
    );
  });

  test('a directly-imported partial (json-highlight.css) is fully layered', async () => {
    await assertEveryRuleInComponentLayer(
      join(FOUNDATION, 'src/styles/components/json-highlight.css'),
    );
  });
});
