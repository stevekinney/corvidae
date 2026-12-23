import { describe, expect, it } from 'bun:test';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BUILD_PIPELINE_MODULE_NAMES,
  PROCESS_OWNING_MODULE_NAMES,
  createTestProcessPlan,
  discoverTestFiles,
  requiresFreshProcess,
  selectLaneFiles,
  type PlaygroundTestFile,
} from './run-tests.ts';

function testFile(path: string, source = ''): PlaygroundTestFile {
  return { path, source };
}

describe('playground test process isolation', () => {
  it.each([
    ['src/component-page.test.ts', ''],
    ['src/playground-server.test.ts', "import { handleRequest } from './playground-server.ts';"],
    ['scripts/static-export.test.ts', "import { runStaticExport } from './static-export.ts';"],
    [
      'src/native-documents.test.ts',
      "import { createNativeDocuments } from './native-documents.ts';",
    ],
    [
      'src/documentation-styles.test.ts',
      "import { buildDocumentationStylesheet } from './documentation-styles.ts';",
    ],
    ['src/direct-build.test.ts', 'await Bun.build(options);'],
    ['src/example-updates.test.ts', "import { createExampleUpdates } from './example-updates.ts';"],
    [
      'src/analyzer.test.ts',
      "import { analyzeSharedComponent } from '@lostgradient/component-tooling/scripts/lib/shared-component-analysis.ts';",
    ],
    [
      'src/late-analyzer.test.ts',
      "const analyzer = await import('@lostgradient/component-tooling/scripts/lib/shared-component-analysis.ts');",
    ],
    ['src/gallery.test.ts', 'await import(exampleFilePath(component, scenario));'],
    ['src/matrix.test.ts', 'await import(definition.filePath);'],
    ['scripts/spawns.test.ts', "const child = Bun.spawn(['true']);"],
    ['scripts/spawns-sync.test.ts', "Bun.spawnSync(['git', 'status']);"],
    [
      'scripts/gate-lifecycle.test.ts',
      "import { ProcessOwner } from './static-playground-processes.ts';",
    ],
    [
      'scripts/gate.test.ts',
      "import { runStaticPlaygroundGate } from './check-static-playground.ts';",
    ],
    ['src/dynamic-server.test.ts', "const server = await import('./playground-server.ts');"],
    ['src/side-effect-server.test.ts', "import './playground-server.ts';"],
  ])('isolates %s in a fresh process', (path, source) => {
    expect(requiresFreshProcess(testFile(path, source))).toBeTrue();
  });

  it('keeps tests without mounts or builds in the shared process', () => {
    expect(requiresFreshProcess(testFile('src/prepared-component-facts.test.ts'))).toBeFalse();
    expect(
      requiresFreshProcess(
        testFile(
          'src/example-facades.test.ts',
          "import { exampleImports } from './example-facades.ts';",
        ),
      ),
    ).toBeFalse();
  });

  it('ignores build syntax inside strings and comments', () => {
    expect(
      requiresFreshProcess(
        testFile(
          'src/classifier.test.ts',
          `
            const importFixture = "import './playground-server.ts'";
            const buildFixture = 'await Bun.build(options)';
            // import './static-export.ts';
          `,
        ),
      ),
    ).toBeFalse();
  });

  it('places every state-sensitive test in its own process', () => {
    expect(
      createTestProcessPlan([
        testFile(
          'src/playground-server.test.ts',
          "import { handleRequest } from './playground-server.ts';",
        ),
        testFile('src/prepared-component-facts.test.ts'),
        testFile(
          'scripts/static-export.test.ts',
          "import { runStaticExport } from './static-export.ts';",
        ),
        testFile('src/discover.test.ts'),
      ]),
    ).toEqual([
      ['src/discover.test.ts', 'src/prepared-component-facts.test.ts'],
      ['scripts/static-export.test.ts'],
      ['src/playground-server.test.ts'],
    ]);
  });

  it('lists every playground module that calls Bun.build, so a test importing one is isolated', async () => {
    // `fileURLToPath`, not `new URL(...).pathname`, which is a broken `/C:/...` on Windows.
    const playgroundRoot = fileURLToPath(new URL('..', import.meta.url));
    const callers: string[] = [];
    for (const directory of ['scripts', 'src']) {
      const glob = new Bun.Glob('**/*.ts');
      for await (const relativePath of glob.scan({ cwd: join(playgroundRoot, directory) })) {
        if (relativePath.endsWith('.test.ts') || relativePath === 'run-tests.ts') continue;
        const source = await Bun.file(join(playgroundRoot, directory, relativePath)).text();
        if (/\bBun\.build\(/.test(source)) callers.push(basename(relativePath));
      }
    }

    expect(callers.length).toBeGreaterThan(0);
    const listed: readonly string[] = BUILD_PIPELINE_MODULE_NAMES;
    expect(callers.filter((moduleName) => !listed.includes(moduleName)).toSorted()).toEqual([]);
  });

  it('discovers the stand-in lifecycle cases but never the real-Chromium check', async () => {
    const testFiles = await discoverTestFiles();
    const paths = testFiles.map((testFile) => testFile.path);

    expect(paths).toContain('scripts/static-playground-lifecycle.integration.test.ts');
    expect(paths).toContain('scripts/check-static-playground.integration.test.ts');
    expect(
      await Bun.file(
        join(import.meta.dirname, 'static-playground-browser-lifecycle.check.ts'),
      ).exists(),
    ).toBe(true);
    expect(paths.filter((path) => !path.endsWith('.test.ts'))).toEqual([]);
    expect(paths.filter((path) => path.includes('browser-lifecycle'))).toEqual([]);
  });

  it('isolates every test that spawns processes or imports a process-owning module', async () => {
    const testFiles = await discoverTestFiles();
    // This file names those calls and modules only inside string fixtures, which the AST
    // classifier correctly ignores; the text match here would not.
    const spawning = testFiles.filter(
      (testFile) =>
        testFile.path !== 'scripts/run-tests.test.ts' &&
        (/\bBun\.spawn(?:Sync)?\(/.test(testFile.source) ||
          PROCESS_OWNING_MODULE_NAMES.some((moduleName) => testFile.source.includes(moduleName))),
    );

    expect(spawning.map((testFile) => testFile.path)).toContain(
      'scripts/static-playground-lifecycle.integration.test.ts',
    );
    expect(
      spawning.filter((testFile) => !requiresFreshProcess(testFile)).map((t) => t.path),
    ).toEqual([]);
  });
});

describe('playground test lanes', () => {
  const files = [
    testFile('src/prepared-component-facts.test.ts'),
    testFile('src/discover-real-sources.slow.test.ts'),
    testFile('scripts/run-tests.test.ts'),
  ];

  it('keeps slow files out of the fast lane', () => {
    expect(selectLaneFiles(files, 'fast').map(({ path }) => path)).toEqual([
      'src/prepared-component-facts.test.ts',
      'scripts/run-tests.test.ts',
    ]);
  });

  it('runs only slow files in the slow lane', () => {
    expect(selectLaneFiles(files, 'slow').map(({ path }) => path)).toEqual([
      'src/discover-real-sources.slow.test.ts',
    ]);
  });
  it('puts integration files in the slow lane and keeps them out of the fast lane', () => {
    const withIntegration = [...files, testFile('src/server.integration.test.ts')];
    expect(selectLaneFiles(withIntegration, 'fast').map(({ path }) => path)).not.toContain(
      'src/server.integration.test.ts',
    );
    expect(selectLaneFiles(withIntegration, 'slow').map(({ path }) => path)).toEqual([
      'src/discover-real-sources.slow.test.ts',
      'src/server.integration.test.ts',
    ]);
  });
});
