/**
 * Tests for the greenfield component scaffolding generator.
 *
 * These exercise the pure render functions used by the component scaffold:
 *
 *   - The rendered `<name>.meta.json` must pass `parseComponentMeta` (the
 *     metadata reader) with all required fields present.
 *   - The rendered `<Pascal>Props` stub must be the type name the schema
 *     generator resolves.
 */

import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'bun:test';

import { throwingRejectionOf } from '@lostgradient/testing';
import { renderComponentAuthoringChecklist } from './component-conventions-props.ts';
import { hasSubstantiveTest } from './component-conventions-tests.ts';
import {
  assertScaffoldPropConventions,
  buildContext,
  createOne,
  planFiles,
  registerComponent,
  renderAccessibilityReview,
  renderIndex,
  renderMeta,
  renderReadme,
  renderSvelte,
  renderTest,
  renderTypes,
  type CreationContext,
} from './create-component.ts';
import { parseComponentMeta } from './lib/component-meta.ts';

describe('buildContext', () => {
  it('derives the pascal name and stable import path from a kebab id', () => {
    const context = buildContext('my-widget');
    expect(context.name).toBe('my-widget');
    expect(context.pascalName).toBe('MyWidget');
    expect(context.importPath).toBe('@lostgradient/cinder');
    // The printed scaffold location and root-barrel path use relativeDirectory;
    // for a stable component it is just the bare name.
    expect(context.relativeDirectory).toBe('my-widget');
  });

  it('puts a component with no family in a new workspace named after it', () => {
    const context = buildContext('my-widget');
    expect(context.newFamily).toBe(true);
    expect(context.family).toBe('my-widget');
    expect(context.familyRoot).toBe(resolve(import.meta.dir, '../../../components/my-widget'));
    expect(context.directory).toBe(join(context.familyRoot, 'src', 'components', 'my-widget'));
  });

  it('puts a component in the existing family workspace the option names', () => {
    const context = buildContext('my-widget', { family: 'button' });
    expect(context.newFamily).toBe(false);
    expect(context.directory).toBe(
      resolve(import.meta.dir, '../../../components/button/src/components/my-widget'),
    );
  });

  it('refuses a family that is not a workspace, and a new family that already is one', () => {
    expect(() => buildContext('my-widget', { family: 'no-such-family' })).toThrow(
      /is not a workspace/,
    );
    expect(() => buildContext('button')).toThrow(/already exists; pass --family button/);
  });

  it('never writes below core, which holds no component', () => {
    const { directory } = buildContext('my-widget', { family: 'button' });
    expect(directory).not.toContain(join('components', 'core'));
  });

  it('rejects a nested path', () => {
    expect(() => buildContext('nested/json-viewer')).toThrow(/kebab-case/);
  });

  it('rejects names that are not kebab-case', () => {
    expect(() => buildContext('MyWidget')).toThrow(/kebab-case/);
    expect(() => buildContext('my_widget')).toThrow(/kebab-case/);
    expect(() => buildContext('my widget')).toThrow(/kebab-case/);
    expect(() => buildContext('-leading')).toThrow(/kebab-case/);
  });
});

describe('renderMeta', () => {
  const read = (context: CreationContext) =>
    parseComponentMeta(
      JSON.parse(renderMeta(context)),
      'my-widget',
      '/virtual/my-widget.meta.json',
    );

  it('scaffolds neighbour metadata for the inventory convention', () => {
    const result = read(buildContext('my-widget'));
    if (!result.ok) throw new Error(result.error.reason);
    expect(result.metadata.related).toEqual([]);
    expect(result.metadata.rationale).toStartWith('Nearest alternative: TODO');
  });

  it('carries no metadata in the module script', () => {
    expect(renderSvelte(buildContext('my-widget'))).not.toContain('@cinder');
  });

  it('produces metadata the reader accepts (stable component)', () => {
    const result = read(buildContext('my-widget'));

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.reason);
    expect(result.metadata.category).toBe('data-display');
    expect(result.metadata.status).toBe('beta');
    expect(result.metadata.purpose.length).toBeGreaterThan(0);
  });

  it('scaffolds an @avoidWhen with a reason but NO dangling alternative', () => {
    // The scaffold once shipped `@avoidWhen <reason> | alternative-component-id`,
    // whose placeholder id is not a real component. It passes extraction but
    // fails manifest generation's dangling-alternative cross-check the moment the
    // scaffolded component is added to the tree. The template must therefore emit
    // a reason-only entry; an author opts into an alternative deliberately.
    const result = read(buildContext('my-widget'));

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.error.reason);
    expect(result.metadata.avoidWhen).toHaveLength(1);
    const [entry] = result.metadata.avoidWhen;
    expect(entry?.reason.length).toBeGreaterThan(0);
    expect(entry?.alternative).toBeUndefined();
  });
});

describe('renderSvelte', () => {
  it('imports class-names from the foundation workspace', () => {
    const source = renderSvelte(buildContext('my-widget'));
    expect(source).toContain(
      "import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';",
    );
    expect(source).not.toContain('../utilities/class-names.ts');
  });

  it('re-exports the props type from the module block', () => {
    const source = renderSvelte(buildContext('my-widget'));
    expect(source).toContain("export type { MyWidgetProps } from './my-widget.types.ts';");
  });
});

