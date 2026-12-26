/**
 * Tests the import graph cannot reach, and the changes that must still select them.
 *
 * A test that reads workspace files by a path it computes at run time (`join(COMPONENTS, name,
 * `${name}.types.ts`)` for every `name` in a list) has no import edge and no path literal to any
 * file it reads, so `affected-tests-selection.ts` cannot connect a change to it. COR-2645: #1214
 * added two `DataList` props without recording them in Cinder's frozen API contract, and its
 * pull-request checks passed because `api-contract.test.ts` was never selected.
 *
 * Each rule names the changed paths that arm it and the tests it then selects. Three planners read
 * this list: `selectTests` (`scripts/affected-tests.ts`, the pull-request lane),
 * `computeEvidencePlan` (`scripts/chef/verification-plan.ts`, targeted runs) and `directTests`
 * (`scripts/chef/focused-checks.ts`, the worker's local gate, which takes the fast-lane tests only).
 * A rule only ever adds tests; it never removes one from a lane. The rules from the Skeleton
 * footprint through the root `package.json` each name a test that went red on `main` because a
 * change to what it reads landed with the test unrun (2026-11-28 and 2026-11-29).
 *
 * The list was found by tracing the files every candidate test reads and keeping those whose reads
 * no import edge or path literal reaches and a changed file does not select (COR-2645). A test that
 * reads a new family of files by a computed path belongs here too.
 */

export interface ComputedPathRule {
  /** A changed path under any of these prefixes, or matching any of these patterns, arms the rule. */
  changed: readonly (string | RegExp)[];
  /** The workspace directory that holds the tests, `''` for the repository root. */
  workspace: string;
  /** The tests the rule selects: exact repository-relative paths, or patterns over them. */
  tests: readonly (string | RegExp)[];
  /** What the tests read that no import reaches. */
  reads: string;
  /**
   * Playwright specifications the change also needs as related evidence. No fast lane can run one,
   * so the planners name it for CI instead: `computeEvidencePlan` adds it to the end-to-end specs,
   * and the focused checks list it as a pending obligation.
   */
  specs?: readonly string[];
}

/**
 * A path under `subpath` of any Cinder workspace: core, the examples workspace, and each family
 * workspace extracted from core, which is every `components/*` workspace but those named here.
 */
const cinder = (subpath = ''): RegExp =>
  new RegExp(`^components/(?!(?:chat|editor|terminal|tokens|foundation)/)[^/]+/${subpath}`);
/**
 * The workspace directory that holds a repository path. A Cinder test's rule takes its workspace
 * from the test's path, so the path stays the one place that says where the test lives as
 * components move from core into family workspaces.
 */
const workspaceOf = (path: string): string => path.split('/').slice(0, 2).join('/');
const SOURCE_STYLE_IMPORTS = 'components/core/src/styles/source-style-imports.slow.test.ts';
const BANNER_WARNING_TINT = 'components/examples/src/components/banner/banner-warning-tint.test.ts';
const SKELETON_FOOTPRINT = 'components/examples/src/components/skeleton/skeleton-footprint.test.ts';
const TOKENS = 'components/tokens/';
const FOUNDATION = 'components/foundation/';
const CHAT = 'components/chat/';
const EDITOR = 'components/editor/';
const TERMINAL = 'components/terminal/';
const PLAYGROUND = 'applications/playground/';
const INTERBOROUGH_ROUTES = 'applications/interborough/src/routes/';

/**
 * The Bureau sources that make up its operation contract: the files that define an operation, the
 * shared operation schemas, the handler's registry, and the workspace field inventory. A Bureau
 * change outside them (a store, a runtime, a test) does not arm the contract rules.
 */
const BUREAU_OPERATION_CONTRACT: readonly (string | RegExp)[] = [
  /^packages\/bureau\/src\/(?:http\/)?(?:management\/)?[^/]+-operations?\.ts$/,
  'packages/bureau/src/http/management/management-schemas.ts',
  'packages/bureau/src/http/create-bureau-handler.ts',
  'packages/bureau/src/http/workspace-projection-fields.json',
];

