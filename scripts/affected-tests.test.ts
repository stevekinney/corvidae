import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  analyzeSource,
  owningWorkspace,
  resolveSpecifier,
  type WorkspaceDescription,
} from './affected-tests-graph.ts';
import {
  buildManifest,
  manifestDirectory,
  narrowBunTestArguments,
  readManifest,
  rootAdmits,
  selectedFilesFor,
  SELECTION_VARIABLE,
  splitBunTestArguments,
  writeManifest,
} from './affected-tests-manifest.ts';
import { selectTests, type Selection } from './affected-tests-selection.ts';
import {
  discoverWorkspaces,
  excludeTests,
  explain,
  explainJson,
  planInvocations,
  shouldRunIsolatedTests,
  sourceAnalysisCache,
} from './affected-tests.ts';
import { computedPathRules } from './computed-path-tests.ts';

const root = join(import.meta.dir, '..');

describe('source analysis cache', () => {
  test('uses current contents and treats a malformed cache as cold', () => {
    const directory = mkdtempSync(join(tmpdir(), 'affected-analysis-'));
    try {
      const first = sourceAnalysisCache(root, directory);
      expect(first.analyze('src/a.ts', "import './one.ts';").specifiers).toEqual(['./one.ts']);
      first.save();
      const warm = sourceAnalysisCache(root, directory);
      expect(warm.analyze('src/a.ts', "import './two.ts';").specifiers).toEqual(['./two.ts']);
      warm.save();
      writeFileSync(join(directory, 'source-analysis.json'), '{broken');
      const cold = sourceAnalysisCache(root, directory);
      expect(cold.analyze('src/a.ts', "import './three.ts';").specifiers).toEqual(['./three.ts']);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

function workspace(
  name: string,
  directory: string,
  overrides: Partial<WorkspaceDescription> = {},
): WorkspaceDescription {
  return {
    name,
    directory,
    dependencies: [],
    exports: directory === '' ? null : { '.': './src/index.ts' },
    preloads: [],
    testScripts: directory === '' ? [] : ['bun ../../scripts/bun-test-junit.ts'],
    ...overrides,
  };
}

const rootWorkspace = workspace('corvidae', '');
const alpha = workspace('@scope/alpha', 'packages/alpha', {
  exports: { '.': './src/index.ts', './extra': './src/extra.ts' },
});
const beta = workspace('@scope/beta', 'packages/beta', { dependencies: ['@scope/alpha'] });
const gamma = workspace('@scope/gamma', 'packages/gamma');
const everyWorkspace = [rootWorkspace, alpha, beta, gamma];

function select(files: Record<string, string>, changed: string[], workspaces = everyWorkspace) {
  const selection = selectTests({
    changed,
    tree: { paths: new Set(Object.keys(files)), read: (path) => files[path] },
    workspaces,
  });
  return {
    selection,
    selected(name: string): string[] {
      const entry = selection.workspaces.find((candidate) => candidate.name === name);
      return [...(entry?.tests.keys() ?? [])].toSorted();
    },
    mode(name: string) {
      return selection.workspaces.find((candidate) => candidate.name === name)?.mode;
    },
  };
}

/** A small repository: Beta's test reaches Alpha's `deep.ts` through Alpha's barrel. */
const baseFiles: Record<string, string> = {
  'package.json': '{}',
  'packages/alpha/package.json': '{}',
  'packages/alpha/src/index.ts': "export * from './deep.ts';\nexport * from './other.ts';\n",
  'packages/alpha/src/deep.ts': 'export const deep = 1;\n',
  'packages/alpha/src/other.ts': 'export const other = 1;\n',
  'packages/alpha/src/extra.ts': 'export const extra = 1;\n',
  'packages/alpha/src/deep.test.ts': "import { deep } from './deep.ts';\nvoid deep;\n",
  'packages/alpha/src/other.test.ts': "import { other } from './other.ts';\nvoid other;\n",
  'packages/beta/package.json': '{}',
  'packages/beta/src/index.ts': 'export const beta = 1;\n',
  'packages/beta/src/uses-alpha.test.ts': "import { deep } from '@scope/alpha';\nvoid deep;\n",
  'packages/beta/src/uses-extra.test.ts':
    "import { extra } from '@scope/alpha/extra';\nvoid extra;\n",
  'packages/beta/src/alone.test.ts': "import { beta } from './index.ts';\nvoid beta;\n",
  'packages/gamma/package.json': '{}',
  'packages/gamma/src/index.ts': 'export const gamma = 1;\n',
  'packages/gamma/src/gamma.test.ts': "import { gamma } from './index.ts';\nvoid gamma;\n",
};

describe('import graph selection', () => {
  test('the fencing generator selects real dependencies without a dynamic fallback', () => {
    const helper = 'packages/gamma/src/testing/multi-engine-fencing.test-support.ts';
    const fixture = 'packages/gamma/src/testing/fencing.integration.test.ts';
    const files = {
      ...baseFiles,
      [helper]: readFileSync(
        join(root, 'packages/weft/src/testing/multi-engine-fencing.test-support.ts'),
        'utf8',
      ),
      [fixture]: "import './multi-engine-fencing.test-support.ts'; import '@scope/alpha/extra';",
    };
    const workspaces = [
      rootWorkspace,
      alpha,
      beta,
      workspace('@scope/gamma', 'packages/gamma', { dependencies: ['@scope/alpha'] }),
    ];
    expect(
      select(files, ['packages/alpha/src/deep.test.ts'], workspaces).selected('@scope/gamma'),
    ).not.toContain(fixture);
    expect(
      select(files, ['packages/alpha/src/extra.ts'], workspaces).selected('@scope/gamma'),
    ).toContain(fixture);
  });
  test('selects a changed test file and nothing else in its workspace', () => {
    const { selected, mode } = select(baseFiles, ['packages/gamma/src/gamma.test.ts']);
    expect(selected('@scope/gamma')).toEqual(['packages/gamma/src/gamma.test.ts']);
    expect(mode('@scope/gamma')).toBe('full');
    expect(selected('@scope/alpha')).toEqual([]);
  });

  test('selects a test that imports the changed file, directly or through a barrel', () => {
    const { selected } = select(baseFiles, ['packages/alpha/src/deep.ts']);
    expect(selected('@scope/alpha')).toEqual(['packages/alpha/src/deep.test.ts']);
  });

  test('selects a test in another workspace that reaches the changed file through a workspace specifier', () => {
    // The red case: Beta never names `deep.ts`. Its test imports `@scope/alpha`, whose exports map
    // points at `src/index.ts`, which re-exports `deep.ts`.
    const { selected, selection } = select(baseFiles, ['packages/alpha/src/deep.ts']);
    expect(selected('@scope/beta')).toContain('packages/beta/src/uses-alpha.test.ts');
    const beta = selection.workspaces.find((entry) => entry.name === '@scope/beta');
    const reason = beta?.tests.get('packages/beta/src/uses-alpha.test.ts');
    expect(reason).toEqual({
      kind: 'imports',
      chain: [
        'packages/beta/src/uses-alpha.test.ts',
        'packages/alpha/src/index.ts',
        'packages/alpha/src/deep.ts',
      ],
    });
  });

  test('leaves unrelated tests out', () => {
    const { selected, mode } = select(baseFiles, ['packages/alpha/src/deep.ts']);
    expect(selected('@scope/beta')).not.toContain('packages/beta/src/alone.test.ts');
    expect(selected('@scope/gamma')).toEqual([]);
    expect(mode('@scope/gamma')).toBe('none');
  });

  test('resolves a subpath export to the one file it names', () => {
    const { selected } = select(baseFiles, ['packages/alpha/src/extra.ts']);
    expect(selected('@scope/beta')).toEqual(['packages/beta/src/uses-extra.test.ts']);
    expect(selected('@scope/alpha')).toEqual([]);
  });

  test('does not follow a type-only import, which leaves no runtime edge', () => {
    const files = {
      ...baseFiles,
      'packages/gamma/src/types.ts': 'export type Shape = { a: number };\n',
      'packages/gamma/src/typed.test.ts':
        "import type { Shape } from './types.ts';\nvoid (0 as unknown as Shape);\n",
    };
    expect(select(files, ['packages/gamma/src/types.ts']).selected('@scope/gamma')).toEqual([]);
  });

  test('keeps a side-effect import and a value import even when unused', () => {
    const files = {
      ...baseFiles,
      'packages/gamma/src/setup.ts': 'globalThis.ready = true;\n',
      'packages/gamma/src/side-effect.test.ts': "import './setup.ts';\n",
    };
    expect(select(files, ['packages/gamma/src/setup.ts']).selected('@scope/gamma')).toEqual([
      'packages/gamma/src/side-effect.test.ts',
    ]);
  });

  test('resolves `.js` specifiers to TypeScript sources and directories to their index', () => {
    const files = {
      ...baseFiles,
      'packages/gamma/src/lib/index.ts': 'export const lib = 1;\n',
      'packages/gamma/src/lib-user.test.ts': "import { lib } from './lib';\nvoid lib;\n",
      'packages/gamma/src/js-user.test.ts': "import { gamma } from './index.js';\nvoid gamma;\n",
    };
    expect(select(files, ['packages/gamma/src/lib/index.ts']).selected('@scope/gamma')).toEqual([
      'packages/gamma/src/lib-user.test.ts',
    ]);
    expect(select(files, ['packages/gamma/src/index.ts']).selected('@scope/gamma')).toContain(
      'packages/gamma/src/js-user.test.ts',
    );
  });

  test('a deleted file reaches the tests whose importers still name it', () => {
    const files = { ...baseFiles };
    delete files['packages/alpha/src/deep.ts'];
    const { selected } = select(files, ['packages/alpha/src/deep.ts']);
    expect(selected('@scope/alpha').length).toBeGreaterThan(0);
  });

  test('analysis reads exports-from and dynamic literal imports, and skips comments', () => {
    const analysis = analyzeSource(
      'a.ts',
      "export { x } from './x.ts';\nconst y = await import('./y.ts');\n// import('./z.ts')\n",
    );
    expect(analysis.specifiers).toEqual(['./x.ts', './y.ts']);
    expect(analysis.importsDynamically).toBe(false);
  });

  test('resolves a workspace specifier its exports map does not name to the manifest', () => {
    const paths = new Set(['packages/alpha/package.json', 'packages/alpha/src/index.ts']);
    expect(resolveSpecifier('x.ts', '@scope/alpha/missing', paths, everyWorkspace)).toBe(
      'packages/alpha/package.json',
    );
    expect(resolveSpecifier('x.ts', 'react', paths, everyWorkspace)).toBeNull();
  });

  test('resolves a wildcard exports key by its longest matching prefix and its suffix', () => {
    const delta = workspace('@scope/delta', 'packages/delta', {
      exports: {
        '.': './src/index.ts',
        './components/*.svelte': './src/components/*.svelte',
        './components/*.css': './src/styles/components/*.css',
        './*.css': './src/styles/*.css',
      },
    });
    const paths = new Set([
      'packages/delta/package.json',
      'packages/delta/src/components/menu.svelte',
      'packages/delta/src/styles/components/_menu.css',
      'packages/delta/src/styles/base.css',
    ]);
    const resolve = (specifier: string) =>
      resolveSpecifier('x.ts', specifier, paths, [rootWorkspace, delta]);
    expect(resolve('@scope/delta/components/menu.svelte')).toBe(
      'packages/delta/src/components/menu.svelte',
    );
    expect(resolve('@scope/delta/components/_menu.css')).toBe(
      'packages/delta/src/styles/components/_menu.css',
    );
    expect(resolve('@scope/delta/base.css')).toBe('packages/delta/src/styles/base.css');
    expect(resolve('@scope/delta/components/missing.svelte')).toBe('packages/delta/package.json');
  });

  test('resolves the workspace-root alias against the importing file workspace', () => {
    const paths = new Set(['packages/alpha/src/a.ts', 'packages/beta/src/a.ts']);
    expect(resolveSpecifier('packages/alpha/src/x.ts', '~/src/a.ts', paths, everyWorkspace)).toBe(
      'packages/alpha/src/a.ts',
    );
    expect(
      resolveSpecifier('packages/beta/src/deep/x.ts', '~/src/a.ts', paths, everyWorkspace),
    ).toBe('packages/beta/src/a.ts');
    expect(resolveSpecifier('loose.ts', '~/src/a.ts', paths, everyWorkspace)).toBeNull();
  });
});

describe('Svelte sources', () => {
  const files: Record<string, string> = {
    ...baseFiles,
    'packages/gamma/src/helper.ts': 'export const helper = 1;\n',
    'packages/gamma/src/module-helper.ts': 'export const moduleHelper = 1;\n',
    'packages/gamma/src/styles.css': '.a { color: red; }\n',
    'packages/gamma/src/Widget.svelte': [
      '<script module lang="ts">',
      "  import { moduleHelper } from './module-helper.ts';",
      '  export { moduleHelper };',
      '</script>',
      '<script lang="ts">',
      "  import { helper } from './helper.ts';",
      "  import './styles.css';",
      '  const value: number = helper;',
      '</script>',
      '<p>{value}</p>',
    ].join('\n'),
    'packages/gamma/src/widget.test.ts': "import Widget from './Widget.svelte';\nvoid Widget;\n",
    'packages/gamma/src/plain.test.ts': 'void 0;\n',
  };

  test('selects a test importing a component whose script imports the changed file', () => {
    expect(select(files, ['packages/gamma/src/helper.ts']).selected('@scope/gamma')).toEqual([
      'packages/gamma/src/widget.test.ts',
    ]);
  });

  test('reads the module script block too', () => {
    expect(select(files, ['packages/gamma/src/module-helper.ts']).selected('@scope/gamma')).toEqual(
      ['packages/gamma/src/widget.test.ts'],
    );
  });

  test('selects a test through a stylesheet the component imports', () => {
    expect(select(files, ['packages/gamma/src/styles.css']).selected('@scope/gamma')).toEqual([
      'packages/gamma/src/widget.test.ts',
    ]);
  });

  test('selects a test when the component itself changed', () => {
    expect(select(files, ['packages/gamma/src/Widget.svelte']).selected('@scope/gamma')).toEqual([
      'packages/gamma/src/widget.test.ts',
    ]);
  });
});

describe('tests no import edge reaches (COR-2645)', () => {
  // `api-contract.test.ts` reads every component's types file by a computed path, so nothing
  // connects it to one. #1214 changed DataList's props without the contract and its checks passed.
  // The components are made up, so the family move script (which rewrites mentions of real
  // component files as they leave core) leaves this repository-shaped fixture as it is.
  const cinder = workspace('@lostgradient/cinder', 'components/core');
  const dataListTypes = 'components/core/src/components/fixture-list/fixture-list.types.ts';
  const apiContract = 'components/core/src/api-contract.test.ts';
  const files: Record<string, string> = {
    ...baseFiles,
    'components/core/package.json': '{}',
    'components/core/src/api-contract.ts': 'export const CONTRACT = {};\n',
    [apiContract]:
      "import { join } from 'node:path';\nimport { CONTRACT } from './api-contract.ts';\nfor (const name of Object.keys(CONTRACT)) void join(import.meta.dir, 'components', name, `${name}.types.ts`);\n",
    'components/core/src/index.test.ts': "import './index.ts';\n",
    'components/core/src/index.ts': 'export {};\n',
    [dataListTypes]: 'export interface DataListProps {}\n',
    'components/core/src/components/fixture-list/fixture-list.ts':
      "import './fixture-list.types.ts';\n",
    'components/core/src/components/fixture-list/fixture-list.test.ts':
      "import './fixture-list.ts';\n",
    'components/core/src/components/fixture-badge/fixture-badge.test.ts':
      "import './fixture-badge.ts';\n",
    'components/core/src/components/fixture-badge/fixture-badge.ts': 'export {};\n',
  };
  const withCinder = [...everyWorkspace, cinder];

  test('a change to only data-list.types.ts selects api-contract.test.ts', () => {
    const { selected, mode, selection } = select(files, [dataListTypes], withCinder);
    expect(selected('@lostgradient/cinder')).toContain(apiContract);
    expect(selected('@lostgradient/cinder')).toContain(
      'components/core/src/components/fixture-list/fixture-list.test.ts',
    );
    expect(mode('@lostgradient/cinder')).toBe('partial');
    const reason = selection.workspaces
      .find((entry) => entry.name === '@lostgradient/cinder')
      ?.tests.get(apiContract);
    expect(reason).toMatchObject({ kind: 'fallback' });
    expect(explain(selection, [dataListTypes])).toContain(apiContract);
  });

  test('the rule adds the top-level Cinder tests and no nested test of another component', () => {
    const { selected } = select(files, [dataListTypes], withCinder);
    expect(selected('@lostgradient/cinder')).toContain('components/core/src/index.test.ts');
    expect(selected('@lostgradient/cinder')).not.toContain(
      'components/core/src/components/fixture-badge/fixture-badge.test.ts',
    );
  });

  test('a change outside Cinder does not arm it', () => {
    const { selected } = select(files, ['packages/gamma/src/index.ts'], withCinder);
    expect(selected('@lostgradient/cinder')).toEqual([]);
  });
});

describe('fallbacks that widen the selection', () => {
  test('a workspace package.json selects its workspace and its dependents that import it', () => {
    const { selected, mode, selection } = select(baseFiles, ['packages/alpha/package.json']);
    expect(mode('@scope/alpha')).toBe('full');
    expect(selected('@scope/beta')).toContain('packages/beta/src/uses-alpha.test.ts');
    expect(selected('@scope/beta')).not.toContain('packages/beta/src/alone.test.ts');
    expect(selection.repositoryRule).toBeNull();
  });

  test.each(['packages/alpha/bunfig.toml', 'packages/alpha/tsconfig.json'])(
    '%s selects the whole workspace and no other',
    (path) => {
      const { mode } = select({ ...baseFiles, [path]: '' }, [path]);
      expect(mode('@scope/alpha')).toBe('full');
      expect(mode('@scope/beta')).toBe('none');
    },
  );

  test.each(['package.json', 'bun.lock', 'bunfig.toml', 'turbo.json', 'tsconfig.json'])(
    'root %s selects the whole repository',
    (path) => {
      const { selection, mode } = select({ ...baseFiles, [path]: '' }, [path]);
      expect(selection.repositoryRule).toContain(path);
      expect(mode('@scope/gamma')).toBe('full');
    },
  );

  test('a preload file, and what it imports, select the whole workspace that preloads it', () => {
    const files = {
      ...baseFiles,
      'packages/gamma/tests/setup.ts': "import './register.ts';\n",
      'packages/gamma/tests/register.ts': 'globalThis.registered = true;\n',
    };
    const withPreload = [
      rootWorkspace,
      alpha,
      beta,
      workspace('@scope/gamma', 'packages/gamma', { preloads: ['packages/gamma/tests/setup.ts'] }),
    ];
    for (const changed of ['packages/gamma/tests/setup.ts', 'packages/gamma/tests/register.ts']) {
      const result = select(files, [changed], withPreload);
      expect(result.mode('@scope/gamma')).toBe('full');
      expect(result.mode('@scope/alpha')).toBe('none');
    }
  });

  test('data no importer or reference names selects its whole workspace', () => {
    const files = { ...baseFiles, 'packages/gamma/fixtures/case.json': '{}' };
    const { mode } = select(files, ['packages/gamma/fixtures/case.json']);
    expect(mode('@scope/gamma')).toBe('full');
    expect(mode('@scope/alpha')).toBe('none');
  });

  test('data a test imports or names by literal path reaches that test and no more', () => {
    const files = {
      ...baseFiles,
      'packages/gamma/fixtures/imported.json': '{}',
      'packages/gamma/fixtures/read.json': '{}',
      'packages/gamma/src/imports-data.test.ts':
        "import data from '../fixtures/imported.json' with { type: 'json' };\nvoid data;\n",
      'packages/gamma/src/reads-data.test.ts':
        "const text = await Bun.file(`${import.meta.dir}/../fixtures/read.json`).text();\nvoid text;\nconst name = '../fixtures/read.json';\nvoid name;\n",
    };
    expect(
      select(files, ['packages/gamma/fixtures/imported.json']).selected('@scope/gamma'),
    ).toEqual(['packages/gamma/src/imports-data.test.ts']);
    expect(select(files, ['packages/gamma/fixtures/read.json']).selected('@scope/gamma')).toEqual([
      'packages/gamma/src/reads-data.test.ts',
    ]);
  });

  test('a file a test names by a bare or partial path reaches that test, not the workspace', () => {
    const files = {
      ...baseFiles,
      'documentation/contracts.md': '# Contracts\n',
      'packages/gamma/src/contract.test.ts':
        "import { join } from 'node:path';\nconst file = join(import.meta.dir, '..', '..', '..', 'documentation', 'contracts.md');\nvoid file;\n",
    };
    const { selected, mode, selection } = select(files, ['documentation/contracts.md']);
    expect(selected('@scope/gamma')).toEqual(['packages/gamma/src/contract.test.ts']);
    expect(mode('@scope/alpha')).toBe('none');
    expect(selection.repositoryRule).toBeNull();
  });

  describe('files a test reads through a path anchored to its own location', () => {
    // The chat.css case: a stylesheet a component imports, and a test that also reads it as text.
    const reading: Record<string, string> = {
      ...baseFiles,
      'packages/gamma/src/chat.css': '.a { color: red; }\n',
      'packages/gamma/src/Chat.svelte':
        '<script lang="ts">\n  import \'./chat.css\';\n</script>\n<p>chat</p>\n',
      'packages/gamma/src/chat.test.ts': "import Chat from './Chat.svelte';\nvoid Chat;\n",
    };
    const readers: Record<string, string> = {
      'template-dir.test.ts': 'await Bun.file(`${import.meta.dir}/chat.css`).text();\n',
      'template-dirname.test.ts': 'await Bun.file(`${import.meta.dirname}/chat.css`).text();\n',
      'url.test.ts': "await Bun.file(new URL('./chat.css', import.meta.url)).text();\n",
      'join.test.ts':
        "import { join } from 'node:path';\nawait Bun.file(join(import.meta.dir, 'chat.css')).text();\n",
    };

    for (const [name, source] of Object.entries(readers)) {
      test(`${name} is selected when the stylesheet it reads changes, though a component imports it`, () => {
        const files = { ...reading, [`packages/gamma/src/${name}`]: source };
        const { selected } = select(files, ['packages/gamma/src/chat.css']);
        expect(selected('@scope/gamma')).toContain(`packages/gamma/src/${name}`);
        expect(selected('@scope/gamma')).toContain('packages/gamma/src/chat.test.ts');
      });
    }

    test('a path built from a run-time value falls back to the readers of that kind of file in the workspace', () => {
      const files = {
        ...reading,
        'packages/gamma/src/other.css': '.b {}\n',
        'packages/gamma/src/computed.test.ts':
          'const name = process.env.STYLE ?? "";\nawait Bun.file(`${import.meta.dir}/${name}.css`).text();\n',
        'packages/alpha/src/computed.test.ts':
          'const name = process.env.STYLE ?? "";\nawait Bun.file(`${import.meta.dir}/${name}.css`).text();\n',
      };
      const { selected } = select(files, ['packages/gamma/src/other.css']);
      expect(selected('@scope/gamma')).toContain('packages/gamma/src/computed.test.ts');
      expect(selected('@scope/alpha')).not.toContain('packages/alpha/src/computed.test.ts');
    });
  });

  test('a workspace with no code, such as the shared TypeScript bases, selects the repository', () => {
    const configuration = workspace('@scope/typescript', 'configuration/typescript', {
      exports: { './base.json': './base.json' },
      testScripts: [],
    });
    const files = { ...baseFiles, 'configuration/typescript/base.json': '{}' };
    const { selection, mode } = select(
      files,
      ['configuration/typescript/base.json'],
      [...everyWorkspace, configuration],
    );
    expect(selection.repositoryRule).toContain('configuration/typescript/base.json');
    expect(mode('@scope/gamma')).toBe('full');
  });

  test('a snapshot selects the test it belongs to', () => {
    const files = {
      ...baseFiles,
      'packages/gamma/src/__snapshots__/gamma.test.ts.snap': 'exports[`a`] = 1;\n',
    };
    const { selected, mode } = select(files, [
      'packages/gamma/src/__snapshots__/gamma.test.ts.snap',
    ]);
    expect(selected('@scope/gamma')).toEqual(['packages/gamma/src/gamma.test.ts']);
    expect(mode('@scope/gamma')).toBe('full');
  });

  test('a code file nothing imports selects its workspace', () => {
    const files = { ...baseFiles, 'packages/gamma/scripts/orphan.ts': 'console.log(1);\n' };
    expect(select(files, ['packages/gamma/scripts/orphan.ts']).mode('@scope/gamma')).toBe('full');
  });

  test('an unattributed file outside every workspace selects the repository', () => {
    const files = { ...baseFiles, 'infrastructure/something.yml': 'a: 1\n' };
    const { selection } = select(files, ['infrastructure/something.yml']);
    expect(selection.repositoryRule).toContain('infrastructure/something.yml');
  });

  test('a changed file under .github/ that no test names selects nothing', () => {
    const files = { ...baseFiles, '.github/workflows/pr.yml': 'a: 1\n' };
    const { selection } = select(files, ['.github/workflows/pr.yml']);
    expect(selection.repositoryRule).toBeNull();
    expect(selection.workspaces.every((workspace) => workspace.mode === 'none')).toBe(true);
    expect(selection.affectedWorkspaces).toEqual([]);
  });

  test('a changed file under .github/ that a test names still selects that test', () => {
    const files = {
      ...baseFiles,
      '.github/workflows/pr.yml': 'a: 1\n',
      'packages/gamma/src/workflow.test.ts':
        "import { readFileSync } from 'node:fs';\nreadFileSync('.github/workflows/pr.yml');\n",
    };
    const { selection } = select(files, ['.github/workflows/pr.yml']);
    expect(selection.repositoryRule).toBeNull();
    const selected = selection.workspaces.flatMap((workspace) => [...workspace.tests.keys()]);
    expect(selected).toContain('packages/gamma/src/workflow.test.ts');
  });

  test('unattributed documentation reaches tests that scan the tree, not every test', () => {
    const files = {
      ...baseFiles,
      'documentation/guide.md': '# Guide\n',
      'packages/gamma/src/scanner.test.ts':
        "import { readdirSync } from 'node:fs';\nvoid readdirSync(import.meta.dir);\n",
    };
    const { selected, mode, selection } = select(files, ['documentation/guide.md']);
    expect(selection.repositoryRule).toBeNull();
    expect(selected('@scope/gamma')).toEqual(['packages/gamma/src/scanner.test.ts']);
    expect(mode('@scope/alpha')).toBe('none');
  });

  test('a test that reads the file system is selected by any change in its workspace', () => {
    const files = {
      ...baseFiles,
      'packages/gamma/src/scanner.test.ts':
        "import { Glob } from 'bun';\nvoid new Glob('**/*.ts');\n",
    };
    expect(select(files, ['packages/gamma/src/index.ts']).selected('@scope/gamma')).toContain(
      'packages/gamma/src/scanner.test.ts',
    );
    expect(select(files, ['packages/alpha/src/other.ts']).selected('@scope/gamma')).toEqual([]);
  });

  test('a test that imports a module by a run-time specifier depends on its workspace and dependencies', () => {
    const files = {
      ...baseFiles,
      'packages/beta/src/dynamic.test.ts':
        "const name = process.env.MODULE ?? '';\nawait import(name);\n",
    };
    expect(select(files, ['packages/alpha/src/other.ts']).selected('@scope/beta')).toContain(
      'packages/beta/src/dynamic.test.ts',
    );
    expect(select(files, ['packages/gamma/src/index.ts']).selected('@scope/beta')).not.toContain(
      'packages/beta/src/dynamic.test.ts',
    );
  });

  test('library source that imports by a run-time specifier does not select every importer', () => {
    // Library code loads modules on its callers' behalf, and the tests that call it name them.
    const files = {
      ...baseFiles,
      'packages/gamma/src/loader.ts': 'export const load = (name: string) => import(name);\n',
      'packages/gamma/src/uses-loader.test.ts': "import { load } from './loader.ts';\nvoid load;\n",
    };
    expect(select(files, ['packages/gamma/src/index.ts']).selected('@scope/gamma')).toEqual([
      'packages/gamma/src/gamma.test.ts',
    ]);
  });

  test('code that runs Bun.build depends on its workspace and dependencies', () => {
    const files = {
      ...baseFiles,
      'packages/beta/src/bundle.ts':
        'export const bundle = () => Bun.build({ entrypoints: [] });\n',
      'packages/beta/src/bundle.test.ts': "import { bundle } from './bundle.ts';\nvoid bundle;\n",
    };
    expect(select(files, ['packages/alpha/src/other.ts']).selected('@scope/beta')).toContain(
      'packages/beta/src/bundle.test.ts',
    );
  });

  test('a test that scans the workspaces is selected by any change', () => {
    const files = {
      ...baseFiles,
      'scripts/workspace-directories.ts': 'export const workspaceParentDirectories = [];\n',
      'scripts/contract.test.ts':
        "import { workspaceParentDirectories } from './workspace-directories.ts';\nvoid [workspaceParentDirectories, import.meta.dir];\n",
      'scripts/parameterized.test.ts':
        "import { workspaceParentDirectories } from './workspace-directories.ts';\nvoid workspaceParentDirectories;\n",
    };
    expect(select(files, ['packages/gamma/src/index.ts']).selected('corvidae')).toEqual([
      'scripts/contract.test.ts',
    ]);
  });

  test('a lane entrypoint selects its workspace, and a shared runner selects the repository', () => {
    const files = {
      ...baseFiles,
      'scripts/bun-test-junit.ts': 'export {};\n',
      'packages/gamma/scripts/check-coverage.ts': "import '../src/index.ts';\n",
    };
    const lanes = [
      rootWorkspace,
      alpha,
      beta,
      workspace('@scope/gamma', 'packages/gamma', {
        testScripts: ['bun ../../scripts/bun-test-junit.ts', 'bun scripts/check-coverage.ts'],
      }),
    ];
    const coverage = select(files, ['packages/gamma/scripts/check-coverage.ts'], lanes);
    expect(coverage.mode('@scope/gamma')).toBe('full');
    expect(coverage.mode('@scope/alpha')).toBe('none');

    const runner = select(
      files,
      ['scripts/bun-test-junit.ts'],
      [...lanes.slice(0, 3), lanes[3] as WorkspaceDescription],
    );
    expect(runner.selection.repositoryRule).toContain('scripts/bun-test-junit.ts');
    expect(runner.mode('@scope/alpha')).toBe('full');
  });

  test('library source a lane entrypoint imports does not turn the entrypoint into a fallback', () => {
    const files = {
      ...baseFiles,
      'packages/gamma/scripts/check-coverage.ts': "import '../src/index.ts';\n",
    };
    const lanes = [
      rootWorkspace,
      alpha,
      beta,
      workspace('@scope/gamma', 'packages/gamma', {
        testScripts: ['bun scripts/check-coverage.ts'],
      }),
    ];
    const result = select(files, ['packages/gamma/src/index.ts'], lanes);
    expect(result.selected('@scope/gamma')).toEqual(['packages/gamma/src/gamma.test.ts']);
  });
});

describe('selection modes and reporting', () => {
  test('a workspace whose every test file is reached is selected whole', () => {
    expect(select(baseFiles, ['packages/gamma/src/index.ts']).mode('@scope/gamma')).toBe('full');
  });

  test('a workspace with some tests reached is partial and with none is none', () => {
    const result = select(baseFiles, ['packages/alpha/src/extra.ts']);
    expect(result.mode('@scope/beta')).toBe('partial');
    expect(result.mode('@scope/alpha')).toBe('none');
  });

  test('excluding a test file narrows its workspace and keeps the others', () => {
    const { selection } = select(baseFiles, [
      'packages/gamma/src/index.ts',
      'packages/alpha/src/deep.ts',
    ]);
    const narrowed = excludeTests(selection, ['packages/gamma/src/gamma.test.ts']);
    const gamma = narrowed.workspaces.find((candidate) => candidate.name === '@scope/gamma');
    expect(gamma?.mode).toBe('none');
    const beta = narrowed.workspaces.find((candidate) => candidate.name === '@scope/beta');
    expect([...(beta?.tests.keys() ?? [])]).toContain('packages/beta/src/uses-alpha.test.ts');
    const both = select(baseFiles, ['packages/alpha/src/deep.ts', 'packages/alpha/src/other.ts']);
    const alphaOnly = excludeTests(both.selection, ['packages/alpha/src/deep.test.ts']);
    const alpha = alphaOnly.workspaces.find((candidate) => candidate.name === '@scope/alpha');
    expect(alpha?.tests.has('packages/alpha/src/deep.test.ts')).toBe(false);
    expect(alpha?.mode).toBe('partial');
    expect(excludeTests(selection, [])).toBe(selection);
  });

  test('explain says why each file was selected', () => {
    const { selection } = select(baseFiles, ['packages/alpha/src/deep.ts']);
    const text = explain(selection, ['packages/alpha/src/deep.ts']);
    expect(text).toContain(
      'packages/beta/src/uses-alpha.test.ts  [imports packages/alpha/src/index.ts <- packages/alpha/src/deep.ts]',
    );
    expect(text).toContain('package-level --affected would run');
  });

  test('the JSON explanation accounts for selected obligations and exclusions by path', () => {
    const selection = select(baseFiles, ['packages/alpha/src/deep.ts']).selection;
    const report = explainJson(selection, ['packages/alpha/src/deep.ts']);
    expect(report.changed).toEqual(['packages/alpha/src/deep.ts']);
    expect(report.obligations).toContainEqual(
      expect.objectContaining({ path: 'packages/alpha/src/deep.test.ts' }),
    );
    expect(report.exclusions).toContainEqual(
      expect.objectContaining({
        path: 'packages/gamma/src/gamma.test.ts',
        reason: expect.stringContaining('no static import'),
      }),
    );
  });

  test('the affected set is the changed workspaces and their dependents', () => {
    expect(select(baseFiles, ['packages/alpha/src/deep.ts']).selection.affectedWorkspaces).toEqual([
      '@scope/alpha',
      '@scope/beta',
    ]);
  });
});

describe('invocation plan and manifest', () => {
  function plan(files: Record<string, string>, changed: string[], isolated = false) {
    return planInvocations(select(files, changed).selection, { isolated });
  }

  test('a whole workspace runs its whole test lane, never the coverage gate', () => {
    const steps = plan(baseFiles, ['packages/gamma/src/index.ts']);
    expect(steps[0]).toMatchObject({
      tasks: ['test'],
      filters: ['--filter=@scope/gamma'],
      narrowed: false,
    });
    expect(steps.flatMap((step) => step.tasks)).not.toContain('test:gate');
  });

  test('a partial workspace runs the narrowed test lane, never the coverage lane', () => {
    const steps = plan(baseFiles, ['packages/alpha/src/extra.ts']);
    expect(steps[0]).toMatchObject({
      tasks: ['test'],
      filters: ['--filter=@scope/beta'],
      narrowed: true,
    });
    expect(steps.flatMap((step) => step.tasks)).not.toContain('test:gate');
    expect(steps.flatMap((step) => step.tasks)).not.toContain('test:coverage');
  });

  test('the quick tier runs no isolated lane', () => {
    const tasks = plan(baseFiles, ['packages/alpha/src/extra.ts']).flatMap((step) => step.tasks);
    expect(tasks).not.toContain('test:slow');
    expect(tasks).not.toContain('test:self:slow');
  });

  test('an edited isolated test enables isolation only without a lane override', () => {
    expect(shouldRunIsolatedTests(['packages/alpha/src/extra.ts'])).toBe(false);
    expect(shouldRunIsolatedTests(['packages/alpha/src/run.integration.test.ts'])).toBe(true);
    expect(shouldRunIsolatedTests(['scripts/tool.slow.test.ts'])).toBe(true);
    expect(shouldRunIsolatedTests(['scripts/tool.slow.test.ts'], false)).toBe(false);
    expect(shouldRunIsolatedTests(['packages/alpha/src/run.integration.test.ts'], false)).toBe(
      false,
    );
    expect(shouldRunIsolatedTests(['packages/alpha/src/extra.ts'], true)).toBe(true);
  });

  test('with the isolated lanes, they follow the fast lanes, serially', () => {
    const steps = plan(baseFiles, ['packages/alpha/src/extra.ts'], true);
    const slow = steps.filter((step) => step.tasks.includes('test:slow'));
    expect(slow.length).toBeGreaterThan(0);
    for (const step of slow) expect(step.extra).toEqual(['--concurrency=1']);
    expect(steps.indexOf(slow[0] as (typeof steps)[number])).toBeGreaterThan(0);
  });

  test('nothing reachable means nothing to run', () => {
    expect(plan(baseFiles, ['README.md'])).toEqual([]);
  });

  test('the root lanes run through the root filter and always narrowed', () => {
    const files = {
      ...baseFiles,
      'scripts/tool.ts': 'export const tool = 1;\n',
      'scripts/tool.test.ts': "import { tool } from './tool.ts';\nvoid tool;\n",
    };
    const steps = plan(files, ['scripts/tool.ts'], true);
    expect(steps).toContainEqual({
      tasks: ['test:self'],
      filters: ['--filter=//'],
      narrowed: true,
      extra: [],
    });
    expect(steps.some((step) => step.tasks.includes('test:self:slow'))).toBe(true);
  });

  test('the manifest lists each non-empty workspace relative to where its lane runs', () => {
    const { selection } = select(baseFiles, ['packages/alpha/src/deep.ts']);
    const manifest = buildManifest(selection);
    expect(manifest.workspaces['packages/alpha']).toEqual({
      mode: 'partial',
      files: ['src/deep.test.ts'],
    });
    expect(manifest.workspaces['packages/gamma']).toBeUndefined();
  });

  test('workspaces that run from the root share the root entry, relative to the root', () => {
    const browserFixtures = workspace('@scope/fixtures', 'scripts/fixtures', { testScripts: [] });
    const files = {
      ...baseFiles,
      'scripts/tool.ts': 'export const tool = 1;\n',
      'scripts/tool.test.ts': "import { tool } from './tool.ts';\nvoid tool;\n",
      'scripts/fixtures/package.json': '{}',
      'scripts/fixtures/scripts/a.test.ts': 'void 0;\n',
      'scripts/fixtures/scripts/b.test.ts': 'void 0;\n',
    };
    const { selection } = select(
      files,
      ['scripts/tool.ts', 'scripts/fixtures/scripts/a.test.ts'],
      [...everyWorkspace, browserFixtures],
    );
    expect(buildManifest(selection).workspaces['.']).toEqual({
      mode: 'partial',
      files: ['scripts/fixtures/scripts/a.test.ts', 'scripts/tool.test.ts'],
    });
  });

  test('fixture tests reach their root fast lane while Examples retains isolated ownership', () => {
    const examples = workspace('@scope/examples', 'components/examples');
    const fixture = 'components/examples/browser/fixture-support';
    const fixtureScript = `${fixture}/scripts/check.test.ts`;
    const fixtureSource = `${fixture}/src/inventory.test.ts`;
    const fixtureTop = `${fixture}/environment.test.ts`;
    const isolated = `${fixture}/scripts/check.integration.test.ts`;
    const curated = `${fixture}/fixtures/curated-highlighter/artifacts.test.ts`;
    const ordinary = 'components/examples/src/example.test.ts';
    const rootTest = 'scripts/root.test.ts';
    const rootIsolated = 'scripts/root.integration.test.ts';
    const unrelated = `${fixture}/scripts/unrelated.test.ts`;
    const files = {
      ...baseFiles,
      'components/examples/package.json': '{}',
      [fixtureScript]: 'void 0;',
      [fixtureSource]: 'void 0;',
      [fixtureTop]: 'void 0;',
      [isolated]: 'void 0;',
      [curated]: 'void 0;',
      [ordinary]: 'void 0;',
      [rootTest]: 'void 0;',
      [rootIsolated]: 'void 0;',
      [unrelated]: 'void 0;',
    };
    const packageManifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    const fixtureCommand = packageManifest.scripts['test:browser-fixtures']!;
    const fixtureArguments = fixtureCommand
      .split('--report-name=browser-fixtures ')[1]!
      .split(' && ')[0]!
      .replaceAll("'", '')
      .split(' ');
    const run = (changed: string[]) => {
      const selection = select(files, changed, [...everyWorkspace, examples]).selection;
      const manifest = buildManifest(selection);
      const rootFiles = manifest.workspaces['.']?.files ?? [];
      const admitted = narrowBunTestArguments(fixtureArguments, rootFiles, root) ?? [];
      const steps = planInvocations(selection, { isolated: true });
      return { manifest, admitted, steps };
    };
    const only = run([fixtureScript, fixtureSource, fixtureTop]);
    expect(only.steps.some((step) => step.tasks.includes('test:browser-fixtures'))).toBe(true);
    expect(only.admitted).toContain(`./${fixtureScript}`);
    expect(only.admitted).not.toContain(`./${fixtureSource}`);
    const exampleFiles = only.manifest.workspaces['components/examples']!.files;
    expect(
      narrowBunTestArguments(['src'], exampleFiles, join(root, 'components/examples')),
    ).toContain('./browser/fixture-support/src/inventory.test.ts');
    expect(only.admitted).toContain(`./${fixtureTop}`);
    expect(only.admitted).not.toContain(`./${unrelated}`);
    expect(
      run([fixtureSource]).steps.some((step) => step.tasks.includes('test:browser-fixtures')),
    ).toBe(false);
    expect(run([isolated]).steps.some((step) => step.tasks.includes('test:browser-fixtures'))).toBe(
      false,
    );
    const mixed = run([fixtureScript, ordinary, rootTest, isolated, rootIsolated]);
    expect(mixed.admitted).toContain(`./${fixtureScript}`);
    expect(mixed.admitted).not.toContain(`./${isolated}`);
    expect(mixed.manifest.workspaces['components/examples']?.files).toContain(
      'src/example.test.ts',
    );
    expect(mixed.manifest.workspaces['components/examples']?.files).toContain(
      'browser/fixture-support/scripts/check.integration.test.ts',
    );
    expect(mixed.steps.some((step) => step.tasks.includes('test:self'))).toBe(true);
    expect(mixed.steps.some((step) => step.tasks.includes('test:self:slow'))).toBe(true);
    expect(mixed.manifest.workspaces['.']?.files).toContain(rootIsolated);
    expect(mixed.steps.some((step) => step.tasks.includes('test:slow'))).toBe(true);
    const full = run(['package.json']);
    expect(full.admitted).toContain(`./${fixtureScript}`);
    expect(full.admitted).not.toContain(`./${fixtureSource}`);
    expect(full.admitted).toContain(`./${fixtureTop}`);
    expect(full.admitted).not.toContain(`./${curated}`);
    expect(full.admitted).not.toContain(`./${isolated}`);
  });
});

describe('narrowing `bun test` arguments', () => {
  const lane = [
    '--conditions',
    'browser',
    '--parallel=4',
    '--path-ignore-patterns=**/*.slow.test.ts',
    'src',
    'scripts',
  ];

  test('separates flags, their values, and the positional roots', () => {
    expect(splitBunTestArguments(lane)).toEqual({
      flags: [
        '--conditions',
        'browser',
        '--parallel=4',
        '--path-ignore-patterns=**/*.slow.test.ts',
      ],
      roots: ['src', 'scripts'],
      ignorePatterns: ['**/*.slow.test.ts'],
      configuration: null,
    });
  });

  test('keeps every flag and replaces the roots with the selected files they admit', () => {
    const narrowed = narrowBunTestArguments(
      lane,
      ['src/a.test.ts', 'scripts/b.test.ts', 'tests/c.test.ts', 'src/slow.slow.test.ts'],
      root,
    );
    expect(narrowed).toEqual([
      '--conditions',
      'browser',
      '--parallel=4',
      '--path-ignore-patterns=**/*.slow.test.ts',
      './src/a.test.ts',
      './scripts/b.test.ts',
    ]);
  });

  test('never widens: files outside the lane roots are dropped, and none left means nothing to run', () => {
    expect(narrowBunTestArguments(['src/host'], ['src/ui/a.test.ts'], root)).toBeNull();
    expect(narrowBunTestArguments(['src'], [], root)).toBeNull();
  });

  test('a lane with no roots admits every selected file', () => {
    expect(narrowBunTestArguments(['--parallel=4'], ['a.test.ts'], root)).toEqual([
      '--parallel=4',
      './a.test.ts',
    ]);
  });

  test('the slow lane filter admits only slow files', () => {
    expect(
      narrowBunTestArguments(['.slow.test.ts'], ['a.test.ts', 'b.slow.test.ts'], root),
    ).toEqual(['./b.slow.test.ts']);
  });

  test('Interborough remote conformance is discovered by its slow lane', async () => {
    const directory = join(root, 'applications/interborough');
    const file = 'src/host/remote-persistence-conformance.slow.test.ts';
    expect(existsSync(join(directory, file))).toBe(true);
    const manifest = (await Bun.file(join(directory, 'package.json')).json()) as {
      scripts: Record<string, string>;
    };
    // The lane runs twice: host and scripts files plainly, then UI files under the UI config. The
    // host run ignores only the UI directories, so this `src/host` file stays in it.
    const [hostRun] = manifest.scripts['test:slow']!.split(' && ');
    expect(hostRun).toStartWith('bun ../../scripts/bun-test-selected.ts ');
    expect(hostRun).not.toContain("'src/host/**'");
    expect(
      narrowBunTestArguments(['.slow.test.ts', '.integration.test.ts'], [file], directory),
    ).toEqual([`./${file}`]);
  });

  test('a whole-workspace selection leaves the arguments as they are', () => {
    expect(narrowBunTestArguments(['src'], 'all', root)).toEqual(['src']);
  });

  test('./ roots match by path prefix and bare roots by substring', () => {
    expect(rootAdmits('./src/host', 'src/host/a.test.ts')).toBe(true);
    expect(rootAdmits('./src/host', 'src/hosts/a.test.ts')).toBe(false);
    expect(rootAdmits('src', 'nested/src/a.test.ts')).toBe(true);
  });
});

describe('the repository itself', () => {
  const workspaces = discoverWorkspaces(root);

  test('discovers the root and every workspace with the lane scripts that pick test files', () => {
    expect(workspaces.find((entry) => entry.directory === '')).toBeDefined();
    const weft = workspaces.find((entry) => entry.name === '@lostgradient/weft');
    expect(weft?.directory).toBe('packages/weft');
    expect(weft?.exports?.['.']).toBe('./src/index.ts');
    expect(weft?.preloads).toContain('packages/weft/tests/test-preload.ts');
    expect(weft?.testScripts.some((script) => script.includes('bun-test-junit.ts'))).toBe(true);
  });

  test('every computed-path rule names tests and a workspace that exist', () => {
    const directories = new Set(workspaces.map((entry) => entry.directory));
    for (const rule of computedPathRules) {
      expect(directories.has(rule.workspace), rule.workspace).toBe(true);
      for (const entry of rule.changed)
        expect(
          typeof entry === 'string'
            ? existsSync(join(root, entry))
            : [...new Bun.Glob('{packages,components}/*/src/**/*').scanSync({ cwd: root })].some(
                (path) => entry.test(path),
              ),
          String(entry),
        ).toBe(true);
      for (const test of rule.tests) {
        // A pattern is read against every test file of the rule's workspace source.
        const matched =
          typeof test === 'string'
            ? existsSync(join(root, test))
              ? [test]
              : []
            : [
                ...new Bun.Glob(`${rule.workspace}/src/**/*.test.ts`).scanSync({ cwd: root }),
              ].filter((path) => test.test(path));
        expect(matched.length, `${test}`).toBeGreaterThan(0);
        for (const spec of rule.specs ?? []) expect(existsSync(join(root, spec)), spec).toBe(true);
        for (const path of matched) {
          expect(path.endsWith('.test.ts'), path).toBe(true);
          expect(owningWorkspace(path, workspaces).directory, path).toBe(rule.workspace);
        }
      }
    }
  });

  test('every lane script splits into roots that exist, so narrowing keeps each lane in scope', () => {
    for (const entry of workspaces) {
      for (const script of entry.testScripts) {
        for (const command of script.split('&&')) {
          if (!/bun-test-(?:junit|selected)\.ts/.test(command)) continue;
          const tokens = command
            .trim()
            .split(/\s+/)
            .filter((token) => !token.includes('*') && !token.includes('='));
          const wrapperIndex = tokens.findIndex((token) =>
            /bun-test-(?:junit|selected)\.ts$/.test(token),
          );
          const { roots } = splitBunTestArguments(tokens.slice(wrapperIndex + 1));
          for (const lane of roots) {
            if (
              lane.startsWith('--') ||
              lane === '.slow.test.ts' ||
              lane === '.integration.test.ts'
            )
              continue;
            expect(existsSync(join(root, entry.directory, lane)), `${entry.name}: ${lane}`).toBe(
              true,
            );
          }
        }
      }
    }
  });
});

test('a selection with a repository rule runs every workspace whole', () => {
  const files = { ...baseFiles, 'turbo.json': '{}' };
  const { selection } = select(files, ['turbo.json']);
  const typed: Selection = selection;
  expect(
    typed.workspaces.filter((entry) => entry.total > 0).every((entry) => entry.mode === 'full'),
  ).toBe(true);
});

describe('the manifest hand-off', () => {
  function withTemporaryRoot(body: (directory: string) => void) {
    const directory = mkdtempSync(join(tmpdir(), 'affected-tests-manifest-'));
    try {
      body(directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  test('no variable means no selection is in force', () => {
    expect(selectedFilesFor({}, 'packages/alpha')).toBeNull();
    expect(selectedFilesFor({ [SELECTION_VARIABLE]: '' }, 'packages/alpha')).toBeNull();
  });

  test('a runner reads its own workspace from the manifest the digest names', () => {
    withTemporaryRoot((directory) => {
      const { selection } = select(baseFiles, ['packages/alpha/src/extra.ts']);
      const digest = writeManifest(buildManifest(selection), directory);
      const environment = { [SELECTION_VARIABLE]: digest };
      expect(selectedFilesFor(environment, 'packages/beta', directory)).toEqual([
        'src/uses-extra.test.ts',
      ]);
      // A workspace the manifest omits has nothing selected, never everything.
      expect(selectedFilesFor(environment, 'packages/gamma', directory)).toEqual([]);
    });
  });

  test('a workspace selected whole reads as all', () => {
    withTemporaryRoot((directory) => {
      const { selection } = select(baseFiles, ['packages/gamma/src/index.ts']);
      const digest = writeManifest(buildManifest(selection), directory);
      expect(selectedFilesFor({ [SELECTION_VARIABLE]: digest }, 'packages/gamma', directory)).toBe(
        'all',
      );
    });
  });

  test('a digest with no manifest, or a manifest changed after it was written, fails loudly', () => {
    withTemporaryRoot((directory) => {
      expect(() => readManifest('0123456789abcdef', directory)).toThrow('names no manifest');
      const digest = writeManifest({ version: 1, workspaces: {} }, directory);
      writeFileSync(
        join(manifestDirectory(directory), `${digest}.json`),
        '{"version":1,"workspaces":{"x":{"mode":"full","files":[]}}}\n',
      );
      expect(() => readManifest(digest, directory)).toThrow('does not match its digest');
    });
  });

  test('different selections have different digests, so cache keys differ', () => {
    withTemporaryRoot((directory) => {
      const first = select(baseFiles, ['packages/alpha/src/extra.ts']).selection;
      const second = select(baseFiles, ['packages/alpha/src/deep.ts']).selection;
      expect(writeManifest(buildManifest(first), directory)).not.toBe(
        writeManifest(buildManifest(second), directory),
      );
      expect(writeManifest(buildManifest(first), directory)).toBe(
        writeManifest(buildManifest(first), directory),
      );
    });
  });
});