describe('renderTypes', () => {
  it('exports the <Pascal>Props name the schema generator resolves', () => {
    const source = renderTypes(buildContext('my-widget'));
    expect(source).toContain('export type MyWidgetProps =');
  });

  it('uses the class-omission convention and passes the shared prop-vocabulary guard', () => {
    const context = buildContext('my-widget');
    expect(renderTypes(context)).toContain("Omit<HTMLAttributes<HTMLDivElement>, 'class'>");
    expect(() => assertScaffoldPropConventions(context)).not.toThrow();
  });
});

describe('renderIndex', () => {
  it('emits default, named, and props-type exports', () => {
    const source = renderIndex(buildContext('my-widget'));
    expect(source).toContain("import MyWidget from './my-widget.svelte';");
    expect(source).toContain('export default MyWidget;');
    expect(source).toContain('export { MyWidget };');
    expect(source).toContain("export type { MyWidgetProps } from './my-widget.types.ts';");
  });
});

describe('renderReadme', () => {
  it('includes every generated-region marker pair the README renderer expects', () => {
    const readme = renderReadme(buildContext('my-widget'));
    for (const region of ['props', 'authoring', 'variables', 'subcomponents']) {
      expect(readme).toContain(`<!-- generated:${region}:start -->`);
      expect(readme).toContain(`<!-- generated:${region}:end -->`);
    }
  });

  it('links to the live component-authoring checklist instead of copying it', () => {
    const readme = renderReadme(buildContext('my-widget'));

    expect(readme).toContain(
      '[component authoring pre-flight](../../../../core/README.md#component-authoring-checklist)',
    );
    expect(readme).toContain("import { MyWidget } from '@lostgradient/cinder';");
    expect(readme).not.toContain(renderComponentAuthoringChecklist());
  });

  it('resolves the authoring link to the Cinder README checklist', () => {
    const stable = buildContext('my-widget');
    const checklistHeading = '### Component authoring checklist';

    expect(resolve(stable.directory, '../../../../core/README.md')).toBe(
      resolve(import.meta.dir, '../../../components/core/README.md'),
    );
    expect(existsSync(resolve(stable.directory, '../../../../core/README.md'))).toBe(true);
    expect(
      readFileSync(join(import.meta.dir, '../../../components/core/README.md'), 'utf8'),
    ).toContain(checklistHeading);
  });
});

describe('renderAccessibilityReview', () => {
  it('requires a recorded design review for every new component', () => {
    const review = renderAccessibilityReview(buildContext('my-widget'));

    expect(review).toContain('# MyWidget design and accessibility review');
    expect(review).toContain('## Design review (required)');
    expect(review).toContain('Nearest neighbours');
    expect(review).toContain('Why this component exists');
    expect(review).toContain('Review outcome');
  });

  it('records the complete accessibility review for a novel interaction model', () => {
    const review = renderAccessibilityReview(buildContext('my-widget'));

    expect(review).toContain('## Novel interaction accessibility review');
    expect(review).toContain('- Applies: _Pending');
    expect(review).toContain('Focus management');
    expect(review).toContain('Keyboard matrix');
    expect(review).toContain('Assistive-technology announcements');
    expect(review).toContain('Review outcome');
  });

  it('states plainly what the human gate catches that tooling cannot', () => {
    const review = renderAccessibilityReview(buildContext('my-widget'));

    expect(review).toContain('drab, bulbous, ugly');
    expect(review).toMatch(/interaction\s+model is wrong/);
  });
});

