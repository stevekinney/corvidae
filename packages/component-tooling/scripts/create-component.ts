/**
 * Greenfield component scaffolding generator.
 *
 * This script creates a brand-new component skeleton
 * from scratch—the automated form of the manual steps in the Cinder README's
 * component authoring checklist.
 *
 * Cinder's components live in family workspaces (`components/<family>`; core holds none). A
 * component with no `--family` is a family of its own: the script writes the workspace
 * (`extract-families.ts`'s manifest, tsconfigs, README and entries) and adds it to core's
 * dependencies. `--family <existing>` puts the component in that family's workspace, and its
 * barrel gains the export. Either way `families.json` is derived again, so the generators find
 * the component.
 *
 * For a component name `<name>` (kebab-case),
 * it writes, below `components/<family>/`:
 *
 *   1. `src/components/<name>/<name>.svelte` — instance + module script. The
 *      module script re-exports the props type.
 *   1a. `src/components/<name>/<name>.meta.json` — VALID metadata with every
 *      required field (`category`, `status`, `purpose`) plus placeholder guidance.
 *   2. `src/components/<name>/<name>.types.ts` — a `<Pascal>Props` stub that the
 *      schema generator resolves.
 *   3. `src/components/<name>/index.ts` — the barrel (default + named export,
 *      plus the props type re-export).
 *   4. `src/components/<name>/<name>.test.ts` — a substantive sibling test (two
 *      mount assertions) so the component satisfies convention check #9
 *      (`hasSubstantiveTest`) the moment it is discovered.
 *   5. `src/components/<name>/README.md` — with the `generated:*` region markers
 *      the README renderer expects.
 *   6. `src/components/<name>/<name>.a11y.md` — the required design-review
 *      record and the conditional novel-interaction accessibility review.
 *
 * The placeholder values are intentionally generic — the contributor edits them
 * in place. They are chosen so that, immediately after creation, running
 * the `metadata` task produces drift-free artifacts and the metadata
 * validates cleanly through `scripts/lib/component-meta.ts`.
 *
 * This script does NOT regenerate schemas, the manifest, the package root
 * `src/index.ts` barrel, or `src/styles/components.css`. Run the component
 * artifact generator afterward: it writes all of them, the root barrel's
 * component exports and the CSS aggregator's imports included, so neither is
 * edited by hand. The aggregator's order is `src/styles/components-css-order.json`,
 * where the new stylesheet is placed by hand first.
 *
 * Usage:
 *   bun scripts/create-component.ts <name> [--family <existing-family>]
 *
 * Examples:
 *   bun scripts/create-component.ts my-widget                  # a new family, components/my-widget
 *   bun scripts/create-component.ts my-widget --family button  # components/button/src/components/my-widget
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { parseArgs } from 'node:util';

import { collectPropConventionViolations } from './check-prop-conventions.ts';
import { familyScaffoldFiles } from './extract-families.ts';
import { metaSchemaReference } from './lib/component-meta.ts';

const REPOSITORY_ROOT = join(import.meta.dir, '../../..');
const COMPONENTS_ROOT = join(REPOSITORY_ROOT, 'components');

/** A kebab-case component id: lowercase letters/digits separated by single hyphens. */
const KEBAB_CASE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export interface CreationContext {
  /** Logical name from the CLI: e.g. `my-widget`. */
  inputName: string;
  /** The bare component name (basename): e.g. `my-widget`, `json-viewer`. */
  name: string;
  /** Pascal-case form: `MyWidget`, `JsonViewer`. */
  pascalName: string;
  /** The family workspace that holds the component: `components/<family>`. */
  family: string;
  /** Absolute path to the family workspace. */
  familyRoot: string;
  /** Whether the family is new: the script writes its workspace and adds it to core. */
  newFamily: boolean;
  /** Absolute path to the new component directory. */
  directory: string;
  /**
   * Component directory relative to `src/components/`. Used in the printed
   * scaffold location and the root-barrel next-step path.
   */
  relativeDirectory: string;
  /** Import subpath consumers use: `@lostgradient/cinder/<name>` or `@lostgradient/cinder<name>`. */
  importPath: string;
}