export const computedPathRules: readonly ComputedPathRule[] = [
  {
    changed: [cinder()],
    workspace: 'components/core',
    tests: [/^components\/core\/src\/[^/]+\.test\.ts$/],
    reads: 'Cinder component files by a path it computes',
  },
  {
    changed: [cinder('src/components/')],
    workspace: 'components/examples',
    tests: [/^components\/examples\/src\/.+\.test\.ts$/],
    reads:
      'the examples beside it and Cinder component stylesheets and documents by a path it computes',
  },
  {
    changed: [cinder('src/'), `${FOUNDATION}src/`],
    workspace: workspaceOf(SOURCE_STYLE_IMPORTS),
    tests: [SOURCE_STYLE_IMPORTS],
    reads: 'Cinder component sources and stylesheets by a path it computes',
  },
  {
    changed: [cinder('src/'), `${FOUNDATION}src/`],
    workspace: workspaceOf(BANNER_WARNING_TINT),
    tests: [BANNER_WARNING_TINT],
    reads: 'Cinder component sources and stylesheets by a path it computes',
  },
  {
    changed: [cinder('src/'), `${FOUNDATION}src/`],
    workspace: 'components/foundation',
    tests: [
      'components/foundation/src/styles/component-variables-contract.test.ts',
      'components/foundation/src/styles/components/row-item.test.ts',
      'components/foundation/src/styles/components/label-value.test.ts',
    ],
    reads: 'Cinder and foundation component sources and stylesheets by a path it computes',
  },
  {
    changed: [cinder('src/'), 'applications/interborough/src/'],
    workspace: 'components/tokens',
    tests: [
      'components/tokens/src/styles/check-token-contrast-border-indicators.test.ts',
      'components/tokens/src/styles/check-token-contrast-borders.test.ts',
      'components/tokens/src/styles/check-token-contrast-code-block.test.ts',
      'components/tokens/src/tokens/modal-surface-pairing.test.ts',
    ],
    reads: 'Cinder and Interborough component sources and stylesheets by a path it computes',
  },
  {
    changed: [cinder(), FOUNDATION, CHAT, EDITOR],
    workspace: 'components/foundation',
    tests: ['components/foundation/src/styles/border-tier-corpus-audit.test.ts'],
    reads: 'every component library source file by a path it computes',
  },
  {
    changed: [cinder(), CHAT, EDITOR],
    workspace: 'packages/component-tooling',
    tests: [
      'packages/component-tooling/src/styles/border-tier-classification.test.ts',
      'packages/component-tooling/src/styles/border-tier-container-roots.test.ts',
    ],
    reads: 'every component library source file by a path it computes',
  },
  {
    changed: [cinder('src/'), `${CHAT}src/`, `${EDITOR}src/`, `${TERMINAL}src/`],
    workspace: 'applications/playground',
    tests: [
      'applications/playground/src/component-page-overview-stage.test.ts',
      'applications/playground/src/shell-app/compound-parts.test.ts',
      'applications/playground/src/declared-examples.test.ts',
      'applications/playground/src/example-heading-levels.test.ts',
      'applications/playground/src/example-metadata.test.ts',
    ],
    reads:
      'component library sources, the examples beside each component, and example manifests by a path it computes',
  },
  {
    changed: [`${PLAYGROUND}src/`],
    workspace: 'applications/playground',
    tests: [
      'applications/playground/src/component-page-overview-stage.test.ts',
      'applications/playground/src/declared-examples.test.ts',
      'applications/playground/src/example-metadata.test.ts',
    ],
    reads: 'the component examples the playground discovers, by a path it computes',
  },
  {
    changed: [cinder('src/styles/'), `${FOUNDATION}src/styles/`],
    workspace: 'components/editor',
    tests: ['components/editor/src/lib/components/markdown-editor/editor-skeleton.sr-only.test.ts'],
    reads: 'a Cinder stylesheet by a path it computes',
  },
  {
    changed: [`${CHAT}src/`],
    workspace: 'components/chat',
    tests: ['components/chat/src/lib/package-style-contracts.test.ts'],
    reads: 'Chat component sources by a path it computes',
  },
  {
    changed: ['packages/bureau/src/'],
    workspace: 'packages/bureau',
    tests: [
      'packages/bureau/src/sources/bundle-boundary.test.ts',
      'packages/bureau/src/settings/setting-owners.test.ts',
      'packages/bureau/src/bureau-seams/construction-window.test.ts',
    ],
    reads: 'Bureau sources by a path it computes',
  },
  {
    changed: [...BUREAU_OPERATION_CONTRACT],
    workspace: 'packages/bureau',
    tests: [
      'packages/bureau/src/http/wire-golden.test.ts',
      'packages/bureau/src/http/operation-descriptions.test.ts',
      'packages/bureau/src/http/bureau-handler-authorization.test.ts',
      'packages/bureau/src/http/workspace-privacy.test.ts',
    ],
    reads:
      'the served operations, their schemas and descriptions, through the handler: the OpenRPC, OpenAPI and AsyncAPI goldens (regenerate with `(cd packages/bureau && bun scripts/update-wire-golden.ts)`), every operation description, an authorization probe of every operation, and the workspace field inventory (COR-2928)',
  },
  {
    changed: [...BUREAU_OPERATION_CONTRACT],
    workspace: 'applications/interborough',
    tests: [
      'applications/interborough/src/host/scope-gate.test.ts',
      'applications/interborough/src/host/scope-classification.test.ts',
    ],
    reads:
      "the Bureau operation sources, to classify each operation that may write under an Interborough API scope or an explicit exemption in the host's scope gate (COR-2928)",
  },
  {
    changed: ['packages/memory/src/'],
    workspace: 'packages/memory',
    tests: ['packages/memory/test/create-in-memory-evidence-projection-storage.test.ts'],
    reads: 'Memory sources by a path it computes',
  },
  {
    changed: [cinder('src/components/'), cinder('src/styles/'), `${FOUNDATION}src/styles/`],
    workspace: workspaceOf(SKELETON_FOOTPRINT),
    tests: [SKELETON_FOOTPRINT],
    reads: 'the stylesheets of the rows its placeholders stand in for, by a relative URL',
  },
  {
    changed: [
      cinder('src/'),
      `${FOUNDATION}src/`,
      `${TOKENS}src/`,
      'applications/interborough/src/',
    ],
    workspace: 'applications/interborough',
    tests: ['applications/interborough/tests/source-styles.test.ts'],
    reads: "Cinder's token stylesheet and every Interborough source file by a path it computes",
  },
  {
    changed: [`${TOKENS}src/tokens/`, `${TOKENS}src/styles/`],
    workspace: 'applications/playground',
    tests: ['applications/playground/src/shell-app/theme-color-editors.test.ts'],
    reads: "Cinder's theme token values through the runtime theme sources",
  },
  {
    changed: ['applications/interborough/tests/e2e/'],
    workspace: 'applications/interborough',
    tests: ['applications/interborough/scripts/design-review-capture.test.ts'],
    reads: 'the titles and captured routes of every end-to-end specification by a path it computes',
  },
  {
    changed: [cinder('src/'), `${CHAT}src/`, `${EDITOR}src/`],
    workspace: 'packages/component-tooling',
    tests: ['packages/component-tooling/scripts/lib/metadata-files.test.ts'],
    reads: "each component library's examples documents and the schema files they name",
  },
  {
    changed: [/^(?:components|packages)\/[^/]+\/src\/.*\.svelte$/],
    workspace: '',
    tests: ['scripts/svelte-compile-warnings.slow.test.ts'],
    reads: 'every component, which it compiles with the oldest and a newer Svelte',
  },
  {
    changed: ['packages/billing/README.md', 'testing/workerd/billing-consumer/'],
    workspace: 'testing/workerd',
    tests: ['testing/workerd/src/billing-guide.integration.test.ts'],
    reads: "the billing README's guide and every file of the application it builds",
  },
  {
    changed: ['package.json'],
    workspace: '',
    tests: ['scripts/chef/text-guards.test.ts', 'scripts/owner-rules.test.ts'],
    reads: "the root package.json's lint:guards chain",
  },
  {
    changed: [`${CHAT}browser/`, `${EDITOR}browser/`, `${TERMINAL}browser/`],
    workspace: '',
    tests: ['scripts/check-playwright-collection.test.ts'],
    reads: 'the component libraries browser harnesses by a path it computes',
  },
  {
    changed: [`${INTERBOROUGH_ROUTES}agents/`],
    workspace: 'applications/interborough',
    tests: [
      `${INTERBOROUGH_ROUTES}agents/agent-pages.test.ts`,
      `${INTERBOROUGH_ROUTES}agents/agent-tabs.test.ts`,
    ],
    reads:
      'the rendered Agent frame, header and tab error surface that every Agent route source shapes (COR-2926)',
  },
  {
    changed: [
      `${INTERBOROUGH_ROUTES}agent-editor/agent-editor-form.svelte`,
      `${INTERBOROUGH_ROUTES}agent-editor/agent-editor-model-field.svelte`,
      `${INTERBOROUGH_ROUTES}agent-editor/agent-editor-models.ts`,
      `${INTERBOROUGH_ROUTES}agent-editor/agent-editor-page.svelte`,
      `${INTERBOROUGH_ROUTES}agent-editor/agent-editor-saved-model.svelte`,
      `${INTERBOROUGH_ROUTES}agent-editor/agent-editor-state.svelte.ts`,
    ],
    workspace: 'applications/interborough',
    tests: [
      `${INTERBOROUGH_ROUTES}agent-editor/agent-editor-new-form.test.ts`,
      `${INTERBOROUGH_ROUTES}agent-editor/agent-editor-page.test.ts`,
      `${INTERBOROUGH_ROUTES}agent-editor/agent-editor-model-field.test.ts`,
      `${INTERBOROUGH_ROUTES}agent-editor/agent-editor-models.test.ts`,
      `${INTERBOROUGH_ROUTES}agent-editor/agent-editor-tool-picker.test.ts`,
      `${INTERBOROUGH_ROUTES}agent-editor/agent-try-drawer.test.ts`,
    ],
    specs: ['applications/interborough/tests/e2e/first-run.spec.ts'],
    reads:
      'the model an agent starts with and whether a field is required, as the create form, the model picker and Try before save each render it (COR-2926)',
  },
];

