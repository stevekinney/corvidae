import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  analyzeAll,
  analyzeComponent,
  getProjectProgramFileNames,
  resetProject,
} from './analyze.ts';
import { CINDER_COMPONENT_SOURCE, EDITOR_COMPONENT_SOURCE } from './component-sources.ts';

/** Every Cinder component's manifest, from core's components root and each family workspace's. */
async function analyzeCinder() {
  const perRoot = await Promise.all(
    CINDER_COMPONENT_SOURCE.componentRoots().map((root) => analyzeAll(root)),
  );
  return perRoot.flat();
}

/** A component's Svelte source, in core or the family workspace that holds it. */
function componentPath(name: string): string {
  return join(CINDER_COMPONENT_SOURCE.componentDirectory(name), `${name}.svelte`);
}

// ---------------------------------------------------------------------------
// Button
// ---------------------------------------------------------------------------

describe('analyzeComponent — button.svelte', () => {
  let manifest: Awaited<ReturnType<typeof analyzeComponent>>;

  beforeAll(async () => {
    manifest = await analyzeComponent(componentPath('button'));
  });

  it('returns the correct name and kebabName', () => {
    expect(manifest.name).toBe('Button');
    expect(manifest.kebabName).toBe('button');
  });

  it('sets importPath correctly', () => {
    expect(manifest.importPath).toBe('@lostgradient/cinder');
  });

  it('accepts a package-specific public import path', async () => {
    const customManifest = await analyzeComponent(componentPath('button'), {
      importPath: '@example/components/button',
    });
    expect(customManifest.importPath).toBe('@example/components/button');
  });

  it('includes a variant prop as a select control', () => {
    const variant = manifest.props.find((p) => p.name === 'variant');
    expect(variant).toBeDefined();
    expect(variant?.control.kind).toBe('select');
    if (variant?.control.kind === 'select') {
      expect(variant.control.options).toContain('primary');
      expect(variant.control.options).toContain('secondary');
      expect(variant.control.options).toContain('danger');
      expect(variant.control.options).toContain('ghost');
    }
  });

  it('includes a size prop as a select control', () => {
    const size = manifest.props.find((p) => p.name === 'size');
    expect(size).toBeDefined();
    expect(size?.control.kind).toBe('select');
  });

  it('includes a loading prop as a boolean control', () => {
    const loading = manifest.props.find((p) => p.name === 'loading');
    expect(loading).toBeDefined();
    expect(loading?.control.kind).toBe('boolean');
  });

  it('includes a fullWidth prop as a boolean control', () => {
    const fullWidth = manifest.props.find((p) => p.name === 'fullWidth');
    expect(fullWidth).toBeDefined();
    expect(fullWidth?.control.kind).toBe('boolean');
  });

  it('does not include the class prop', () => {
    expect(manifest.props.find((p) => p.name === 'class')).toBeUndefined();
  });

  it('file is the repository-relative POSIX path, so the export never names the checkout', () => {
    // The manifest is published in `/api/manifest/<name>`, `/api/documentation/<name>`, and every
    // page's inline payload, so an absolute path would make the export depend on (and reveal)
    // the directory it was built in.
    expect(manifest.file).toBe('components/button/src/components/button/button.svelte');
  });
});