/** Convert a kebab-case id to PascalCase (`my-widget` → `MyWidget`). */
function pascalCase(kebab: string): string {
  return kebab
    .split('-')
    .filter(Boolean)
    .map((segment) => segment[0]!.toUpperCase() + segment.slice(1))
    .join('');
}

/**
 * Build the creation context from the raw CLI name, validating the kebab id. With `family`, the
 * component goes in that existing family workspace; without it, in a new family named after it.
 */
export function buildContext(
  inputName: string,
  options: { family?: string; componentsRoot?: string } = {},
): CreationContext {
  const name = inputName;
  const componentsRoot = options.componentsRoot ?? COMPONENTS_ROOT;

  if (!KEBAB_CASE.test(name)) {
    throw new Error(
      `component name '${name}' is not kebab-case (lowercase, hyphen-separated, e.g. 'my-widget')`,
    );
  }
  const family = options.family ?? name;
  if (!KEBAB_CASE.test(family)) {
    throw new Error(`family name '${family}' is not kebab-case`);
  }
  const familyRoot = join(componentsRoot, family);
  const newFamily = options.family === undefined;
  if (newFamily && existsSync(familyRoot)) {
    throw new Error(
      `components/${family} already exists; pass --family ${family} to add the component to it`,
    );
  }
  if (!newFamily && !existsSync(join(familyRoot, 'package.json'))) {
    throw new Error(
      `components/${family} is not a workspace; omit --family to create a family named ${name}`,
    );
  }

  const pascalName = pascalCase(name);
  const relativeDirectory = name;
  const directory = join(familyRoot, 'src', 'components', name);
  const importPath = '@lostgradient/cinder';

  return {
    inputName,
    name,
    pascalName,
    family,
    familyRoot,
    newFamily,
    directory,
    relativeDirectory,
    importPath,
  };
}

/**
 * Render `<name>.meta.json`: a valid metadata file with placeholder values for every required
 * field, which `scripts/lib/component-meta.ts` reads and the inventory check holds to account.
 */
export function renderMeta(context: CreationContext): string {
  const { name, pascalName, directory } = context;
  const meta = {
    $schema: metaSchemaReference(directory),
    category: 'data-display',
    status: 'beta',
    purpose: `TODO: one-sentence description of what ${pascalName} renders and when to reach for it.`,
    tags: [name],
    useWhen: [`TODO: describe a scenario where ${pascalName} is the right choice.`],
    avoidWhen: [{ reason: 'TODO: describe when a different component fits better.' }],
    related: [],
    rationale:
      'Nearest alternative: TODO — name the nearest component and explain the interaction boundary.',
  };
  return `${JSON.stringify(meta, null, 2)}\n`;
}

/**
 * Render `<name>.svelte`. The module script re-exports the props type; the
 * instance script renders a class-tagged wrapper that forwards rest props.
 */
export function renderSvelte(context: CreationContext): string {
  const { name, pascalName } = context;
  const utilitiesImport = '@lostgradient/foundation/utilities/class-names.ts';
  return `<script lang="ts" module>
  export type { ${pascalName}Props } from './${name}.types.ts';
</script>

<script lang="ts">
  import { classNames } from '${utilitiesImport}';

  import type { ${pascalName}Props } from './${name}.types.ts';

  let { class: customClassName, children, ...rest }: ${pascalName}Props = $props();
</script>

<div class={classNames('cinder-${name}', customClassName)} {...rest}>
  {@render children()}
</div>
`;
}

/** Render `<name>.types.ts` — a `<Pascal>Props` stub the schema generator resolves. */
export function renderTypes(context: CreationContext): string {
  const { name, pascalName } = context;
  return `import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

/** Props for the ${pascalName} component. */
export type ${pascalName}Props = Omit<HTMLAttributes<HTMLDivElement>, 'class'> & {
  /** Custom class merged with \`.cinder-${name}\`. */
  class?: string;
  /** Rendered content. */
  children: Snippet;
};
`;
}