export interface ComputedPathSelection {
  /** The repository-relative test path. */
  path: string;
  /** The workspace directory that holds it. */
  workspace: string;
  /** Why the import graph does not reach it, for `--explain`. */
  reason: string;
}

/** Whether a changed path arms a rule: it starts with a prefix, or a pattern matches it. */
const armsRule = (changed: readonly string[], rule: ComputedPathRule): boolean =>
  changed.some((path) =>
    rule.changed.some((entry) =>
      typeof entry === 'string' ? path.startsWith(entry) : entry.test(path),
    ),
  );

const matches = (test: string | RegExp, path: string): boolean =>
  typeof test === 'string' ? test === path : test.test(path);

/** The tests a change selects by rule, from the paths that exist. Pure. */
export function computedPathTests(
  changed: readonly string[],
  paths: Iterable<string>,
): ComputedPathSelection[] {
  const armed = computedPathRules.filter((rule) => armsRule(changed, rule));
  if (armed.length === 0) return [];
  const found = new Map<string, ComputedPathSelection>();
  for (const path of paths) {
    for (const rule of armed) {
      if (found.has(path) || !rule.tests.some((test) => matches(test, path))) continue;
      found.set(path, { path, workspace: rule.workspace, reason: `${path} reads ${rule.reads}` });
    }
  }
  return [...found.values()].toSorted((a, b) => a.path.localeCompare(b.path));
}

/**
 * The Playwright specifications a change selects by rule, that exist. They are
 * related evidence for CI, never a fast-lane test. Pure.
 */
export function computedPathSpecs(
  changed: readonly string[],
  exists: (path: string) => boolean,
): string[] {
  const specs = new Set<string>();
  for (const rule of computedPathRules) {
    if (!armsRule(changed, rule)) continue;
    for (const spec of rule.specs ?? []) if (exists(spec)) specs.add(spec);
  }
  return [...specs].toSorted();
}