describe('analyzeComponent — paths in published types', () => {
  it('names a type from another module by its repository-relative path', async () => {
    // ts-morph prints a type it cannot name locally as `import("<absolute path>").Name`, and the
    // manifest is published, so an absolute path would make the export depend on the checkout.
    const repositoryRoot = join(import.meta.dirname, '..', '..', '..');
    const manifest = await analyzeComponent(
      join(
        repositoryRoot,
        'components/editor/src/lib/components/markdown-editor/markdown-editor.svelte',
      ),
      { importPath: '@lostgradient/editor' },
    );
    const published = JSON.stringify(manifest);

    expect(published).not.toContain(repositoryRoot);
    expect(published).toContain('import(\\"node_modules/.bun/@milkdown+ctx@');
    // Resolving a plugin's public type should not pull the editor commands or the Markdown
    // renderer into the compiler. Both are implementation dependencies of the rich editor.
    const files = getProjectProgramFileNames(EDITOR_COMPONENT_SOURCE.packageRoot);
    expect(files.some((file) => file.endsWith('/templates/types.ts'))).toBe(true);
    expect(
      files.filter(
        (file) =>
          file.endsWith('/editor/commands.ts') ||
          file.includes('/packages/markdown/src/rendering/'),
      ),
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Spinner
// ---------------------------------------------------------------------------

describe('analyzeComponent — spinner.svelte', () => {
  it('returns the correct name', async () => {
    const manifest = await analyzeComponent(componentPath('spinner'));
    expect(manifest.name).toBe('Spinner');
    expect(manifest.kebabName).toBe('spinner');
  });

  it('has a size prop as select with options sm, md, lg', async () => {
    const manifest = await analyzeComponent(componentPath('spinner'));
    const size = manifest.props.find((p) => p.name === 'size');
    expect(size).toBeDefined();
    expect(size?.control.kind).toBe('select');
    if (size?.control.kind === 'select') {
      expect(size.control.options).toEqual(['sm', 'md', 'lg']);
    }
  });

  it('has a label prop as text', async () => {
    const manifest = await analyzeComponent(componentPath('spinner'));
    const label = manifest.props.find((p) => p.name === 'label');
    expect(label).toBeDefined();
    expect(label?.control.kind).toBe('text');
  });

  it('has default value for size', async () => {
    const manifest = await analyzeComponent(componentPath('spinner'));
    const size = manifest.props.find((p) => p.name === 'size');
    expect(size?.defaultValue).toBe('md');
  });
});

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

describe('analyzeComponent — input.svelte', () => {
  it('has an id prop as text', async () => {
    const manifest = await analyzeComponent(componentPath('input'));
    const id = manifest.props.find((p) => p.name === 'id');
    expect(id).toBeDefined();
    expect(id?.control.kind).toBe('text');
  });

  it('has a value prop as text and bindable', async () => {
    const manifest = await analyzeComponent(componentPath('input'));
    const value = manifest.props.find((p) => p.name === 'value');
    expect(value).toBeDefined();
    expect(value?.control.kind).toBe('text');
    expect(value?.bindable).toBe(true);
  });

  it('has a disabled prop as boolean', async () => {
    const manifest = await analyzeComponent(componentPath('input'));
    const disabled = manifest.props.find((p) => p.name === 'disabled');
    expect(disabled).toBeDefined();
    expect(disabled?.control.kind).toBe('boolean');
  });

  it('includes date in the type prop options', async () => {
    const manifest = await analyzeComponent(componentPath('input'));
    const type = manifest.props.find((p) => p.name === 'type');
    expect(type?.control.kind).toBe('select');
    if (type?.control.kind === 'select') {
      expect(type.control.options).toContain('date');
    }
  });

  it('does not include class prop', async () => {
    const manifest = await analyzeComponent(componentPath('input'));
    expect(manifest.props.find((p) => p.name === 'class')).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Surface — imported literal-union prop type
// ---------------------------------------------------------------------------

describe('analyzeComponent — surface.svelte', () => {
  it('resolves imported literal-union aliases as select controls', async () => {
    const manifest = await analyzeComponent(componentPath('surface'));
    const tone = manifest.props.find((p) => p.name === 'tone');

    expect(tone?.control).toEqual({
      kind: 'select',
      options: ['default', 'raised', 'inset', 'transparent'],
    });
    expect(tone?.defaultValue).toBe('default');
  });
});

// ---------------------------------------------------------------------------
// Imported prop type aliases
// ---------------------------------------------------------------------------

describe('analyzeComponent — imported prop type aliases', () => {
  it('resolves imported multiline literal unions that start with a pipe', async () => {
    const manifest = await analyzeComponent(componentPath('command-menu'));
    const placement = manifest.props.find((p) => p.name === 'placement');

    expect(placement?.control).toEqual({
      kind: 'select',
      options: [
        'top',
        'bottom',
        'left',
        'right',
        'top-start',
        'top-end',
        'bottom-start',
        'bottom-end',
        'right-start',
        'right-end',
        'left-start',
        'left-end',
      ],
    });
  });

  it('reads an alias from the foundation workspace as source, as it did when it was a sibling', async () => {
    const manifest = await analyzeComponent(componentPath('stack'));
    const element = manifest.props.find((p) => p.name === 'as');

    expect(element?.control).toEqual({ kind: 'unknown', rawType: 'NonVoidHTMLElementTagName' });
  });

  it('documents a foundation module by the package specifier the component source names', async () => {
    const sortableManifest = await analyzeComponent(componentPath('sortable-list'));
    const sortable = JSON.stringify(sortableManifest.props);
    expect(sortable).toContain(
      "import('@lostgradient/foundation/utilities/sortable-controller.types.ts').SortableReorderChange",
    );
    const guidanceManifest = await analyzeComponent(componentPath('guidance-region'));
    const guidance = JSON.stringify(guidanceManifest.props);
    expect(guidance).toContain(
      'import(\\"components/foundation/src/_internal/guidance-context\\").GuidanceClaim',
    );
  });

  it('keeps source metadata identical when a workspace emits declarations', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'cinder-analyze-declarations-'));
    const packageDirectory = join(directory, 'node_modules', '@lostgradient', 'foundation');
    const source = `export type FixtureClaim = { id: string } &
  ({ kind: 'anchored'; anchor: string } | { kind: 'modal'; anchor?: never });
`;
    try {
      await Bun.write(
        join(packageDirectory, 'package.json'),
        JSON.stringify({
          name: '@lostgradient/foundation',
          type: 'module',
          exports: {
            './_internal/claims.ts': {
              types: './.types/src/claims.d.ts',
              svelte: './src/claims.ts',
              default: './src/claims.ts',
            },
          },
        }),
      );
      await Bun.write(join(packageDirectory, 'src/claims.ts'), source);
      const component = join(directory, 'claim-list.svelte');
      await Bun.write(
        component,
        `<script lang="ts" module>
  import type { FixtureClaim } from '@lostgradient/foundation/_internal/claims.ts';
  export type ClaimListProps = { claims?: FixtureClaim[] };
</script>
<script lang="ts">
  let { claims = [] }: ClaimListProps = $props();
</script>
<p>{claims.length}</p>`,
      );
      resetProject();
      const withoutDeclarations = await analyzeComponent(component);
      expect(JSON.stringify(withoutDeclarations.props)).toContain('/src/claims');
      await Bun.write(join(packageDirectory, '.types/src/claims.d.ts'), source);
      resetProject();
      const withDeclarations = await analyzeComponent(component);
      expect(withDeclarations).toEqual(withoutDeclarations);
    } finally {
      resetProject();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('falls back to resolved type information for package-imported literal unions', async () => {
    const manifest = await analyzeComponent(componentPath('phone-input'));
    const country = manifest.props.find((p) => p.name === 'country');

    expect(country?.control.kind).toBe('select');
    if (country?.control.kind === 'select') {
      expect(country.control.options).toContain('US');
      expect(country.control.options).toContain('CA');
      expect(country.control.options).toContain('GB');
    }
  });
});

describe('analyzeComponent — chart structural seeds', () => {
  it('uses a primitive arm for mixed primitive and object unions', async () => {
    const manifest = await analyzeComponent(componentPath('line-chart'));
    const series = manifest.props.find((prop) => prop.name === 'series');

    expect(series?.control).toMatchObject({
      kind: 'array',
      element: {
        fields: [
          { name: 'id', shape: { kind: 'string' } },
          { name: 'label', shape: { kind: 'string' } },
          {
            name: 'data',
            shape: {
              kind: 'array',
              element: {
                fields: [
                  { name: 'x', shape: { kind: 'string' } },
                  { name: 'y', shape: { kind: 'number' } },
                ],
              },
            },
          },
        ],
      },
    });
  });

  it('keeps mapped Record chart data synthesizable', async () => {
    for (const componentName of ['bar-chart', 'matrix-chart']) {
      const manifest = await analyzeComponent(componentPath(componentName));
      const data = manifest.props.find((prop) => prop.name === 'data');

      expect(data?.control).toMatchObject({
        kind: 'array',
        element: { fields: [], degenerate: true },
      });
    }
  });
});

// ---------------------------------------------------------------------------
// Accordion — bindable expandedIds
// ---------------------------------------------------------------------------

describe('analyzeComponent — accordion.svelte', () => {
  it('has expandedIds as bindable', async () => {
    const manifest = await analyzeComponent(componentPath('accordion'));
    const expandedIds = manifest.props.find((p) => p.name === 'expandedIds');
    expect(expandedIds).toBeDefined();
    expect(expandedIds?.bindable).toBe(true);
  });

  it('has multiple as boolean with default false', async () => {
    const manifest = await analyzeComponent(componentPath('accordion'));
    const multiple = manifest.props.find((p) => p.name === 'multiple');
    expect(multiple).toBeDefined();
    expect(multiple?.control.kind).toBe('boolean');
    expect(multiple?.defaultValue).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// analyzeAll
// ---------------------------------------------------------------------------

describe('analyzeAll', () => {
  it('returns at least 21 entries', async () => {
    const manifests = await analyzeCinder();
    expect(manifests.length).toBeGreaterThanOrEqual(21);
  });

  it('all entries have a non-empty file path', async () => {
    const manifests = await analyzeCinder();
    for (const manifest of manifests) {
      expect(typeof manifest.file).toBe('string');
      expect(manifest.file.length).toBeGreaterThan(0);
    }
  });

  it('all entries have a props array', async () => {
    const manifests = await analyzeCinder();
    for (const manifest of manifests) {
      expect(Array.isArray(manifest.props)).toBe(true);
    }
  });

  it('results are sorted by kebabName', async () => {
    for (const root of CINDER_COMPONENT_SOURCE.componentRoots()) {
      const manifests = await analyzeAll(root);
      const names = manifests.map((m) => m.kebabName);
      const sorted = [...names].toSorted((a, b) => a.localeCompare(b));
      expect(names).toEqual(sorted);
    }
  });

  it('button appears in the results', async () => {
    const manifests = await analyzeCinder();
    const button = manifests.find((m) => m.kebabName === 'button');
    expect(button).toBeDefined();
    expect(button?.name).toBe('Button');
  });

  it('date-picker appears in the results', async () => {
    const manifests = await analyzeCinder();
    expect(manifests.map((manifest) => manifest.kebabName)).toContain('date-picker');
  });

  it('excludes files from _internal/', async () => {
    const manifests = await analyzeCinder();
    for (const manifest of manifests) {
      expect(manifest.file).not.toContain('_internal');
    }
  });
});

// ---------------------------------------------------------------------------
// Shared ts-morph Project — project sharing + resetProject()
// ---------------------------------------------------------------------------

describe('shared ts-morph project', () => {
  let lightweightComponentsDir: string;

  beforeAll(async () => {
    lightweightComponentsDir = mkdtempSync(join(tmpdir(), 'cinder-analyze-all-'));
    await Bun.write(
      join(lightweightComponentsDir, 'alpha', 'alpha.svelte'),
      `<script lang="ts" module>
  export type AlphaProps = {
    tone?: 'neutral' | 'accent';
  };
</script>

<script lang="ts">
  let { tone = 'neutral' }: AlphaProps = $props();
</script>

<p>{tone}</p>`,
    );
    await Bun.write(
      join(lightweightComponentsDir, 'beta', 'beta.svelte'),
      `<script lang="ts" module>
  export type BetaProps = {
    disabled?: boolean;
  };
</script>

<script lang="ts">
  let { disabled = false }: BetaProps = $props();
</script>

<p>{disabled}</p>`,
    );
  });

  afterAll(() => {
    rmSync(lightweightComponentsDir, { recursive: true, force: true });
  });

  it('exposes a callable resetProject()', () => {
    expect(() => resetProject()).not.toThrow();
  });

  it('produces identical manifests across two runs with a reset between them', async () => {
    const first = await analyzeAll(lightweightComponentsDir);
    expect(first.map((manifest) => manifest.kebabName)).toEqual(['alpha', 'beta']);
    resetProject();
    const second = await analyzeAll(lightweightComponentsDir);
    // A reset between runs must not change the output: no stale source files
    // accumulate on the shared project, so the second run reproduces the first.
    expect(second).toEqual(first);
  });

  it('resolves a changed type import after the project resets', async () => {
    const component = join(lightweightComponentsDir, 'alpha', 'alpha.svelte');
    const source = await Bun.file(component).text();
    const types = join(lightweightComponentsDir, 'alpha', 'tone.ts');
    try {
      await Bun.write(
        component,
        source
          .replace(
            'export type AlphaProps',
            "import type { Tone } from './tone.ts';\n  export type AlphaProps",
          )
          .replace("'neutral' | 'accent'", 'Tone'),
      );
      await Bun.write(types, "export type Tone = 'neutral' | 'accent';");
      resetProject();
      const original = await analyzeComponent(component);
      expect(original.props[0]?.control).toMatchObject({
        kind: 'select',
        options: ['neutral', 'accent'],
      });
      await Bun.write(types, "export type Tone = 'neutral' | 'danger';");
      resetProject();
      const changed = await analyzeComponent(component);
      expect(changed.props[0]?.control).toMatchObject({
        kind: 'select',
        options: ['neutral', 'danger'],
      });
    } finally {
      await Bun.write(component, source);
      rmSync(types, { force: true });
      resetProject();
    }
  });

  it('returns identical cached manifests across two runs without a reset', async () => {
    const first = await analyzeAll(lightweightComponentsDir);
    const second = await analyzeAll(lightweightComponentsDir);
    // Repeated reads without invalidation use the completed generation cache.
    // The full-inventory project-sharing path is covered above; keeping this
    // cache assertion on the lightweight fixture avoids repeating that costly
    // analysis under Bun's default per-test deadline.
    expect(second).toEqual(first);
  });
});

// ---------------------------------------------------------------------------
// SideNavigationItem — non-destructuring $props() returns empty props array
// ---------------------------------------------------------------------------

describe('analyzeComponent — side-navigation-item.svelte (non-destructuring $props)', () => {
  it('returns an empty props array when $props() is not destructured', async () => {
    const manifest = await analyzeComponent(componentPath('side-navigation-item'));
    // SideNavigationItem uses `const props: SideNavigationItemProps = $props()` (no
    // destructuring), so extractPropsFromSvelteAst returns [] and the manifest has no props.
    // (NavigationItem previously covered this path but now destructures $props() to forward
    // native attributes via `...rest`, so the non-destructure case moved to this component.)
    expect(manifest.props).toEqual([]);
  });

  it('still returns the correct name and kebabName', async () => {
    const manifest = await analyzeComponent(componentPath('side-navigation-item'));
    expect(manifest.name).toBe('SideNavigationItem');
    expect(manifest.kebabName).toBe('side-navigation-item');
  });
});

// ---------------------------------------------------------------------------
// Card — discriminated union Props (CardPlain | CardWithHeader | CardWithTitle)
// ---------------------------------------------------------------------------

describe('analyzeComponent — card.svelte (discriminated union Props)', () => {
  it('returns a manifest without throwing', async () => {
    expect(await analyzeComponent(componentPath('card'))).toBeDefined();
  });

  it('includes the children prop present in both arms', async () => {
    const manifest = await analyzeComponent(componentPath('card'));
    const children = manifest.props.find((p) => p.name === 'children');
    expect(children).toBeDefined();
    expect(children?.control.kind).toBe('snippet');
  });

  it('marks arm-only props as optional (header is only in CardWithHeader)', async () => {
    const manifest = await analyzeComponent(componentPath('card'));
    const header = manifest.props.find((p) => p.name === 'header');
    // header appears in CardWithHeader but not CardWithTitle → optional across arms
    if (header !== undefined) {
      expect(header.optional).toBe(true);
    }
  });

  it('marks arm-only props as optional (title is only in CardWithTitle)', async () => {
    const manifest = await analyzeComponent(componentPath('card'));
    const title = manifest.props.find((p) => p.name === 'title');
    if (title !== undefined) {
      expect(title.optional).toBe(true);
    }
  });

  it('exposes layout controls for variant, tones, and mobile edge-to-edge mode', async () => {
    const manifest = await analyzeComponent(componentPath('card'));
    const variant = manifest.props.find((p) => p.name === 'variant');
    const bodyTone = manifest.props.find((p) => p.name === 'bodyTone');
    const footerTone = manifest.props.find((p) => p.name === 'footerTone');
    const edgeToEdgeOnMobile = manifest.props.find((p) => p.name === 'edgeToEdgeOnMobile');

    expect(variant?.control).toEqual({ kind: 'select', options: ['card', 'well', 'plain'] });
    expect(variant?.defaultValue).toBe('card');
    expect(bodyTone?.control).toEqual({ kind: 'select', options: ['default', 'muted'] });
    expect(footerTone?.control).toEqual({ kind: 'select', options: ['default', 'muted'] });
    expect(edgeToEdgeOnMobile?.control.kind).toBe('boolean');
    expect(edgeToEdgeOnMobile?.defaultValue).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Bare `<script module>` regression
//
// The module-script extractor's opening-tag pattern previously required at
// least one attribute before `module` (`[^>]+`), so a bare `<script module>`
// — valid Svelte 5 — silently failed to match. Type info was then lost and
// every prop collapsed to `{ kind: 'unknown' }`. These fixtures exercise the
// bare form via a real temp file so the extractor runs end to end.
// ---------------------------------------------------------------------------

describe('analyzeComponent — bare <script module> block', () => {
  let fixtureDir: string;

  beforeAll(() => {
    fixtureDir = mkdtempSync(join(tmpdir(), 'cinder-analyze-'));
  });

  afterAll(() => {
    rmSync(fixtureDir, { recursive: true, force: true });
  });

  /** Writes a `.svelte` fixture to the temp dir and returns its absolute path. */
  async function writeFixture(kebabName: string, source: string): Promise<string> {
    const filePath = join(fixtureDir, `${kebabName}.svelte`);
    await Bun.write(filePath, source);
    return filePath;
  }

  it('keeps a shared Snippet control through an imported padded union', async () => {
    await Bun.write(
      join(fixtureDir, 'padded-card-types.ts'),
      `type Snippet = () => unknown;
type AllKeys<U> = U extends unknown ? keyof U : never;
type PadUnion<U, All extends PropertyKey = AllKeys<U>> = U extends unknown
  ? U & { [K in Exclude<All, keyof U>]?: never }
  : never;
export type FixtureCardProps = PadUnion<
  (
    | { children: Snippet; mode: 'plain'; title?: never }
    | { children: Snippet; mode: 'heading'; title: string }
  ) & (
    | { href?: never; onclick?: never }
    | { href: string; onclick?: never }
    | { href?: never; onclick: () => void }
  )
> & { class?: string };
`,
    );
    const filePath = await writeFixture(
      'padded-card',
      `<script lang="ts" module>
  import type { FixtureCardProps } from './padded-card-types.ts';
  export type PaddedCardProps = FixtureCardProps;
</script>
<script lang="ts">
  let { children, mode }: PaddedCardProps = $props();
</script>
<div data-mode={mode}>{@render children()}</div>`,
    );

    const manifest = await analyzeComponent(filePath);
    expect(manifest.props.find((prop) => prop.name === 'children')?.control.kind).toBe('snippet');
  });

  it('reads the Props type from a bare <script module> (no leading attribute)', async () => {
    const source = `<script module>
  export type WidgetProps = {
    /** The visual variant. */
    variant?: 'primary' | 'secondary';
    disabled?: boolean;
    count?: number;
    label?: string;
  };
</script>

<script lang="ts">
  let {
    variant = 'primary',
    disabled = false,
    count = 0,
    label = 'Widget',
  }: WidgetProps = $props();
</script>

<div>{label}</div>`;

    const manifest = await analyzeComponent(await writeFixture('widget', source));

    const variant = manifest.props.find((p) => p.name === 'variant');
    const disabled = manifest.props.find((p) => p.name === 'disabled');
    const count = manifest.props.find((p) => p.name === 'count');
    const label = manifest.props.find((p) => p.name === 'label');

    // The control kinds prove the module script was found: without the fix
    // every control here would be `{ kind: 'unknown' }`.
    expect(variant?.control).toEqual({ kind: 'select', options: ['primary', 'secondary'] });
    expect(disabled?.control.kind).toBe('boolean');
    expect(count?.control.kind).toBe('number');
    expect(label?.control.kind).toBe('text');

    // Defaults still come from the instance-script destructuring.
    expect(variant?.defaultValue).toBe('primary');
    expect(disabled?.defaultValue).toBe(false);
    expect(count?.defaultValue).toBe(0);

    // JSDoc descriptions still flow through.
    expect(variant?.description).toBe('The visual variant.');
  });

  it('still reads the Props type when an attribute precedes module', async () => {
    const source = `<script lang="ts" module>
  export type GadgetProps = {
    tone?: 'info' | 'danger';
  };
</script>

<script lang="ts">
  let { tone = 'info' }: GadgetProps = $props();
</script>

<span>{tone}</span>`;

    const manifest = await analyzeComponent(await writeFixture('gadget', source));
    const tone = manifest.props.find((p) => p.name === 'tone');
    expect(tone?.control).toEqual({ kind: 'select', options: ['info', 'danger'] });
  });

  // Regression: `AST.Root.instance` is typed `Script | null`, but at runtime
  // `parse(..., { modern: true })` returns `undefined` when a component has no
  // instance `<script>` block. A strict `=== null` check missed that case and
  // threw `TypeError: undefined is not an object` on `instanceScript.content`.
  // A markup-only component is the simplest reproduction.
  it('returns an empty manifest for a markup-only component (no instance script)', async () => {
    const source = `<div class="notice">Static markup with no script block.</div>`;

    const filePath = await writeFixture('notice', source);
    const manifest = await analyzeComponent(filePath);

    expect(manifest.props).toEqual([]);
  });

  // A component with only a `<script module>` block (no instance script) also
  // leaves `ast.instance` undefined, exercising the same nullish path.
  it('returns an empty manifest for a module-only component (no instance script)', async () => {
    const source = `<script lang="ts" module>
  export type PanelProps = {
    heading?: string;
  };
</script>

<section>Module-only component, no destructured props.</section>`;

    const filePath = await writeFixture('panel', source);
    const manifest = await analyzeComponent(filePath);

    expect(manifest.props).toEqual([]);
  });

  it('treats a fixture with no sibling index.ts as non-compound', async () => {
    // A fixture written to the temp dir has no index.ts beside it, so compound
    // detection returns false without throwing.
    const filePath = await writeFixture(
      'loose',
      `<script lang="ts">
  let { label }: { label?: string } = $props();
</script>

<span>{label}</span>`,
    );
    const manifest = await analyzeComponent(filePath);
    expect(manifest.isCompound).toBeUndefined();
  });

  it('clears imported type-alias cache when the shared project is reset', async () => {
    const typeFilePath = join(fixtureDir, 'fixture-types.ts');
    const componentFilePath = await writeFixture(
      'cached-widget',
      `<script lang="ts" module>
  import type { FixtureTone } from './fixture-types.ts';

  export type CachedWidgetProps = {
    tone?: FixtureTone;
  };
</script>

<script lang="ts">
  let { tone = 'alpha' }: CachedWidgetProps = $props();
</script>

<div>{tone}</div>`,
    );

    await Bun.write(typeFilePath, `export type FixtureTone = 'alpha' | 'beta';\n`);
    const first = await analyzeComponent(componentFilePath);
    expect(first.props.find((p) => p.name === 'tone')?.control).toEqual({
      kind: 'select',
      options: ['alpha', 'beta'],
    });

    await Bun.write(typeFilePath, `export type FixtureTone = 'gamma' | 'delta';\n`);
    resetProject();

    const second = await analyzeComponent(componentFilePath);
    expect(second.props.find((p) => p.name === 'tone')?.control).toEqual({
      kind: 'select',
      options: ['gamma', 'delta'],
    });
  });

  it('resolves primitive aliases imported from a package', async () => {
    const packageDirectory = join(fixtureDir, 'node_modules', 'primitive-alias-package');
    mkdirSync(packageDirectory, { recursive: true });
    await Bun.write(join(packageDirectory, 'package.json'), `{"types":"index.d.ts"}\n`);
    await Bun.write(
      join(packageDirectory, 'index.d.ts'),
      [
        'export type ExternalFlag = boolean;',
        'export type ExternalCount = number;',
        'export type ExternalLabel = string;',
        '',
      ].join('\n'),
    );

    const componentFilePath = await writeFixture(
      'primitive-widget',
      `<script lang="ts" module>
  import type {
    ExternalCount,
    ExternalFlag,
    ExternalLabel,
  } from 'primitive-alias-package';

  export type PrimitiveWidgetProps = {
    flag?: ExternalFlag;
    count?: ExternalCount;
    label?: ExternalLabel;
  };
</script>

<script lang="ts">
  let { flag = false, count = 0, label = '' }: PrimitiveWidgetProps = $props();
</script>

<div>{label}</div>`,
    );

    const manifest = await analyzeComponent(componentFilePath);
    expect(manifest.props.find((p) => p.name === 'flag')?.control.kind).toBe('boolean');
    expect(manifest.props.find((p) => p.name === 'count')?.control.kind).toBe('number');
    expect(manifest.props.find((p) => p.name === 'label')?.control.kind).toBe('text');
  });

  it('prefers object seeds in mixed model unions while treating Date as opaque', async () => {
    const typeFilePath = join(fixtureDir, 'model-fixture-types.ts');
    await Bun.write(
      typeFilePath,
      [
        'export interface JsonSchemaObject { [key: string]: unknown }',
        'export type JsonSchemaValue = boolean | JsonSchemaObject;',
        'export type FixtureModel = {',
        '  schema: JsonSchemaValue | string;',
        '  x: string | number | Date;',
        '};',
        '',
      ].join('\n'),
    );
    const componentFilePath = await writeFixture(
      'model-widget',
      `<script lang="ts" module>
  import type { FixtureModel } from './model-fixture-types.ts';

  export type ModelWidgetProps = { models: FixtureModel[] };
</script>

<script lang="ts">
  let { models }: ModelWidgetProps = $props();
</script>

<div>{models.length}</div>`,
    );

    const manifest = await analyzeComponent(componentFilePath);
    const models = manifest.props.find((prop) => prop.name === 'models');

    expect(models?.control).toMatchObject({
      kind: 'array',
      element: {
        fields: [
          { name: 'schema', shape: { fields: [], degenerate: true } },
          { name: 'x', shape: { kind: 'string' } },
        ],
      },
    });
  });
});

// ---------------------------------------------------------------------------
// parseDefaultExpression — UnaryExpression / TemplateLiteral / ObjectExpression
// branches (03-defaults-pipeline, part A)
// ---------------------------------------------------------------------------

describe('analyzeComponent — parseDefaultExpression additional branches', () => {
  let fixtureDir: string;

  beforeAll(() => {
    fixtureDir = mkdtempSync(join(tmpdir(), 'cinder-analyze-defaults-'));
  });

  afterAll(() => {
    rmSync(fixtureDir, { recursive: true, force: true });
  });

  /** Writes a `.svelte` fixture to the temp dir and returns its absolute path. */
  async function writeFixture(kebabName: string, source: string): Promise<string> {
    const filePath = join(fixtureDir, `${kebabName}.svelte`);
    await Bun.write(filePath, source);
    return filePath;
  }

  it('resolves a negative-number default (UnaryExpression)', async () => {
    const source = `<script lang="ts">
  export type CounterProps = {
    count?: number;
  };

  let { count = -1 }: CounterProps = $props();
</script>

<span>{count}</span>`;

    const manifest = await analyzeComponent(await writeFixture('counter', source));
    expect(manifest.props.find((p) => p.name === 'count')?.defaultValue).toBe(-1);
  });

  it('resolves a zero-expression template literal default', async () => {
    const source = `<script lang="ts">
  export type PanelProps = {
    label?: string;
  };

  let { label = \`Untitled\` }: PanelProps = $props();
</script>

<span>{label}</span>`;

    const manifest = await analyzeComponent(await writeFixture('panel', source));
    expect(manifest.props.find((p) => p.name === 'label')?.defaultValue).toBe('Untitled');
  });

  it('resolves an all-literal object default to a plain object', async () => {
    const source = `<script lang="ts">
  export type BoxProps = {
    size?: { mode: string; scale: number };
  };

  let { size = { mode: 'auto', scale: 1 } }: BoxProps = $props();
</script>

<span>{size.mode}</span>`;

    const manifest = await analyzeComponent(await writeFixture('box', source));
    expect(manifest.props.find((p) => p.name === 'size')?.defaultValue).toEqual({
      mode: 'auto',
      scale: 1,
    });
  });

  it('falls back to source text for an object default with a non-literal property', async () => {
    const source = `<script lang="ts">
  const DEFAULT_SIZE = 4;

  export type BoxProps = {
    size?: { mode: string; scale: number };
  };

  let { size = { mode: 'auto', size: DEFAULT_SIZE } }: BoxProps = $props();
</script>

<span>{size.mode}</span>`;

    const manifest = await analyzeComponent(await writeFixture('crate', source));
    expect(manifest.props.find((p) => p.name === 'size')?.defaultValue).toBe(
      "{ mode: 'auto', size: DEFAULT_SIZE }",
    );
  });

  it('still resolves undefined for a bare identifier-reference default', async () => {
    const source = `<script lang="ts">
  const DEFAULT_SIZE = 4;

  export type GaugeProps = {
    size?: number;
  };

  let { size = DEFAULT_SIZE }: GaugeProps = $props();
</script>

<span>{size}</span>`;

    const manifest = await analyzeComponent(await writeFixture('gauge', source));
    expect(manifest.props.find((p) => p.name === 'size')?.defaultValue).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Compound detection (isCompound)
// ---------------------------------------------------------------------------

describe('analyzeComponent — isCompound', () => {
  // Each index.ts-shape case gets its OWN temp directory: a sibling `index.ts`
  // written next to one fixture must not leak into another fixture's detection.
  let compoundDir: string;

  beforeAll(() => {
    compoundDir = mkdtempSync(join(tmpdir(), 'cinder-compound-'));
  });

  afterAll(() => {
    rmSync(compoundDir, { recursive: true, force: true });
  });

  /** Write a `.svelte` + sibling `index.ts` into an isolated subdir; return the .svelte path. */
  async function writeComponentWithIndex(subdir: string, indexSource: string): Promise<string> {
    const dir = join(compoundDir, subdir);
    const sveltePath = join(dir, `${subdir}.svelte`);
    await Bun.write(
      sveltePath,
      `<script lang="ts">
  let { children }: { children?: unknown } = $props();
</script>`,
    );
    await Bun.write(join(dir, 'index.ts'), indexSource);
    return sveltePath;
  }

  it('flags a real compound component (Accordion) whose index.ts uses Object.assign', async () => {
    // Accordion assembles `Accordion.Item` onto the root via Object.assign.
    const manifest = await analyzeComponent(componentPath('accordion'));
    expect(manifest.isCompound).toBe(true);
  });

  it('leaves a real non-compound component (Badge) unflagged', async () => {
    // Badge renders plain-text children and has no sub-component namespace.
    const manifest = await analyzeComponent(componentPath('badge'));
    expect(manifest.isCompound).toBeUndefined();
  });

  it('flags a namespace assembled via Object.assign(Root, { … })', async () => {
    const sveltePath = await writeComponentWithIndex(
      'widget',
      `import WidgetRoot from './widget.svelte';
const Widget = Object.assign(WidgetRoot, { Item: {} });
export default Widget;`,
    );
    const manifest = await analyzeComponent(sveltePath);
    expect(manifest.isCompound).toBe(true);
  });

  it('does NOT flag a config-merge Object.assign({}, …)', async () => {
    // An object-literal first argument is a config merge, not namespace assembly —
    // the leading-identifier requirement excludes it.
    const sveltePath = await writeComponentWithIndex(
      'merger',
      `import MergerRoot from './merger.svelte';
export const defaults = Object.assign({}, { size: 'md' });
export default MergerRoot;`,
    );
    const manifest = await analyzeComponent(sveltePath);
    expect(manifest.isCompound).toBeUndefined();
  });

  it('does NOT flag an Object.assign that appears only in a comment', async () => {
    const sveltePath = await writeComponentWithIndex(
      'commented',
      `import CommentedRoot from './commented.svelte';
// historically used Object.assign(CommentedRoot, { Item }) — no longer.
export default CommentedRoot;`,
    );
    const manifest = await analyzeComponent(sveltePath);
    expect(manifest.isCompound).toBeUndefined();
  });
});