/** Reject a scaffold template change that would immediately violate the public prop vocabulary. */
export function assertScaffoldPropConventions(context: CreationContext): void {
  const filePath = `src/components/${context.relativeDirectory}/${context.name}.types.ts`;
  const violations = collectPropConventionViolations(renderTypes(context), filePath);
  if (violations.length === 0) return;
  throw new Error(
    [
      'component scaffold violates the public prop vocabulary:',
      ...violations.map(
        (violation) => `${violation.filePath}:${violation.line}: ${violation.message}`,
      ),
    ].join('\n'),
  );
}

/** Render the directory's `index.ts` barrel: default + named export + props type. */
export function renderIndex(context: CreationContext): string {
  const { name, pascalName } = context;
  return `import ${pascalName} from './${name}.svelte';

export default ${pascalName};
export type { ${pascalName}Props } from './${name}.types.ts';
export { ${pascalName} };
`;
}

/**
 * Render `README.md` with the three generated-region marker pairs the README
 * renderer rewrites in place (`props`, `variables`, `subcomponents`).
 */
export function renderReadme(context: CreationContext): string {
  const { pascalName, importPath } = context;
  // The checklist is core's README's, from `components/<family>/src/components/<name>/`.
  const authoringChecklistPath = '../../../../core/README.md#component-authoring-checklist';
  return `# ${pascalName}

<!-- generated:a11y-record:required -->

TODO: one-line purpose statement for ${pascalName}.

## Usage

\`\`\`svelte
<script lang="ts">
  import { ${pascalName} } from '${importPath}';
</script>

<${pascalName}>Content</${pascalName}>
\`\`\`

## Props

<!-- generated:props:start -->
<!-- generated:props:end -->

## Authoring checklist

<!-- generated:authoring:start -->
Before publishing this component, complete the live
[component authoring pre-flight](${authoringChecklistPath}).
<!-- generated:authoring:end -->

## CSS Variables

<!-- generated:variables:start -->
<!-- generated:variables:end -->

## Subcomponents

<!-- generated:subcomponents:start -->
None.
<!-- generated:subcomponents:end -->
`;
}

/**
 * Render the required human review record for a new component.
 *
 * Design review applies to every new component. The accessibility section is
 * required when the component introduces a novel interaction model; otherwise
 * the author records why it is not applicable. The record lives beside the
 * component so reviewers can verify the decision from the repository rather
 * than relying on pull-request conversation history.
 */
export function renderAccessibilityReview(context: CreationContext): string {
  const { pascalName } = context;
  return `# ${pascalName} design and accessibility review

Complete this record before merge. Automated checks can detect malformed APIs,
missing semantics, and structural regressions. They cannot decide that a
component is drab, bulbous, ugly, has a poor layout, or whether the interaction
model is wrong. Those judgments require human review.

## Design review (required)

- Reviewer: _Pending — name the reviewer before merge._
- Review outcome: _Pending — record approved or changes requested before merge._
- Nearest neighbours: _Pending — list the closest existing Cinder components._
- Why this component exists: _Pending — explain why composition or an existing neighbour is insufficient._
- Findings and resolutions: _Pending — record the decisions and changes made._

## Novel interaction accessibility review

A novel interaction model includes a new disclosure or keyboard pattern,
entering or leaving the top layer, or making previously static content
interactive.

- Applies: _Pending — record yes or no and explain the decision._
- Reviewer: _Pending when this review applies._
- Review outcome: _Pending when this review applies._

### Focus management

_Record initial focus, focus movement, dismissal, restoration, and behavior
when the trigger or focused target disappears._

### Keyboard matrix

| Key or gesture | Context | Expected behavior |
| -------------- | ------- | ----------------- |
| _Pending_      |         |                   |

### Assistive-technology announcements

_Record the accessible name, role, state, live-region announcements, and the
screen-reader/browser combinations reviewed._
`;
}

