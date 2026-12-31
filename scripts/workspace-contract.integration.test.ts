import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { lstat, mkdtemp, readdir, readlink, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import ts from 'typescript';

import { TOKENS_GENERATED_OUTPUTS } from '../components/tokens/scripts/tokens/generated-outputs.ts';
import { runWithHangGuard } from '../testing/testing/src/hang-guard.ts';
import { isTestFile } from './affected-tests-graph.ts';
import { type PluginManifest, pluginDependencyViolations } from './plugin-dependency-rules.ts';
import {
  directoryGlob,
  verificationWorkspaceDirectories,
  workspaceChildDirectoryNames,
  workspaceParentDirectories,
} from './workspace-directories.ts';
import { isMetadataExport, sourceExportViolations } from './workspace-exports';

const root = join(import.meta.dir, '..');
/**
 * Cinder's family workspaces (COR-2087): core's `workspace:` dependencies beside it in
 * `components/` that hold components. The extraction script writes them, so the test reads them
 * from core's manifest rather than keeping a list.
 */
const cinderFamilies = Object.keys(
  (
    JSON.parse(readFileSync(join(root, 'components/core/package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    }
  ).dependencies ?? {},
)
  .filter((name) => name.startsWith('@lostgradient/'))
  .map((name) => name.slice('@lostgradient/'.length))
  .filter(
    (name) =>
      !['foundation', 'tokens'].includes(name) &&
      existsSync(join(root, 'components', name, 'src/components')),
  );
const componentLibraries = [
  'core',
  'chat',
  'editor',
  'terminal',
  'execution-controls',
  ...cinderFamilies,
];

/**
 * A Cinder family with no fast-lane test file, which therefore has no `test` script: `bun test`
 * fails when it finds no test, so the extraction writes only the lanes a family has tests for.
 */
function isFamilyWithoutFastTests(directory: string): boolean {
  const [parent, name] = directory.split('/');
  if (parent !== 'components' || !cinderFamilies.includes(name ?? '')) return false;
  for (const path of new Bun.Glob('src/**/*.test.ts').scanSync({ cwd: join(root, directory) })) {
    if (!/\.(?:slow|integration)\.test\.ts$/.test(path)) return false;
  }
  return true;
}

function isIsolatedOnlyTestingWorkspace(
  directory: string,
  paths: readonly string[],
  slowScript: string,
): boolean {
  if (!directory.startsWith('testing/')) return false;
  const isolatedSuffixes = ['.slow.test.ts', '.integration.test.ts'];
  const testFiles = paths.filter(isTestFile);
  // This runner passes each positional suffix to Bun. Reject other arguments rather than
  // mistaking an ignore pattern or a flag value for a positive selection.
  if (
    !/^(?:[A-Z_][A-Z_0-9]*=\S+\s+)*bun\s+\.\.\/\.\.\/scripts\/bun-test-selected\.ts(?:\s+\.(?:slow|integration)\.test\.ts)+\s*$/.test(
      slowScript,
    )
  )
    return false;
  const selections = slowScript.trim().split(/\s+/);
  return (
    testFiles.length > 0 &&
    testFiles.every((path) => isolatedSuffixes.some((suffix) => path.endsWith(suffix))) &&
    isolatedSuffixes.every(
      (suffix) => !testFiles.some((path) => path.endsWith(suffix)) || selections.includes(suffix),
    )
  );
}

function testingWorkspaceTestFiles(directory: string): string[] {
  const skipped = new Set([
    'node_modules',
    'build',
    'dist',
    'artifacts',
    'coverage',
    'playwright-report',
    'test-results',
    'test-output',
  ]);
  const files: string[] = [];
  function visit(path: string): void {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      if (entry.isDirectory() && !entry.name.startsWith('.') && !skipped.has(entry.name)) {
        visit(child);
      } else if (entry.isFile()) {
        files.push(child);
      }
    }
  }
  visit(join(root, directory));
  return files;
}

test('only testing workspaces with exclusively wired isolated tests omit the fast lane', () => {
  const isolated = ['src/example.integration.test.ts'];
  const lane = 'bun ../../scripts/bun-test-selected.ts .integration.test.ts';
  expect(isIsolatedOnlyTestingWorkspace('testing/example', isolated, lane)).toBe(true);
  expect(
    isIsolatedOnlyTestingWorkspace(
      'testing/example',
      isolated,
      'bun ./missing/bun-test-selected.ts .integration.test.ts',
    ),
  ).toBe(false);
  expect(
    isIsolatedOnlyTestingWorkspace('testing/example', [...isolated, 'src/fast.spec.ts'], lane),
  ).toBe(false);
  expect(
    isIsolatedOnlyTestingWorkspace('testing/example', [...isolated, 'src/fast.test.mts'], lane),
  ).toBe(false);
  expect(
    isIsolatedOnlyTestingWorkspace(
      'testing/example',
      isolated,
      `${lane} --path-ignore-patterns=**/*.integration.test.ts`,
    ),
  ).toBe(false);
  expect(
    isIsolatedOnlyTestingWorkspace(
      'testing/example',
      isolated,
      'bun ../../scripts/bun-test-selected.ts --test-name-pattern .integration.test.ts',
    ),
  ).toBe(false);
  expect(isIsolatedOnlyTestingWorkspace('testing/example', isolated, '')).toBe(false);
  expect(isIsolatedOnlyTestingWorkspace('testing/example', [], lane)).toBe(false);
  expect(isIsolatedOnlyTestingWorkspace('packages/example', isolated, lane)).toBe(false);
});
// Foundation and Tokens emit declarations for shared subpaths but keep source root entries.
const componentDirectoryLibraries = [...componentLibraries, 'tokens', 'foundation', 'examples'];
const verificationLibraries = ['testing', 'evaluation', 'workerd'];
function checksSourcesAfterReferenceBuild(
  command: string,
  sourceConfigurations: readonly string[] = ['tsconfig.json'],
): boolean {
  const [build, ...checks] = command.split(' && ');
  const checkedConfigurations = new Set(
    checks.map(
      (check) => /^svelte-check\b.*\s--tsconfig (?:\.\/)?([^\s]+)(?:\s|$)/.exec(check)?.[1],
    ),
  );
  return (
    /^tsc -b (?:\.\/)?tsconfig\.references\.json$/.test(build ?? '') &&
    sourceConfigurations.every((configuration) => checkedConfigurations.has(configuration))
  );
}
const interboroughSourceConfigurations = [
  'tsconfig.browser.json',
  'tsconfig.browser-tests.json',
  'src/host/server-integration/tsconfig.json',
] as const;
const libraries = [
  'backchannel',
  'backchannel-mcp',
  'bureau',
  'interborough-plugin',
  'operative',
  'operative-anthropic',
  'operative-gemini',
  'operative-openai',
  'operative-openrouter',
  'operative-typesafe',
  'armorer',
  'conversationalist',
  'memory',
  'cryptography',
  'evaluation',
  'lifecycle',
  'bungalow',
  'weft',
  'core',
  'tokens',
  'foundation',
  'examples',
  'chat',
  'editor',
  'markdown',
  'testing',
  'workerd',
  'terminal',
  'terminal-prompt',
  'ventriloquist',
  'execution-controls',
  'worker-host',
  'web-push',
  ...cinderFamilies,
];

/**
 * COR-1284: every workspace's manifest `name` equals its public name — `@lostgradient/<name>` for
 * every workspace except `armorer` and `conversationalist`, which publish unscoped and so carry
 * their bare directory name instead. This is the single source of truth the tests below share,
 * rather than each re-deriving the rule (and the exceptions) from a scope-prefix check.
 */
const unscopedWorkspaceNames = new Set(['armorer', 'conversationalist']);
function publicWorkspaceName(directoryName: string): string {
  if (directoryName === 'workerd') return '@lostgradient/workerd-testing';
  // `components/core` keeps the package name `@lostgradient/cinder` (COR-2082).
  if (directoryName === 'core') return '@lostgradient/cinder';
  return unscopedWorkspaceNames.has(directoryName)
    ? directoryName
    : `@lostgradient/${directoryName}`;
}

/** The complete, exact set of current workspace names, per the COR-1284 ruling. */
const expectedWorkspaceNames = new Set([
  '@lostgradient/api-key-settings',
  '@lostgradient/connected-apps',
  '@lostgradient/backchannel',
  '@lostgradient/backchannel-armorer',
  '@lostgradient/backchannel-mcp',
  '@lostgradient/backchannel-svelte',
  '@lostgradient/weft',
  '@lostgradient/velveteen',
  '@lostgradient/cinder',
  '@lostgradient/tokens',
  '@lostgradient/foundation',
  '@lostgradient/examples',
  '@lostgradient/chat',
  '@lostgradient/editor',
  '@lostgradient/markdown',
  '@lostgradient/operative',
  '@lostgradient/operative-anthropic',
  '@lostgradient/operative-claude',
  '@lostgradient/operative-codex',
  '@lostgradient/operative-copilot',
  '@lostgradient/operative-gemini',
  '@lostgradient/operative-openai',
  '@lostgradient/operative-openrouter',
  '@lostgradient/operative-typesafe',
  '@lostgradient/hoard',
  '@lostgradient/cryptography',
  '@lostgradient/web-push',
  '@lostgradient/billing',
  '@lostgradient/credentials',
  '@lostgradient/chatgpt-sign-in',
  '@lostgradient/evaluation',
  '@lostgradient/lifecycle',
  '@lostgradient/model-connections',
  '@lostgradient/execution-controls',
  '@lostgradient/host-eligibility',
  '@lostgradient/bungalow',
  '@lostgradient/bureau',
  '@lostgradient/bureau-sdk',
  '@lostgradient/interborough-plugin',
  '@lostgradient/plugin-anthropic',
  '@lostgradient/plugin-demo',
  '@lostgradient/plugin-gemini',
  '@lostgradient/plugin-github',
  '@lostgradient/plugin-guardrails',
  '@lostgradient/plugin-inspectors',
  '@lostgradient/plugin-ollama',
  '@lostgradient/plugin-openai',
  '@lostgradient/plugin-openrouter',
  '@lostgradient/plugin-typesafe',
  '@lostgradient/plugin-voyage',
  '@lostgradient/plugin-workspace',
  '@lostgradient/memory',
  '@lostgradient/mcp',
  '@lostgradient/node-host',
  '@lostgradient/process-lease',
  '@lostgradient/personal-worker',
  '@lostgradient/worker-host',
  '@lostgradient/codex-app-server',
  '@lostgradient/storage',
  '@lostgradient/storage-bun-sqlite',
  '@lostgradient/storage-cloudflare',
  '@lostgradient/storage-d1',
  '@lostgradient/storage-indexeddb',
  '@lostgradient/storage-lmdb',
  '@lostgradient/storage-neon',
  '@lostgradient/storage-node-sqlite',
  '@lostgradient/storage-postgres',
  '@lostgradient/storage-turso',
  '@lostgradient/storage-web-extension',
  '@lostgradient/testing',
  '@lostgradient/weft-cloudflare-testing',
  '@lostgradient/weft-postgres-testing',
  '@lostgradient/workerd-testing',
  '@lostgradient/typescript',
  '@lostgradient/component-tooling',
  '@lostgradient/interborough',
  '@lostgradient/playground',
  '@lostgradient/terminal',
  '@lostgradient/terminal-example',
  '@lostgradient/terminal-prompt',
  '@lostgradient/terminal-testing',
  '@lostgradient/ventriloquist',
  'armorer',
  'conversationalist',
  ...cinderFamilies.map((name) => `@lostgradient/${name}`),
]);

type Manifest = {
  name: string;
  private?: boolean;
  type?: string;
  exports?: Record<string, unknown>;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  catalog?: Record<string, string>;
  catalogs?: Record<string, Record<string, string>>;
  workspaces?: string[];
  publishConfig?: unknown;
  main?: string;
  module?: string;
  types?: string;
  bin?: Record<string, string>;
};

async function readManifest(path: string): Promise<Manifest> {
  return Bun.file(join(root, path, 'package.json')).json();
}

async function libraryApplicationConfigurations(): Promise<string[]> {
  const libraries = workspaceParentDirectories.filter(
    (directory) => !['applications', 'configuration'].includes(directory),
  );
  const configurations = new Bun.Glob(
    `${directoryGlob(libraries)}/*/**/{vite,svelte}.config.{ts,js,mts,mjs,cts,cjs}`,
  );
  const files = await runWithHangGuard(
    ['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...libraries],
    { cwd: root },
  );
  expect(files.exitCode).toBe(0);
  return files.stdout
    .toString()
    .split('\0')
    .filter((path) => configurations.match(path));
}

async function workspaceManifests(): Promise<Map<string, Manifest>> {
  const manifests = new Map<string, Manifest>();
  for (const directory of workspaceParentDirectories) {
    for (const name of workspaceChildDirectoryNames(root, directory)) {
      const path = join(directory, name);
      if (await Bun.file(join(root, path, 'package.json')).exists()) {
        const manifest = await readManifest(path);
        expect(manifests.has(manifest.name), `Duplicate workspace ${manifest.name}`).toBe(false);
        manifests.set(manifest.name, manifest);
      }
    }
  }
  return manifests;
}

/**
 * Lists the untracked files git would version in a fixture with every workspace layout and a
 * personal excludes file. `git init` and `git ls-files` run here at module scope, off Bun's
 * five-second per-test clock; the test below asserts on the settled results.
 */
async function listVersionedFixtureSource() {
  const directory = await mkdtemp(join(tmpdir(), 'corvidae-source-ignores-'));
  try {
    await Bun.write(join(directory, '.gitignore'), Bun.file(join(root, '.gitignore')));
    const personalIgnore = join(directory, 'personal-ignore');
    await Bun.write(personalIgnore, 'Icon?\n');
    for (const workspace of ['applications/example', 'components/example', 'packages/example']) {
      for (const path of [
        'src/components/icons/index.ts',
        'src/components/icons/index.test.ts',
        'src/components/icons/.env.local',
        'src/components/icons/private.pem',
        'src/node_modules/dependency/index.ts',
        'build/index.js',
        'coverage/index.html',
      ]) {
        await Bun.write(join(directory, workspace, path), '');
      }
    }
    const initialized = await runWithHangGuard(['git', 'init', '--quiet'], { cwd: directory });
    const listed = await runWithHangGuard(
      [
        'git',
        '-c',
        'core.ignoreCase=true',
        '-c',
        `core.excludesFile=${personalIgnore}`,
        'ls-files',
        '--others',
        '--exclude-standard',
      ],
      { cwd: directory },
    );
    return { initialized, listed };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
const versionedFixtureSource = await listVersionedFixtureSource();
const libraryConfigurations = await libraryApplicationConfigurations();

describe('internal workspace architecture', () => {
  test('reference-only builds must be followed by the full Svelte source check', () => {
    expect(checksSourcesAfterReferenceBuild('tsc -b tsconfig.references.json')).toBe(false);
    expect(
      checksSourcesAfterReferenceBuild(
        'tsc -b tsconfig.references.json && svelte-check --tsconfig ./tsconfig.browser.json',
      ),
    ).toBe(false);
    expect(
      checksSourcesAfterReferenceBuild(
        'tsc -b tsconfig.references.json && svelte-check --tsconfig ./tsconfig.json --fail-on-warnings',
      ),
    ).toBe(true);
  });
  test('Interborough checks every source partition after building declarations', () => {
    const referenceBuild = 'tsc -b tsconfig.references.json';
    const sourceChecks = interboroughSourceConfigurations.map(
      (configuration) => `svelte-check --tsconfig ./${configuration} --fail-on-warnings`,
    );
    expect(
      checksSourcesAfterReferenceBuild(
        [referenceBuild, ...sourceChecks.slice(0, -1)].join(' && '),
        interboroughSourceConfigurations,
      ),
    ).toBe(false);
    expect(
      checksSourcesAfterReferenceBuild(
        [...sourceChecks, referenceBuild].join(' && '),
        interboroughSourceConfigurations,
      ),
    ).toBe(false);
    expect(
      checksSourcesAfterReferenceBuild(
        [referenceBuild, ...sourceChecks].join(' && '),
        interboroughSourceConfigurations,
      ),
    ).toBe(true);
  });
  test('Interborough checks the full application tree and isolates its server integration fixtures', () => {
    function filesIn(configuration: string): Set<string> {
      const path = join(root, 'applications/interborough', configuration);
      const loaded = ts.readConfigFile(path, ts.sys.readFile);
      expect(loaded.error, configuration).toBeUndefined();
      const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, dirname(path));
      expect(parsed.errors, configuration).toEqual([]);
      return new Set(parsed.fileNames);
    }
    const [browserConfiguration, applicationConfiguration, serverIntegrationConfiguration] =
      interboroughSourceConfigurations;
    const browser = filesIn(browserConfiguration);
    const application = filesIn(applicationConfiguration);
    const serverIntegration = filesIn(serverIntegrationConfiguration);
    const fixtures = [...serverIntegration].filter((file) => !file.endsWith('/src/ambient.d.ts'));
    expect(fixtures.length).toBeGreaterThan(0);
    for (const file of fixtures) {
      expect(application.has(file), file).toBe(false);
      expect(browser.has(file), file).toBe(false);
    }
    expect(application.union(serverIntegration)).toEqual(filesIn('tsconfig.json'));
  });
  test('validation runs no browser suite', async () => {
    const { scripts = {} } = await readManifest('.');
    expect(scripts['validate:local']).not.toContain('playwright');
    expect(scripts['validate:local']).not.toContain('test:browser:chromium');
    expect(scripts['validate:local']).not.toContain('test:browser:interborough');
  });

  test("Interborough's cached lint and test tasks read the root files its guards and matrix read", async () => {
    const configuration: { tasks: Record<string, { inputs?: string[] }> } = await Bun.file(
      join(root, 'turbo.json'),
    ).json();
    // The guards (`lint:guards`) and their tests read the shared owner-rule helper at the root, and
    // `tests/coverage-matrix.test.ts` reads the Weft operation coverage matrix there. A change to
    // either must not replay a cached result.
    expect(configuration.tasks['@lostgradient/interborough#lint']?.inputs).toContain(
      '$TURBO_ROOT$/scripts/owner-rule-guard-support.ts',
    );
    for (const task of [
      '@lostgradient/interborough#test',
      '@lostgradient/interborough#test:coverage',
    ]) {
      expect(configuration.tasks[task]?.inputs, task).toEqual(
        expect.arrayContaining([
          '$TURBO_DEFAULT$',
          '$TURBO_ROOT$/documentation/weft-operation-coverage.md',
          '$TURBO_ROOT$/scripts/owner-rule-guard-support.ts',
        ]),
      );
    }
  });

  test('runtime and README contract references have durable root documentation', async () => {
    for (const filename of ['operative-type-safe-api.md', 'workflow-versioning.md']) {
      const document = Bun.file(join(root, 'documentation', filename));
      expect(await document.exists(), filename).toBe(true);
      expect(await document.text(), filename).toMatch(/^# /);
    }
  });

  test('every package and application has a README', async () => {
    for await (const manifestPath of new Bun.Glob(
      `${directoryGlob(workspaceParentDirectories)}/*/package.json`,
    ).scan(root)) {
      const directory = dirname(manifestPath);
      const readme = Bun.file(join(root, directory, 'README.md'));
      expect(await readme.exists(), directory).toBe(true);
      expect(await readme.text(), directory).toMatch(/^# /);
    }
  });

  test('every executable workspace exposes consistent Bun quality scripts', async () => {
    for await (const manifestPath of new Bun.Glob(
      `${directoryGlob(workspaceParentDirectories.filter((directory) => directory !== 'configuration'))}/*/package.json`,
    ).scan(root)) {
      const directory = dirname(manifestPath);
      const manifest = await readManifest(directory);
      const scripts = manifest.scripts ?? {};

      const hasNoFastTests =
        isFamilyWithoutFastTests(directory) ||
        (directory.startsWith('testing/') &&
          isIsolatedOnlyTestingWorkspace(
            directory,
            testingWorkspaceTestFiles(directory),
            scripts['test:slow'] ?? '',
          ));
      for (const script of ['lint', 'lint:fix', 'test', 'typecheck']) {
        if (script === 'test' && hasNoFastTests) continue;
        expect(scripts[script], `${directory}: ${script}`).toBeString();
      }
      expect(scripts['lint'], directory).toContain('oxlint --deny-warnings');
      expect(scripts['lint:fix'], directory).toContain('oxlint --deny-warnings --fix');
      if (hasNoFastTests) {
        expect(scripts['test'], directory).toBeUndefined();
      } else if (directory === 'applications/playground') {
        // The playground isolates build-driving test files in fresh Bun processes, so its runner
        // is what must start `bun test`, through `scripts/run-bun-test.ts` like every wrapper.
        expect(
          await Bun.file(join(root, directory, 'scripts/run-tests.ts')).text(),
          directory,
        ).toContain('runBunTestProcess({');
      } else {
        // Fast-lane tests run through the JUnit wrapper, which spawns `bun test`, so the duration
        // ratchet sees every workspace (COR-1499). A direct `bun test` would drop one silently.
        expect(scripts['test'], directory).toMatch(/\bbun-test-junit\.ts\b/);
      }
      expect(scripts['typecheck'], directory).toMatch(
        /\b(?:svelte-check|tsc --noEmit|tsc -b (?:\.\/)?tsconfig\.json)\b/,
      );
      // A type-check that reads a dependency's emitted declarations runs in build mode, which
      // rebuilds them when the dependency's source is newer, so it never checks stale types.
      const typescriptConfigurationFile = Bun.file(join(root, directory, 'tsconfig.json'));
      const typescriptConfiguration: { references?: unknown[] } =
        (await typescriptConfigurationFile.exists())
          ? await typescriptConfigurationFile.json()
          : {};
      if ((typescriptConfiguration.references ?? []).length > 0) {
        const referencesConfigurationFile = Bun.file(
          join(root, directory, 'tsconfig.references.json'),
        );
        if (await referencesConfigurationFile.exists()) {
          const referencesConfiguration = await referencesConfigurationFile.json();
          expect(Object.keys(referencesConfiguration).toSorted(), directory).toEqual([
            'files',
            'references',
          ]);
          expect(referencesConfiguration.files, directory).toEqual([]);
          expect(referencesConfiguration.references, directory).toEqual(
            typescriptConfiguration.references,
          );
          const sourceConfigurations =
            directory === 'applications/interborough'
              ? interboroughSourceConfigurations
              : undefined;
          expect(
            checksSourcesAfterReferenceBuild(scripts['typecheck'] ?? '', sourceConfigurations),
            directory,
          ).toBe(true);
        } else {
          expect(scripts['typecheck'], directory).toMatch(/^tsc -b (?:\.\/)?tsconfig\.json\b/);
        }
      }
      for (const [name, command] of Object.entries(scripts)) {
        expect(command, `${directory}: ${name}`).not.toMatch(/\b(?:deno|node|npm|npx|pnpm|yarn)\b/);
        expect(command, `${directory}: ${name}`).not.toMatch(/\bbun run (?:\.\.?\/)?\S+\.ts\b/);
      }
    }
  });

  test('browser test hosts have no application identity or Vite dependency', async () => {
    const manifests = await workspaceManifests();
    for (const name of ['weft-cli', 'weft-console', 'cinder-browser-fixtures']) {
      expect(manifests.has(`@lostgradient/${name}`)).toBe(false);
    }
    manifests.set('root', await readManifest('.'));
    for (const [name, manifest] of manifests) {
      const dependencies = { ...manifest.dependencies, ...manifest.devDependencies };
      expect(dependencies['vite'], name).toBeUndefined();
      expect(dependencies['@sveltejs/vite-plugin-svelte'], name).toBeUndefined();
    }
    const weft = manifests.get('@lostgradient/weft');
    expect(weft?.bin).toEqual({ weft: 'src/cli-main.ts', 'weft-mcp': 'src/cli-mcp.ts' });
  });
  test('component workspaces enforce browser source and separately check Bun tooling', async () => {
    for await (const path of new Bun.Glob('components/*/package.json').scan(root)) {
      const directory = dirname(path);
      const manifest = await readManifest(directory);
      const browserPath = join(root, directory, 'tsconfig.browser.json');
      const loaded = ts.readConfigFile(browserPath, ts.sys.readFile);
      expect(loaded.error, directory).toBeUndefined();
      const browser = ts.parseJsonConfigFileContent(loaded.config, ts.sys, dirname(browserPath));
      expect(browser.errors, directory).toEqual([]);
      expect(browser.options.types, directory).toEqual([]);
      expect(browser.options.lib, directory).toContain('lib.dom.d.ts');
      expect(browser.options.customConditions, directory).toContain('browser');
      expect(browser.options.strict, directory).toBe(true);
      expect(browser.fileNames.length, directory).toBeGreaterThan(0);
      expect(
        browser.fileNames.filter((file) => /\.(?:test|spec)\.ts$|\/scripts\//.test(file)),
        directory,
      ).toEqual([]);
      // `svelte-check` takes `--tsconfig`; a workspace with no Svelte source runs `tsc -p`.
      expect(manifest.scripts?.['typecheck'], directory).toMatch(
        /(?:--tsconfig|-p) \.\/tsconfig\.browser\.json/u,
      );
      expect(manifest.scripts?.['typecheck'], directory).toMatch(
        /(?:--tsconfig|-p) \.\/tsconfig\.json/u,
      );
    }
  });
  test('every library and component keeps the inherited-key check in lint, and its documentation checks out of lint and typecheck', async () => {
    // Verification workspaces are tooling for this repository, not a documented surface.
    const documented = libraries.filter((name) => !verificationLibraries.includes(name));
    for (const name of documented) {
      const directory = `${componentDirectoryLibraries.includes(name) ? 'components' : 'packages'}/${name}`;
      const manifest = await readManifest(directory);
      // The inherited-key check is a correctness check, so a new workspace cannot skip it.
      expect(manifest.scripts?.['lint'], directory).toContain(
        ' && bun ../../scripts/check-inherited-key-reads.ts',
      );
      // The documentation checks run only under `release:check` (the owner's decision of
      // 2026-11-10, COR-2370): documentation coverage and the documentation code blocks.
      expect(manifest.scripts?.['lint'], directory).not.toContain('check-documentation');
      expect(manifest.scripts?.['typecheck'], directory).not.toContain('documentation');
      expect(manifest.scripts?.['typecheck:documentation'], directory).toBeUndefined();
    }
    // A package-specific `lint` override replaces the generic task, so each one must restate the
    // checker among its inputs or edits to the checker would replay a stale result.
    const configuration: { tasks: Record<string, { inputs?: string[]; dependsOn?: string[] }> } =
      await Bun.file(join(root, 'turbo.json')).json();
    const lintTasks = Object.entries(configuration.tasks).filter(
      ([task]) => task === 'lint' || (task.endsWith('#lint') && !task.startsWith('//')),
    );
    expect(lintTasks.length).toBeGreaterThan(0);
    for (const [task, definition] of lintTasks) {
      expect(definition.inputs, task).toContain('$TURBO_DEFAULT$');
      expect(definition.inputs, task).toContain(
        '$TURBO_ROOT$/scripts/check-inherited-key-reads.ts',
      );
      expect(definition.inputs, task).not.toContain(
        '$TURBO_ROOT$/scripts/check-documentation-coverage.ts',
      );
    }
    // No type-check task reads the documentation checkers or the published surface any more.
    const typecheckTasks = Object.entries(configuration.tasks).filter(
      ([task]) => task === 'typecheck' || (task.endsWith('#typecheck') && !task.startsWith('//')),
    );
    expect(typecheckTasks.length).toBeGreaterThan(0);
    for (const [task, definition] of typecheckTasks) {
      for (const input of [
        'scripts/check-documentation-code-blocks.ts',
        'scripts/check-documentation-coverage.ts',
        'scripts/published-exports.json',
      ]) {
        expect(definition.inputs, task).not.toContain(`$TURBO_ROOT$/${input}`);
      }
    }
    // `release:check` is one cacheable task keyed on both checkers, the module the coverage
    // checker imports, and the published surface the code-block checker reads. It waits for its
    // dependencies' declarations, as `typecheck` does, because the code blocks import them.
    const releaseCheck = configuration.tasks['release:check'];
    expect(releaseCheck?.inputs).toContain('$TURBO_DEFAULT$');
    for (const input of [
      'scripts/check-documentation-code-blocks.ts',
      'scripts/check-documentation-coverage.ts',
      'scripts/workspace-exports.ts',
      'scripts/published-exports.json',
    ]) {
      expect(releaseCheck?.inputs, input).toContain(`$TURBO_ROOT$/${input}`);
    }
    expect(
      Object.keys(configuration.tasks).filter((task) => task.endsWith('#release:check')),
    ).toEqual([]);
  });
  test('validate, check, lint and typecheck run neither the release check nor the documentation checks', async () => {
    const rootManifest = await readManifest('.');
    const scripts = rootManifest.scripts ?? {};
    for (const stage of ['validate', 'check', 'lint', 'typecheck']) {
      expect(scripts[stage], stage).not.toMatch(/release:check|documentation|published-exports/);
    }
  });
  test('locked workspace executable metadata matches existing manifest entrypoints', async () => {
    const lock = Bun.JSON5.parse(await Bun.file(join(root, 'bun.lock')).text()) as {
      workspaces: Record<string, Pick<Manifest, 'name' | 'bin'>>;
    };
    const rootManifest = await readManifest('.');
    expect(lock.workspaces['']?.name, 'Root workspace identity').toBe(rootManifest.name);
    const expectedPaths = [''];
    const manifestPaths = (rootManifest.workspaces ?? []).flatMap((pattern) =>
      Array.from(new Bun.Glob(`${pattern}/package.json`).scanSync(root)),
    );
    for (const path of manifestPaths) {
      const directory = dirname(path);
      expectedPaths.push(directory);
      const manifest = await readManifest(directory);
      expect(lock.workspaces[directory]?.name, directory).toBe(manifest.name);
      expect(lock.workspaces[directory]?.bin, directory).toEqual(manifest.bin);
      for (const entrypoint of Object.values(manifest.bin ?? {})) {
        expect(await Bun.file(join(root, directory, entrypoint)).exists(), entrypoint).toBe(true);
      }
    }
    expect(Object.keys(lock.workspaces).toSorted()).toEqual(expectedPaths.toSorted());
  });

  test('workspace source stays versioned despite personal ignore patterns', () => {
    const { initialized, listed } = versionedFixtureSource;
    expect(initialized.exitCode, initialized.stderr.toString()).toBe(0);
    expect(listed.exitCode, listed.stderr.toString()).toBe(0);
    const workspaceFiles = listed.stdout
      .toString()
      .trim()
      .split('\n')
      .filter((path) =>
        ['applications/', 'components/', 'packages/'].some((prefix) => path.startsWith(prefix)),
      );
    expect(workspaceFiles).toEqual([
      'applications/example/src/components/icons/index.test.ts',
      'applications/example/src/components/icons/index.ts',
      'components/example/src/components/icons/index.test.ts',
      'components/example/src/components/icons/index.ts',
      'packages/example/src/components/icons/index.test.ts',
      'packages/example/src/components/icons/index.ts',
    ]);
  });

  test('project skills have one canonical owner for both providers', async () => {
    // Skills are discovered, not listed, so a new skill is checked without editing this test.
    // Directories and links count; plain files such as `.DS_Store` do not.
    const skillNames = async (directory: string) => {
      const entries = await readdir(join(root, directory), { withFileTypes: true });
      return entries
        .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
        .map((entry) => entry.name)
        .toSorted();
    };
    const canonicalNames = await skillNames('.agents/skills');
    expect(canonicalNames).not.toEqual([]);
    for (const provider of ['.claude', '.codex']) {
      // Equal sets: no skill lacks a provider link, and no provider entry lacks a canonical owner.
      expect(await skillNames(`${provider}/skills`), `${provider}/skills`).toEqual(canonicalNames);
    }
    for (const name of canonicalNames) {
      const canonicalDirectory = join(root, '.agents/skills', name);
      const canonicalStatus = await lstat(canonicalDirectory);
      expect(canonicalStatus.isSymbolicLink(), `.agents/skills/${name}`).toBe(false);
      const canonicalFile = await realpath(join(canonicalDirectory, 'SKILL.md'));
      for (const provider of ['.claude', '.codex']) {
        const providerPath = `${provider}/skills/${name}`;
        const providerDirectory = join(root, providerPath);
        const providerStatus = await lstat(providerDirectory);
        expect(providerStatus.isSymbolicLink(), providerPath).toBe(true);
        expect(isAbsolute(await readlink(providerDirectory)), providerPath).toBe(false);
        expect(await realpath(join(providerDirectory, 'SKILL.md')), providerPath).toBe(
          canonicalFile,
        );
      }
    }
  });

  test('the discovered workspace names are exactly the COR-1284 rule, no more and no fewer', async () => {
    const manifests = await workspaceManifests();
    expect(new Set(manifests.keys())).toEqual(expectedWorkspaceNames);
  });

  for (const library of libraries) {
    test(`${library} exposes source without a build or publication contract`, async () => {
      const parent = componentDirectoryLibraries.includes(library)
        ? 'components'
        : verificationLibraries.includes(library)
          ? 'testing'
          : 'packages';
      const directory = `${parent}/${library}`;
      const manifest = await readManifest(directory);
      expect(manifest.name).toBe(publicWorkspaceName(library));
      expect(manifest.private).toBe(true);
      expect(manifest.type).toBe('module');
      // A component library's `svelte-check` cannot substitute declarations for Svelte source, so
      // its `types` condition names the `.d.ts` its `types` script emits (COR-2076).
      const isComponentLibrary = componentLibraries.includes(library);
      const sourceExports = { ...manifest.exports };
      expect(
        sourceExportViolations(
          sourceExports,
          // A generated stylesheet or JSON file can be absent in a fresh checkout.
          (path) =>
            existsSync(join(root, directory, path)) || TOKENS_GENERATED_OUTPUTS.includes(path),
          {
            declarations: isComponentLibrary || library === 'foundation' || library === 'tokens',
            assets: ['tokens', 'core', 'foundation', ...cinderFamilies].includes(library),
            patterns: ['foundation', 'core', 'examples', ...cinderFamilies].includes(library),
          },
        ),
        `${library} exports`,
      ).toEqual([]);
      if (isComponentLibrary) {
        expect(Object.keys(sourceExports).length, library).toBeGreaterThan(0);
        if (cinderFamilies.includes(library)) {
          // The general source wildcard would otherwise win for Cinder's declaration reexports.
          expect(typeof sourceExports['./components/*.ts'], library).toBe('object');
        }
        for (const [subpath, target] of Object.entries(sourceExports)) {
          if (isMetadataExport(subpath, target)) continue;
          // A stylesheet a component library republishes is an asset, not a typed source module.
          if (subpath.endsWith('.css')) continue;
          // A source directory pattern (`./components/*`), checked above, lets the examples
          // workspace import one file by subpath; it names source, not a declared entry.
          // A Cinder family exposes its components the same way, to core and its sibling families,
          // and its `./styles` entry is its own stylesheets, an asset.
          if (
            (library === 'core' || cinderFamilies.includes(library)) &&
            typeof target === 'string' &&
            (subpath.includes('*') || target.endsWith('.css'))
          ) {
            continue;
          }
          expect(typeof target, `${library} ${subpath}`).toBe('object');
        }
        expect(manifest.scripts?.['types'], library).toMatch(/emit-declarations\.ts$/);
      }
      expect(await Bun.file(join(root, directory, 'src/index.ts')).exists()).toBe(true);
      const hasNoFastTests = isFamilyWithoutFastTests(directory);
      for (const command of ['lint', 'lint:fix', 'test', 'typecheck']) {
        if (command === 'test' && hasNoFastTests) continue;
        expect(manifest.scripts?.[command], `${library}: ${command}`).toBeString();
      }
      for (const command of Object.keys(manifest.scripts ?? {})) {
        // COR-1351: evaluation's `release-gate` is the local evaluation gate COR-896
        // names. It decides whether evidence clears a gate; it builds, packs,
        // publishes, and releases nothing.
        if (library === 'evaluation' && command === 'release-gate') continue;
        // Cinder's `design-system:build` and `design-system:url` generate and locate the Claude
        // Design system artifact under `tmp/` (components/core/README.md "Design system"); they
        // build no package output and publish nothing from the workspace.
        if (library === 'core' && command.startsWith('design-system:')) continue;
        // `release:check` is the pre-release sweep of documentation and published-surface checks
        // (COR-2370); it packs, publishes, and releases nothing.
        if (command === 'release:check') continue;
        expect(command).not.toMatch(/build|pack|publish|release|prepare|postinstall/);
      }
      expect(manifest.publishConfig).toBeUndefined();
      expect(manifest.main).toBeUndefined();
      expect(manifest.module).toBeUndefined();
      expect(manifest.types).toBeUndefined();
    });
  }

  test('the root workspaces field lists exactly the shared workspace directories', async () => {
    const manifest = (await readManifest('.')) as Manifest & { workspaces?: string[] };
    expect(manifest.workspaces).toEqual([
      ...workspaceParentDirectories.map((directory) => `${directory}/*`),
      'scripts/groom',
    ]);
  });

  test('no script scans the workspace parent directories without tolerating a missing one', async () => {
    // `plugins/*` is a workspace glob before any plugin exists, so a scan that spreads the parent
    // list straight into `readdirSync` fails with ENOENT. `scannedSourceDirectories` drops the
    // parents that are absent.
    const offending: string[] = [];
    for await (const path of new Bun.Glob('scripts/**/*.ts').scan({ cwd: root })) {
      if (path.includes('node_modules') || path.endsWith('workspace-contract.integration.test.ts'))
        continue;
      const source = await Bun.file(join(root, path)).text();
      // A glob over the directories matches nothing in a missing one; only a directory walk fails.
      if (source.includes('directoryGlob(')) continue;
      if (/\[\.\.\.workspaceParentDirectories, 'scripts'\]/.test(source)) offending.push(path);
    }
    expect(offending).toEqual([]);
  });

  test('every plugins/* workspace obeys the plugin dependency rules', async () => {
    const names = async (parent: string) => {
      const found = new Set<string>();
      for (const name of workspaceChildDirectoryNames(root, parent)) {
        const path = join(parent, name);
        if (await Bun.file(join(root, path, 'package.json')).exists()) {
          const manifest = await readManifest(path);
          found.add(manifest.name);
        }
      }
      return found;
    };
    const manifests = await workspaceManifests();
    const context = {
      workspaceNames: new Set(manifests.keys()),
      applicationNames: await names('applications'),
      pluginNames: await names('plugins'),
      verificationNames: await names('testing'),
    };
    const violations: string[] = [];
    for (const name of context.pluginNames) {
      const manifest = manifests.get(name);
      if (manifest) violations.push(...pluginDependencyViolations(manifest, context));
    }
    expect(violations).toEqual([]);
  });

  test('the plugin authoring package names Bureau in no dependency field', async () => {
    // Bureau depends on the authoring package, so the reverse edge would be a cycle.
    const manifest = await readManifest('packages/interborough-plugin');
    const fields = [
      manifest.dependencies,
      manifest.devDependencies,
      manifest.peerDependencies,
      (manifest as PluginManifest).optionalDependencies,
    ];
    for (const field of fields)
      expect(Object.keys(field ?? {})).not.toContain('@lostgradient/bureau');
    const bureau = await readManifest('packages/bureau');
    expect(Object.keys(bureau.dependencies ?? {})).toContain('@lostgradient/interborough-plugin');
  });

  test('credentials depends on neither the API key settings package nor its Svelte bindings', async () => {
    // The settings package builds on credentials, so the reverse edge would put the UI under it.
    const credentials = await readManifest('packages/credentials');
    expect(credentials.dependencies?.['@lostgradient/api-key-settings']).toBeUndefined();
    expect(credentials.dependencies?.['@lostgradient/backchannel-svelte']).toBeUndefined();
  });

  test('libraries and components name verification workspaces only as development dependencies', async () => {
    // Everything under `testing/` exists to check other code. A runtime or peer edge from a library
    // or component would carry verification tooling into whatever depends on that workspace, so
    // those may name it only in devDependencies. Applications are endpoints nothing depends on: the
    // playground's dev server and static exporter run Testing's Svelte plugin and fixture loaders,
    // and its own manifest test requires that runtime edge to stay in `dependencies`.
    const applicationNames = new Set<string>();
    for (const entry of await readdir(join(root, 'applications'), { withFileTypes: true })) {
      const path = join('applications', entry.name);
      if (entry.isDirectory() && (await Bun.file(join(root, path, 'package.json')).exists())) {
        const manifest = await readManifest(path);
        applicationNames.add(manifest.name);
      }
    }
    const verificationNames = new Set<string>();
    for (const directory of verificationWorkspaceDirectories) {
      for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const path = join(directory, entry.name);
        if (await Bun.file(join(root, path, 'package.json')).exists()) {
          const manifest = await readManifest(path);
          verificationNames.add(manifest.name);
        }
      }
    }
    expect(verificationNames.size).toBeGreaterThan(0);
    const offending: string[] = [];
    const manifests = await workspaceManifests();
    for (const manifest of manifests.values()) {
      if (applicationNames.has(manifest.name)) continue;
      for (const field of ['dependencies', 'peerDependencies'] as const) {
        for (const name of Object.keys(manifest[field] ?? {})) {
          if (verificationNames.has(name)) offending.push(`${manifest.name} ${field} -> ${name}`);
        }
      }
    }
    expect(offending).toEqual([]);
  });

  test('every internal edge resolves and uses workspace:*', async () => {
    // The discriminator between an internal edge and an external dependency can no longer be a
    // scope prefix: COR-1284 made the internal and public names the same string, and the root
    // catalog carries an external @lostgradient/environmentalist alongside them, and armorer and
    // conversationalist are unscoped. Membership in the discovered workspace map is the only
    // discriminator that still distinguishes the two.
    const manifests = await workspaceManifests();
    for (const manifest of manifests.values()) {
      if (!unscopedWorkspaceNames.has(manifest.name)) {
        expect(manifest.name).toStartWith('@lostgradient/');
      }
      expect(manifest.private).toBe(true);
      for (const [name, version] of Object.entries({
        ...manifest.dependencies,
        ...manifest.devDependencies,
        ...manifest.peerDependencies,
      })) {
        if (!manifests.has(name)) continue;
        expect(version, `${manifest.name} -> ${name}`).toBe('workspace:*');
      }
    }
  });

  test('runtime, type and development dependency edges are acyclic', async () => {
    const manifests = await workspaceManifests();
    const complete = new Set<string>();
    function visit(name: string, ancestors: string[]): void {
      expect(ancestors, [...ancestors, name].join(' -> ')).not.toContain(name);
      if (complete.has(name)) return;
      const manifest = manifests.get(name);
      if (!manifest) throw new Error(`Missing workspace ${name}`);
      for (const dependency of Object.keys({
        ...manifest.dependencies,
        ...manifest.devDependencies,
        ...manifest.peerDependencies,
      })) {
        if (manifests.has(dependency)) visit(dependency, [...ancestors, name]);
      }
      complete.add(name);
    }
    for (const name of manifests.keys()) visit(name, []);
  });

  test('shared external versions come from the root catalog', async () => {
    const manifest = await readManifest('.');
    const versions = new Map<string, string[]>();
    const workspaces = await workspaceManifests();
    workspaces.set(manifest.name, manifest);
    for (const workspace of workspaces.values()) {
      for (const [name, version] of Object.entries({
        ...workspace.dependencies,
        ...workspace.devDependencies,
      })) {
        if (workspaces.has(name)) continue;
        const declarations = versions.get(name) ?? [];
        declarations.push(version);
        versions.set(name, declarations);
        if (version.startsWith('catalog:')) {
          const catalogName = version.slice('catalog:'.length);
          const catalog = catalogName === '' ? manifest.catalog : manifest.catalogs?.[catalogName];
          expect(catalog?.[name], name).toBeString();
        }
      }
    }
    for (const [name, declarations] of versions) {
      if (declarations.length > 1) {
        expect(
          declarations.every((version) => version.startsWith('catalog:')),
          name,
        ).toBe(true);
      }
    }
  });

  test('only applications build, with no phantom upstream builds or cached watchers', async () => {
    expect(libraryConfigurations).toEqual([]);
    const configuration: {
      tasks: Record<
        string,
        {
          dependsOn?: string[];
          outputs?: string[];
          cache?: boolean;
          persistent?: boolean;
        }
      >;
    } = await Bun.file(join(root, 'turbo.json')).json();
    expect(configuration.tasks['build']?.dependsOn ?? []).not.toContain('^build');
    expect(configuration.tasks['build']?.outputs).toContain('.svelte-kit/**');
    expect(configuration.tasks['build']?.outputs).toContain('build/**');
    for (const task of Object.values(configuration.tasks)) {
      if (task.persistent) expect(task.cache).toBe(false);
    }
    const editorConfiguration: {
      tasks: Array<{ label: string; command: string; isBackground?: boolean }>;
    } = await Bun.file(join(root, '.vscode/tasks.json')).json();
    const testWatcher = editorConfiguration.tasks.find((task) => task.label === 'Test (Watch)');
    expect(testWatcher?.command).toContain('turbo watch test');
    expect(testWatcher?.command).not.toContain('--experimental-write-cache');
    expect(testWatcher?.isBackground).toBe(true);
  });

  test('installation does not enable Git hooks or publishing', async () => {
    const manifests = await workspaceManifests();
    manifests.set('root', await readManifest('.'));
    for (const manifest of manifests.values()) {
      expect(manifest.scripts?.['prepare']).toBeUndefined();
      expect(manifest.scripts?.['postinstall']).toBeUndefined();
      for (const dependency of Object.keys({
        ...manifest.dependencies,
        ...manifest.devDependencies,
      })) {
        expect(dependency).not.toMatch(/^(lefthook|husky|lint-staged|@changesets\/.*)$/);
      }
    }
    expect(await Bun.file(join(root, 'lefthook.yml')).exists()).toBe(false);
  });

  // The published Weft build classifies a module as test-only by filename suffix
  // (`sourcePath.endsWith('.test-support.ts')` over `src/**/*.ts`), and the root
  // lint policy keys its test-file override on the same `**/*.test-support.ts`
  // glob. A helper named `thing-test-support.ts` satisfies neither, so it is
  // linted as production source here and compiled into `dist/` downstream — the
  // failure only surfaces when the helper happens to import `bun:test`, which
  // leaves the quieter ones shipping silently. Assert the spelling rather than
  // the one file that was caught, so the whole naming class stays closed.
  test('Weft test-support helpers are named so the published build excludes them', async () => {
    const offenders: string[] = [];
    for await (const path of new Bun.Glob('**/*.ts').scan({
      cwd: join(root, 'packages/weft/src'),
      onlyFiles: true,
    })) {
      const basename = path.split('/').at(-1) ?? path;
      if (!basename.includes('test-support')) continue;
      if (basename.endsWith('.test-support.ts') || basename.endsWith('.test-support.test.ts')) {
        continue;
      }
      offenders.push(`packages/weft/src/${path}`);
    }
    expect(offenders).toEqual([]);
  });
});