describe('renderTest', () => {
  it('produces a test the convention check #9 predicate accepts as substantive', async () => {
    const source = renderTest(buildContext('my-widget'));
    const directory = await mkdtemp(join(tmpdir(), 'create-component-test-'));
    try {
      const testFilePath = join(directory, 'my-widget.test.ts');
      await writeFile(testFilePath, source);
      const result = hasSubstantiveTest(testFilePath);
      expect(result.pass).toBe(true);
      expect(result.count).toBeGreaterThanOrEqual(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('imports happy-dom two levels up for a stable component (src/components/<name>/)', () => {
    const source = renderTest(buildContext('my-widget'));
    expect(source).toContain("import { setupHappyDom } from '@lostgradient/testing';");
    expect(source).not.toContain('../../../test/happy-dom.ts');
  });

  it('mounts the component and asserts on the cinder-<name> wrapper', () => {
    const source = renderTest(buildContext('my-widget'));
    expect(source).toContain("const { default: MyWidget } = await import('./my-widget.svelte');");
    expect(source).toContain('.cinder-my-widget');
    // Substantive: real test() blocks with assertions, never .skip / .todo.
    expect(source).not.toContain('test.skip');
    expect(source).not.toContain('test.todo');
  });
});

describe('planFiles', () => {
  it('includes every component-local destination', () => {
    const paths = planFiles(buildContext('my-widget')).map((file) => file.path);
    for (const suffix of [
      'my-widget.svelte',
      'my-widget.meta.json',
      'my-widget.types.ts',
      'index.ts',
      'my-widget.test.ts',
      'my-widget.a11y.md',
      'README.md',
    ]) {
      expect(paths.some((path) => path.endsWith(suffix))).toBe(true);
    }
  });

  it('writes the workspace of a new family and only the component for an existing one', () => {
    const fresh = planFiles(buildContext('my-widget')).map((file) => file.path);
    for (const file of ['package.json', 'tsconfig.json', 'src/index.ts', 'src/styles/index.css']) {
      expect(fresh.some((path) => path.endsWith(`components/my-widget/${file}`))).toBe(true);
    }
    const existing = planFiles(buildContext('my-widget', { family: 'button' })).map(
      (file) => file.path,
    );
    expect(existing.some((path) => path.endsWith('package.json'))).toBe(false);
  });

  it('gives a new family the manifest of every family, with its own name and a lint script', () => {
    const manifest = JSON.parse(
      planFiles(buildContext('my-widget')).find((file) => file.path.endsWith('package.json'))!
        .content,
    ) as { name: string; scripts: Record<string, string>; exports: Record<string, string> };
    expect(manifest.name).toBe('@lostgradient/my-widget');
    expect(manifest.exports['./components/*']).toBe('./src/components/*');
    expect(Object.keys(manifest.scripts)).toEqual(
      expect.arrayContaining(['metadata', 'lint', 'typecheck', 'test']),
    );
  });

  it('declares every package its generated files import, in the new family manifest', () => {
    const files = planFiles(buildContext('my-widget'));
    const manifest = JSON.parse(
      files.find((file) => file.path.endsWith('components/my-widget/package.json'))!.content,
    ) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    const declared = new Set([
      ...Object.keys(manifest.dependencies),
      ...Object.keys(manifest.devDependencies),
    ]);
    const imported = new Set<string>();
    for (const { path, content } of files) {
      if (!/\.(?:ts|svelte)$/.test(path)) continue;
      for (const match of content.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)['"]([^'"\n]+)['"]/g)) {
        const specifier = match[1] ?? '';
        if (/^(?:\.|\/|node:|bun:)/.test(specifier)) continue;
        const parts = specifier.split('/');
        imported.add(specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? ''));
      }
    }
    expect(imported.size).toBeGreaterThan(0);
    // The component imports foundation and the test imports testing-library and the testing package.
    expect([...imported].filter((name) => !declared.has(name))).toEqual([]);
  });
});

function temporaryContext(root: string, inputName: string): CreationContext {
  return buildContext(inputName, { componentsRoot: join(root, 'components') });
}

describe('registerComponent', () => {
  it('adds a new family to core as a workspace dependency, sorted', async () => {
    const root = await mkdtemp(join(tmpdir(), 'create-component-register-'));
    try {
      await mkdir(join(root, 'components', 'core'), { recursive: true });
      await writeFile(
        join(root, 'components', 'core', 'package.json'),
        JSON.stringify({
          dependencies: { '@lostgradient/zebra': 'workspace:*', svelte: 'catalog:' },
        }),
      );
      registerComponent(temporaryContext(root, 'my-widget'), root);
      const { dependencies } = JSON.parse(
        readFileSync(join(root, 'components', 'core', 'package.json'), 'utf8'),
      ) as { dependencies: Record<string, string> };
      expect(Object.keys(dependencies)).toEqual([
        '@lostgradient/my-widget',
        '@lostgradient/zebra',
        'svelte',
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("exports a component of an existing family from the family's barrel", async () => {
    const root = await mkdtemp(join(tmpdir(), 'create-component-register-'));
    try {
      const family = join(root, 'components', 'button');
      await mkdir(join(family, 'src'), { recursive: true });
      await writeFile(join(family, 'package.json'), '{}');
      await writeFile(
        join(family, 'src', 'index.ts'),
        "export { default as Button } from './a.ts';\n",
      );
      registerComponent(
        buildContext('my-widget', { family: 'button', componentsRoot: join(root, 'components') }),
        root,
      );
      expect(readFileSync(join(family, 'src', 'index.ts'), 'utf8')).toBe(
        "export { default as Button } from './a.ts';\nexport { default as MyWidget } from './components/my-widget/index.ts';\n",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('createOne', () => {
  it('scaffolds every planned file when nothing collides', async () => {
    const root = await mkdtemp(join(tmpdir(), 'create-component-create-'));
    try {
      const context = temporaryContext(root, 'my-widget');
      await createOne(context);
      for (const { path } of planFiles(context)) {
        expect(existsSync(path)).toBe(true);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('aborts BEFORE writing any component file when the component directory already exists', async () => {
    const root = await mkdtemp(join(tmpdir(), 'create-component-create-'));
    try {
      const context = temporaryContext(root, 'my-widget');
      await mkdir(context.directory, { recursive: true });

      expect(await throwingRejectionOf(createOne(context))).toThrow(
        /component directory already exists/,
      );

      // The pre-existing directory remains untouched and no scaffold files are
      // written after the collision is detected.
      expect(existsSync(context.directory)).toBe(true);
      expect(existsSync(join(context.directory, 'my-widget.svelte'))).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