/**
 * Render `<name>.test.ts` — a substantive sibling test that mounts the component
 * and asserts it renders, with a second case covering the `class` passthrough.
 *
 * Convention check #9 (`src/convention.slow.test.ts`) requires every public component
 * to ship a `<name>.test.ts` with at least one active `test()`/`it()` call (the
 * `hasSubstantiveTest` predicate), so the generated skeleton MUST include real
 * tests — a `.skip`/`.todo` placeholder would fail the check the moment the
 * component is discovered. The mount setup mirrors the existing component tests
 * (e.g. `badge.test.ts`): `setupHappyDom()` runs first, then testing-library and
 * the component are dynamic-imported so Bun's svelte plugin resolves the client
 * build (a static `'svelte'` import would resolve to the server build and make
 * `mount()` throw "not available on the server").
 */
export function renderTest(context: CreationContext): string {
  const { name, pascalName } = context;
  return `/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any \`@testing-library/svelte\` import. testing-library
// reads \`globalThis.document\` / \`window\` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: ${pascalName} } = await import('./${name}.svelte');
// createRawSnippet must be imported dynamically so Bun's svelte plugin (which patches
// the svelte package to resolve to the client build) applies before this import resolves.
// A top-level static import of 'svelte' resolves to svelte/index-server.js in Bun's
// non-browser environment, making \`mount()\` throw "not available on the server".
const { createRawSnippet } = await import('svelte');

/** Creates a Svelte 5 Snippet that renders text content. */
function textSnippet(text: string) {
  return createRawSnippet(() => ({
    render: () => \`<span>\${text}</span>\`,
  }));
}

describe('${pascalName}', () => {
  test('renders the cinder-${name} wrapper with its children', () => {
    const { container } = render(${pascalName}, { children: textSnippet('content') });
    const element = container.querySelector('.cinder-${name}');
    expect(element).not.toBeNull();
    expect(element?.textContent).toContain('content');
  });

  test('merges a custom class alongside cinder-${name}', () => {
    const { container } = render(${pascalName}, {
      children: textSnippet('content'),
      class: 'my-custom-class',
    });
    const element = container.querySelector('.cinder-${name}');
    expect(element?.getAttribute('class')).toContain('cinder-${name}');
    expect(element?.getAttribute('class')).toContain('my-custom-class');
  });
});
`;
}

/** A single file to scaffold: its absolute destination path and rendered content. */
export interface PlannedFile {
  path: string;
  content: string;
}

/**
 * Resolve every file `createOne` will write so that all destinations can be
 * collision-checked up front, before anything touches the disk.
 */
export function planFiles(context: CreationContext): PlannedFile[] {
  const { name, directory } = context;
  assertScaffoldPropConventions(context);
  const componentFiles: PlannedFile[] = [
    { path: join(directory, `${name}.svelte`), content: renderSvelte(context) },
    { path: join(directory, `${name}.meta.json`), content: renderMeta(context) },
    { path: join(directory, `${name}.types.ts`), content: renderTypes(context) },
    { path: join(directory, 'index.ts'), content: renderIndex(context) },
    { path: join(directory, `${name}.test.ts`), content: renderTest(context) },
    {
      path: join(directory, `${name}.a11y.md`),
      content: renderAccessibilityReview(context),
    },
    { path: join(directory, 'README.md'), content: renderReadme(context) },
  ];
  // The new family's manifest declares what these files import, so it is read from them.
  const workspaceFiles = context.newFamily
    ? familyScaffoldFiles(
        context.family,
        [name],
        componentFiles.map(({ path, content }) => ({
          path: relative(context.familyRoot, path),
          content,
        })),
      ).map(({ path, content }) => ({
        path: join(context.familyRoot, path),
        content,
      }))
    : [];
  return [...workspaceFiles, ...componentFiles];
}

/**
 * Scaffold a single component's full skeleton atomically: every destination
 * is checked for an existing path BEFORE anything is written, so a collision
 * aborts cleanly with no half-created scaffold left on disk.
 */
export async function createOne(context: CreationContext): Promise<void> {
  const { directory } = context;

  if (existsSync(directory)) {
    throw new Error(`component directory already exists: ${directory}`);
  }

  const plannedFiles = planFiles(context);
  for (const { path } of plannedFiles) {
    if (existsSync(path)) {
      throw new Error(`refusing to overwrite existing file: ${path}`);
    }
  }

  await mkdir(directory, { recursive: true });
  for (const { path, content } of plannedFiles) {
    await Bun.write(path, content);
  }
}

