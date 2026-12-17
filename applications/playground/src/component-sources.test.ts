/**
 * Unit tests for `component-sources.ts`: the CSS-sidecar resolution, the package-root import path
 * every component source reports, the manifest each source reads, and the stylesheets a page
 * links.
 *
 * They run over the three synthetic sources of `synthetic-component-sources.test-support.ts`
 * (COR-2086), which take the three shapes the real packages have, so the boundaries hold
 * whichever packages the playground documents. `component-sources-real-packages.slow.test.ts` pins what
 * only the real tree shows.
 *
 * Regression coverage for a hardcoded `componentName === 'review-editor'` check this file used to
 * have: the sidecar cases prove the lookup generalizes beyond the sidecars any one tree ships.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  componentExportNameFor,
  documentationComponentStylesheetUrl,
  documentationExampleStylesheetUrls,
  resetComponentExportNames,
  resolveSidecarStylesheetUrl,
  type ComponentSource,
} from './component-sources.ts';
import { discoverComponents } from './discover.ts';
import {
  SYNTHETIC_COMPONENTS,
  useSyntheticSources,
  withSourceFiles,
  writeBarrelImportExample,
  type SyntheticSources,
} from './synthetic-component-sources.test-support.ts';

let synthetic: SyntheticSources;
let restoreSources: () => void;

beforeAll(async () => {
  const used = await useSyntheticSources();
  synthetic = used.synthetic;
  restoreSources = used.restore;
});

afterAll(() => restoreSources());

describe('a source that ships a sidecar only where one exists', () => {
  it.each(['delta'])('resolves %s, which ships a CSS sidecar', (componentName) => {
    expect(synthetic.editor.componentStylesheetUrl(componentName)).toBe(
      `/package-components/editor/${componentName}/${componentName}.css`,
    );
  });

  it.each(['epsilon', 'zeta'])('returns null for %s, which has no CSS sidecar', (componentName) => {
    expect(synthetic.editor.componentStylesheetUrl(componentName)).toBeNull();
  });
});

describe('a source whose every component ships a sidecar', () => {
  it.each(SYNTHETIC_COMPONENTS.chat)('links the sidecar route of %s', (componentName) => {
    expect(synthetic.chat.componentStylesheetUrl(componentName)).toBe(
      `/package-components/chat/${componentName}/${componentName}.css`,
    );
  });
});

describe('package-root import paths', () => {
  it.each([
    ['Cinder', () => synthetic.cinder, () => ['alpha', 'beta', 'family-thing']],
    ['Chat', () => synthetic.chat, () => SYNTHETIC_COMPONENTS.chat],
    ['Editor', () => synthetic.editor, () => SYNTHETIC_COMPONENTS.editor],
  ] as const)(
    'returns the %s package root for each of its components',
    (_label, source, componentNames) => {
      for (const componentName of componentNames()) {
        expect(source().importPath(componentName)).toBe(source().packageName);
      }
    },
  );

  it('fails closed for a Chat-shaped component with no public import path', () => {
    expect(() => synthetic.chat.importPath('not-exported')).toThrow(
      `[playground] not-exported was discovered in ${synthetic.chat.packageName} but has no public import path`,
    );
  });

  it('fails closed for an Editor-shaped component with no public import path', () => {
    expect(() => synthetic.editor.importPath('not-exported')).toThrow(
      `[playground] not-exported was discovered in ${synthetic.editor.packageName} but has no public import path`,
    );
  });

  it('returns the package root for every discovered Cinder component', async () => {
    const cinderNames = new Set<string>([
      ...SYNTHETIC_COMPONENTS.cinder,
      ...SYNTHETIC_COMPONENTS.family,
    ]);
    const everyComponent = await discoverComponents();
    const discovered = everyComponent.filter((name) => cinderNames.has(name));
    expect(discovered.toSorted()).toEqual([...cinderNames].toSorted());
    for (const componentName of discovered) {
      expect(synthetic.cinder.importPath(componentName)).toBe(synthetic.cinder.packageName);
    }
  });
});

describe('component manifest completeness', () => {
  async function manifestIds(source: ComponentSource): Promise<Set<string>> {
    const manifest = (await Bun.file(source.manifestPath).json()) as {
      components: { id: string }[];
    };
    return new Set(manifest.components.map((component) => component.id));
  }

  it('lists every component of the Chat-shaped source in its components.json', async () => {
    const ids = await manifestIds(synthetic.chat);
    expect(SYNTHETIC_COMPONENTS.chat.filter((name) => !ids.has(name))).toEqual([]);
  });

  it('lists every component of the Editor-shaped source in its components.json', async () => {
    const ids = await manifestIds(synthetic.editor);
    expect(SYNTHETIC_COMPONENTS.editor.filter((name) => !ids.has(name))).toEqual([]);
  });

  it('lists the family components in the core manifest, each with the directory it lives in', async () => {
    const ids = await manifestIds(synthetic.cinder);
    expect([...ids].toSorted()).toEqual(
      [...SYNTHETIC_COMPONENTS.cinder, ...SYNTHETIC_COMPONENTS.family].toSorted(),
    );
  });

  it('reads the export name a package root exposes a component under', () => {
    expect(componentExportNameFor(synthetic.cinder, 'family-thing')).toBe('FamilyThing');
    expect(componentExportNameFor(synthetic.chat, 'gamma-panel')).toBe('GammaPanel');
    expect(componentExportNameFor(synthetic.editor, 'delta')).toBe('Delta');
  });

  it('fails closed when a component has no export name in its manifest', () => {
    expect(() => componentExportNameFor(synthetic.editor, 'not-in-the-manifest')).toThrow(
      `[playground] not-in-the-manifest has no exportName in ${synthetic.editor.manifestPath}`,
    );
  });
});

describe('the manifest export-name cache', () => {
  function manifestWith(exportName: string): string {
    return JSON.stringify({ components: [{ id: 'alpha', exportName }] });
  }

  it('keeps what it read until it is reset, then reads a changed manifest again', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'component-export-name-cache-'));
    try {
      const manifestPath = join(directory, 'components.json');
      writeFileSync(manifestPath, manifestWith('Alpha'));
      const source: ComponentSource = {
        ...synthetic.editor,
        id: 'export-name-cache-fixture',
        manifestPath,
      };

      expect(componentExportNameFor(source, 'alpha')).toBe('Alpha');
      writeFileSync(manifestPath, manifestWith('Beta'));
      expect(componentExportNameFor(source, 'alpha')).toBe('Alpha');

      resetComponentExportNames();

      expect(componentExportNameFor(source, 'alpha')).toBe('Beta');
    } finally {
      resetComponentExportNames();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('resolveSidecarStylesheetUrl', () => {
  it('resolves a sidecar exactly when the component directory ships one', () => {
    const componentsRoot = mkdtempSync(join(tmpdir(), 'sidecar-stylesheets-'));
    try {
      for (const name of ['review-editor', 'diagram-editor', 'markdown-editor']) {
        mkdirSync(join(componentsRoot, name));
      }
      writeFileSync(join(componentsRoot, 'review-editor', 'review-editor.css'), '');
      writeFileSync(join(componentsRoot, 'diagram-editor', 'diagram-editor.css'), '');

      expect(resolveSidecarStylesheetUrl('sample', componentsRoot, 'review-editor')).toBe(
        '/package-components/sample/review-editor/review-editor.css',
      );
      expect(resolveSidecarStylesheetUrl('sample', componentsRoot, 'diagram-editor')).toBe(
        '/package-components/sample/diagram-editor/diagram-editor.css',
      );
      expect(resolveSidecarStylesheetUrl('sample', componentsRoot, 'markdown-editor')).toBeNull();
      expect(resolveSidecarStylesheetUrl('sample', componentsRoot, 'absent-editor')).toBeNull();
    } finally {
      rmSync(componentsRoot, { recursive: true, force: true });
    }
  });
});

describe('stylesheets an implementation imports beyond its own sidecar', () => {
  // `delta.svelte` imports `./baseline.css`, the way the real markdown editor imports its
  // ProseMirror baseline. It is not `<name>/<name>.css`, so the sidecar lookup cannot see it, and
  // the page bundle drops CSS that JavaScript imports, so the page rendered without it.
  const baselineStylesheet = '/package-components/editor/delta/baseline.css';

  it('links the baseline on the page of the component that imports it', () => {
    expect(documentationExampleStylesheetUrls(synthetic.editor, 'delta', [])).toContain(
      baselineStylesheet,
    );
  });

  it('links it where another component embeds the one that imports it', () => {
    expect(documentationExampleStylesheetUrls(synthetic.editor, 'epsilon', [])).toContain(
      baselineStylesheet,
    );
  });

  it('does not link it for a component that never reaches the one that imports it', () => {
    expect(documentationExampleStylesheetUrls(synthetic.editor, 'zeta', [])).not.toContain(
      baselineStylesheet,
    );
  });

  it('links the sidecar of a component the documented one composes internally', () => {
    // `epsilon.svelte` renders `Delta`, but its examples import only `Epsilon`, so the
    // example-derived set never named delta and its sidecar never loaded.
    expect(documentationExampleStylesheetUrls(synthetic.editor, 'epsilon', [])).toContain(
      '/package-components/editor/delta/delta.css',
    );
    expect(documentationExampleStylesheetUrls(synthetic.editor, 'zeta', [])).not.toContain(
      '/package-components/editor/delta/delta.css',
    );
  });

  it('links the sidecar of a sibling component reached through a relative import', () => {
    const componentsRoot = mkdtempSync(join(tmpdir(), 'implementation-sidecars-'));
    try {
      mkdirSync(join(componentsRoot, 'host'));
      mkdirSync(join(componentsRoot, 'guest'));
      mkdirSync(join(componentsRoot, 'stranger'));
      writeFileSync(
        join(componentsRoot, 'host', 'host.svelte'),
        `<script lang="ts">\n  import Guest from '../guest/guest.svelte';\n</script>\n`,
      );
      writeFileSync(join(componentsRoot, 'guest', 'guest.svelte'), '<p>guest</p>\n');
      for (const path of ['host/host.css', 'guest/guest.css', 'stranger/stranger.css']) {
        writeFileSync(join(componentsRoot, path), '');
      }
      const source = {
        ...synthetic.editor,
        componentsRoot,
        componentNames: null,
        componentStylesheetUrl: (name: string) =>
          resolveSidecarStylesheetUrl('editor', componentsRoot, name),
      };

      expect(documentationExampleStylesheetUrls(source, 'host', [])).toEqual([
        '/package-components/editor/host/host.css',
        '/package-components/editor/guest/guest.css',
      ]);
    } finally {
      rmSync(componentsRoot, { recursive: true, force: true });
    }
  });

  it('follows relative imports to a non-sidecar stylesheet and ignores everything else', () => {
    const componentsRoot = mkdtempSync(join(tmpdir(), 'implementation-stylesheets-'));
    try {
      mkdirSync(join(componentsRoot, 'widget'));
      mkdirSync(join(componentsRoot, 'engine'));
      writeFileSync(
        join(componentsRoot, 'widget', 'widget.svelte'),
        `<script lang="ts">\n  import Engine from '../engine/engine.svelte';\n  import './widget.css';\n</script>\n`,
      );
      writeFileSync(
        join(componentsRoot, 'engine', 'engine.svelte'),
        `<script lang="ts">\n  import './base.css';\n  import 'package-style.css';\n</script>\n`,
      );
      for (const path of ['widget/widget.css', 'engine/base.css']) {
        writeFileSync(join(componentsRoot, path), '');
      }
      const source = { ...synthetic.editor, componentsRoot, componentNames: null };

      // The widget's own sidecar is the sidecar lookup's job; a bare package specifier is not a
      // file the route can serve. Only the imported sibling stylesheet is added here.
      expect(documentationExampleStylesheetUrls(source, 'widget', [])).toEqual([
        '/package-components/editor/engine/base.css',
      ]);
    } finally {
      rmSync(componentsRoot, { recursive: true, force: true });
    }
  });
});

describe('documentationComponentStylesheetUrl', () => {
  it('links the stylesheet a Cinder-shaped component ships', () => {
    expect(documentationComponentStylesheetUrl(synthetic.cinder, 'alpha')).toBe(
      '/components/alpha/alpha.css',
    );
  });

  it('links the stylesheet of a component the family package holds', () => {
    expect(documentationComponentStylesheetUrl(synthetic.cinder, 'family-thing')).toBe(
      '/components/family-thing/family-thing.css',
    );
  });

  it('does not link a component with no stylesheet to a nonexistent one', () => {
    expect(documentationComponentStylesheetUrl(synthetic.cinder, 'beta')).toBeNull();
  });

  it('asks a package source for the sidecar route of its own component', () => {
    expect(documentationComponentStylesheetUrl(synthetic.chat, 'gamma')).toBe(
      '/package-components/chat/gamma/gamma.css',
    );
  });
});

describe('documentationExampleStylesheetUrls', () => {
  it('adds styles for components composed by the documented component examples', () => {
    writeBarrelImportExample(synthetic.cinder, 'beta', 'composed', ['FamilyThing']);
    expect(documentationExampleStylesheetUrls(synthetic.cinder, 'beta', ['composed'])).toEqual([
      '/components/family-thing/family-thing.css',
    ]);
  });

  it('recursively follows local implementation modules across the family package', () => {
    // alpha renders beta, which renders family-thing: only the first and the last ship a sidecar.
    expect(documentationExampleStylesheetUrls(synthetic.cinder, 'alpha', [])).toEqual([
      '/components/alpha/alpha.css',
      '/components/family-thing/family-thing.css',
    ]);
  });

  it('recursively follows components imported by examples', () => {
    writeBarrelImportExample(synthetic.cinder, 'family-thing', 'composes-alpha', ['Alpha']);
    expect(
      documentationExampleStylesheetUrls(synthetic.cinder, 'family-thing', ['composes-alpha']),
    ).toEqual(['/components/alpha/alpha.css', '/components/family-thing/family-thing.css']);
  });

  it('collects Cinder-shaped styles from extracted-package examples', () => {
    writeBarrelImportExample(
      synthetic.chat,
      'gamma',
      'composes-alpha',
      ['Alpha'],
      synthetic.cinder,
    );
    expect(
      documentationExampleStylesheetUrls(synthetic.chat, 'gamma', ['composes-alpha']),
    ).toContain('/components/alpha/alpha.css');
  });

  it('follows a TypeScript barrel to the local Svelte implementation it exports', () => {
    // zeta renders delta only through `../barrel.ts`, which re-exports delta's implementation.
    const urls = withSourceFiles(
      synthetic.editor,
      {
        'barrel.ts': "export { default as Delta } from './delta/delta.svelte';\n",
        'zeta/zeta.svelte':
          '<script lang="ts">\n  import { Delta } from \'../barrel.ts\';\n</script>\n<Delta />\n',
      },
      () => documentationExampleStylesheetUrls(synthetic.editor, 'zeta', []),
    );
    expect(urls).toEqual([
      '/package-components/editor/delta/delta.css',
      '/package-components/editor/delta/baseline.css',
    ]);
    expect(documentationExampleStylesheetUrls(synthetic.editor, 'zeta', [])).toEqual([]);
  });

  it('collects root-barrel imports inside a Cinder implementation module', () => {
    const urls = withSourceFiles(
      synthetic.cinder,
      {
        'beta/beta.svelte': `<script lang="ts">\n  import { Alpha } from '${synthetic.cinder.packageName}';\n</script>\n<Alpha />\n`,
      },
      () => documentationExampleStylesheetUrls(synthetic.cinder, 'beta', []),
    );
    expect(urls).toEqual(['/components/alpha/alpha.css']);
  });

  it('collects root-barrel imports inside an extracted package implementation module', () => {
    const urls = withSourceFiles(
      synthetic.editor,
      {
        'zeta/zeta.svelte': `<script lang="ts">\n  import { Alpha } from '${synthetic.cinder.packageName}';\n</script>\n<Alpha />\n`,
      },
      () => documentationExampleStylesheetUrls(synthetic.editor, 'zeta', []),
    );
    // alpha renders beta, which renders the family component, so all three sidecars follow.
    expect(urls).toEqual([
      '/components/alpha/alpha.css',
      '/components/family-thing/family-thing.css',
    ]);
  });

  it('adds the sidecar of a sibling component an example imports by package name', () => {
    writeBarrelImportExample(synthetic.chat, 'gamma-panel', 'composes-gamma', ['Gamma']);
    expect(
      documentationExampleStylesheetUrls(synthetic.chat, 'gamma-panel', ['composes-gamma']),
    ).toEqual([
      '/package-components/chat/gamma/gamma.css',
      '/package-components/chat/gamma-panel/gamma-panel.css',
    ]);
  });

  it('skips a package import that names a helper rather than a component', () => {
    writeBarrelImportExample(synthetic.chat, 'gamma-panel', 'imports-helper', ['formatGamma']);
    expect(
      documentationExampleStylesheetUrls(synthetic.chat, 'gamma-panel', ['imports-helper']),
    ).toEqual(['/package-components/chat/gamma-panel/gamma-panel.css']);
  });
});