/**
 * Makes the scaffolded component known to the workspace: core depends on a new family, an existing
 * family's barrel exports the component. `families.json` is derived afterwards (`main`), which is
 * where the generators read a family's components from.
 */
export function registerComponent(
  context: CreationContext,
  repositoryRoot: string = REPOSITORY_ROOT,
): void {
  if (context.newFamily) {
    const corePath = join(repositoryRoot, 'components', 'core', 'package.json');
    const manifest = JSON.parse(readFileSync(corePath, 'utf8')) as {
      dependencies: Record<string, string>;
    };
    manifest.dependencies[`@lostgradient/${context.family}`] = 'workspace:*';
    manifest.dependencies = Object.fromEntries(
      Object.entries(manifest.dependencies).toSorted(([left], [right]) =>
        left.localeCompare(right),
      ),
    );
    writeFileSync(corePath, `${JSON.stringify(manifest, null, 2)}\n`);
    return;
  }
  const barrel = join(context.familyRoot, 'src', 'index.ts');
  const line = `export { default as ${context.pascalName} } from './components/${context.name}/index.ts';\n`;
  const existing = existsSync(barrel) ? readFileSync(barrel, 'utf8') : '';
  writeFileSync(
    barrel,
    `${existing}${existing.endsWith('\n') || existing === '' ? '' : '\n'}${line}`,
  );
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: { family: { type: 'string' } },
  });
  if (positionals.length !== 1) {
    process.stderr.write('Usage: create-component.ts <name> [--family <existing-family>]\n');
    process.stderr.write('  e.g. bun scripts/create-component.ts my-widget\n');
    process.exit(1);
  }

  let context: CreationContext;
  try {
    context = buildContext(
      positionals[0]!,
      values.family === undefined ? {} : { family: values.family },
    );
  } catch (err) {
    process.stderr.write(`  ✗ ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
  process.stdout.write(`creating ${context.inputName}…\n`);
  try {
    await createOne(context);
    registerComponent(context);
  } catch (err) {
    process.stderr.write(
      `  ✗ ${context.inputName}: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  }
  const root = join(import.meta.dir, '../../..');
  // A new family joins the workspace graph, then the family map names its component.
  if (context.newFamily) Bun.spawnSync(['bun', 'install'], { cwd: root, stdout: 'inherit' });
  const derived = Bun.spawnSync(['bun', join(import.meta.dir, 'derive-families.ts')], {
    cwd: root,
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (derived.exitCode !== 0) {
    process.stderr.write('  ✗ derive-families.ts failed; run it again once the cause is fixed\n');
    process.exit(1);
  }

  process.stdout.write(
    `  ✓ scaffolded components/${context.family}/src/components/${context.relativeDirectory}/\n`,
  );
  process.stdout.write('\nNext steps:\n');
  process.stdout.write(
    `  1. Fill in the placeholders of ${context.name}.meta.json and the props stub.\n`,
  );
  process.stdout.write(
    `  2. Flesh out ${context.name}.test.ts with behavioral coverage (a passing stub ships already).\n`,
  );
  process.stdout.write(
    `  3. Complete ${context.name}.a11y.md with the required human review outcomes.\n`,
  );
  process.stdout.write(
    `  4. When it has a stylesheet, import ./${context.name}.css last in the script of ${context.name}.svelte, import ../components/${context.name}/${context.name}.css in components/${context.family}/src/styles/index.css and add it to components/core/src/styles/components-css-order.json where its rules belong in the cascade, then run, in components/core: bun ../../packages/component-tooling/scripts/generate-component-artifacts.ts --fix (it writes the README regions, the root barrel's exports and the src/styles/components.css import)\n`,
  );
  process.stdout.write(
    `  5. Verify: bunx turbo run lint --filter=@lostgradient/${context.family} --filter=@lostgradient/cinder\n`,
  );
}

if (import.meta.main) {
  await main();
}
