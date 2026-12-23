/**
 * Guard that every Playwright spec the browser-fixture configurations collect loads.
 *
 * A spec that imports a module which has moved or gone stops the whole suite before a test runs:
 * Playwright cannot load the file, reports "No tests found" and exits non-zero. Nothing else
 * catches it locally, because no type-check or test lane imports the specs; the first sign was a
 * Chromium shard on CI (six specs merged from `main` still imported `./overlay-fixture.ts` after
 * it moved to `@lostgradient/testing/playwright/overlay-fixture`).
 *
 * `playwright test --list` loads every spec a configuration collects and lists its tests without
 * starting a browser or the configuration's web server. The guard covers the root fixture
 * configuration and each component package's `browser/playwright.config.ts`. It lists them in one
 * Playwright process, through a generated configuration that holds every project of each, because
 * a process per package loaded the same shared modules 160 times and took five minutes. It fails on
 * a non-zero exit, a load error in the output, or a configuration that collects no test.
 *
 * Specs read their suite's fixture manifest at module scope, and the manifest is an ignored file
 * the suite's prepare step writes (the web server writes it too, but `--list` starts none). So the
 * guard prepares first: `prepare-sweeps.ts` writes the root suite's manifest and the files of every
 * package that has a component sweep, and a package without one runs its own
 * `bun browser/harness.ts prepare`. Without it a fresh checkout fails.
 *
 * `--root <directory>` runs the guard over another repository layout (its test does).
 */

import { Glob } from 'bun';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const repositoryRoot = join(import.meta.dir, '..');
const ROOT_CONFIGURATION = 'components/examples/browser/fixture-support/playwright.config.ts';
const SWEEP_SPEC = 'tests/components-sweep.playwright.ts';

/** The configurations whose specs the guard lists, relative to `root`. */
export function collectionConfigurations(root: string = repositoryRoot): string[] {
  return [
    ...(existsSync(join(root, ROOT_CONFIGURATION)) ? [ROOT_CONFIGURATION] : []),
    ...[
      ...new Glob('{components,packages}/*/browser/playwright.config.ts').scanSync({ cwd: root }),
    ].toSorted(),
  ];
}

/** The commands that write the ignored files the specs of `configurations` read as they load. */
export function prepareCommands(
  configurations: readonly string[],
  root: string = repositoryRoot,
): string[][] {
  const hasRoot = configurations.includes(ROOT_CONFIGURATION);
  const packages = configurations.filter(
    (configuration) =>
      configuration !== ROOT_CONFIGURATION &&
      !(hasRoot && existsSync(join(root, dirname(configuration), SWEEP_SPEC))),
  );
  return [
    ...(hasRoot
      ? [['bun', 'components/examples/browser/fixture-support/scripts/prepare-sweeps.ts']]
      : []),
    ...packages.map((configuration) => [
      'bun',
      join(dirname(configuration), 'harness.ts'),
      'prepare',
    ]),
  ];
}

/**
 * The source of one Playwright configuration that collects what each of `configurations` does. A
 * project is named `<configuration>#<project>`, so the listing says which configuration a test is in.
 */
export function combinedConfiguration(configurations: readonly string[], root: string): string {
  const imports = configurations.map(
    (configuration, index) =>
      `import configuration${index} from ${JSON.stringify(join(root, configuration))};`,
  );
  const sources = configurations.map(
    (configuration, index) =>
      `  { name: ${JSON.stringify(configuration)}, directory: ${JSON.stringify(join(root, dirname(configuration)))}, configuration: configuration${index} },`,
  );
  return `${imports.join('\n')}
import { resolve } from 'node:path';

const sources = [
${sources.join('\n')}
];

export default {
  projects: sources.flatMap(({ name, directory, configuration }) =>
    (configuration.projects ?? [{}]).map((project) => ({
      name: \`\${name}#\${project.name ?? ''}\`,
      testDir: resolve(directory, project.testDir ?? configuration.testDir ?? '.'),
      testMatch: project.testMatch ?? configuration.testMatch,
      testIgnore: project.testIgnore ?? configuration.testIgnore,
    })),
  ),
};
`;
}

/** The configurations that no test in a `--list` output belongs to. */
export function emptyConfigurations(configurations: readonly string[], output: string): string[] {
  const collected = new Set(
    [...output.matchAll(/^\s*\[([^\]#]+)#[^\]]*\] › /gm)].map((match) => match[1]),
  );
  return configurations.filter((configuration) => !collected.has(configuration));
}

/** A load failure in `--list` output: a resolve error, a thrown error, or nothing collected. */
const loadFailure = /^(?:ResolveMessage:|Error:|SyntaxError:|TypeError:)|No tests found/m;

/** The `Total: N tests in M files` line, or why the listing failed. */
export function collectionResult(
  exitCode: number,
  output: string,
): { ok: true; summary: string } | { ok: false; reason: string } {
  const failure = loadFailure.exec(output);
  if (exitCode !== 0 || failure !== null) {
    const lines = output.split('\n');
    const at = failure === null ? lines.length : output.slice(0, failure.index).split('\n').length;
    const context = lines.slice(Math.max(0, at - 6), at + 4).join('\n');
    return { ok: false, reason: `exit ${exitCode}\n${context}` };
  }
  const summary = /^Total: .*$/m.exec(output)?.[0];
  return summary === undefined
    ? { ok: false, reason: 'no "Total:" line in the listing' }
    : { ok: true, summary };
}

/**
 * Run a command and return everything it wrote. The output goes to files, not pipes: Playwright
 * ends with `process.exit`, which drops whatever a pipe has not taken yet, and on Linux Bun's pipe
 * holds about 41 KB of short lines. A long listing then lost its `Total:` line and still exited 0
 * whenever this process was slow to read (COR-3503).
 */
export function run(command: string[], cwd: string): { exitCode: number; output: string } {
  const directory = mkdtempSync(join(tmpdir(), 'playwright-collection-output-'));
  try {
    const stdout = join(directory, 'stdout');
    const stderr = join(directory, 'stderr');
    const result = Bun.spawnSync(command, {
      cwd,
      stdout: Bun.file(stdout),
      stderr: Bun.file(stderr),
    });
    return {
      exitCode: result.exitCode ?? 1,
      output: `${readFileSync(stdout, 'utf8')}\n${readFileSync(stderr, 'utf8')}`,
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Prepare and list every configuration under `root`; true when every one loads all its specs. */
export function checkPlaywrightCollection(root: string = repositoryRoot): boolean {
  const configurations = collectionConfigurations(root);
  let ok = true;
  for (const command of prepareCommands(configurations, root)) {
    const prepared = run(command, root);
    if (prepared.exitCode === 0) continue;
    ok = false;
    console.error(
      `check-playwright-collection — \`${command.join(' ')}\` failed (exit ${prepared.exitCode})\n${prepared.output.trim()}`,
    );
  }
  if (!ok) return false;
  // Inside the repository, so the generated file resolves its imports; `test-output/` is ignored.
  mkdirSync(join(root, 'test-output'), { recursive: true });
  const directory = mkdtempSync(join(root, 'test-output', 'playwright-collection-'));
  let listing: { exitCode: number; output: string };
  try {
    const combined = join(directory, 'playwright.config.ts');
    writeFileSync(combined, combinedConfiguration(configurations, root));
    listing = run(['bun', '--bun', 'playwright', 'test', '--config', combined, '--list'], root);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  const result = collectionResult(listing.exitCode, listing.output);
  if (!result.ok) {
    console.error(
      `check-playwright-collection — a configuration does not load every spec:\n${result.reason}`,
    );
    return false;
  }
  const empty = emptyConfigurations(configurations, listing.output);
  for (const configuration of empty)
    console.error(`check-playwright-collection — ${configuration} collects no test.`);
  if (empty.length > 0) return false;
  console.log(
    `check-playwright-collection — OK (${configurations.length} configurations). ${result.summary}`,
  );
  return true;
}

if (import.meta.main) {
  const rootFlag = Bun.argv.indexOf('--root');
  const root = rootFlag === -1 ? repositoryRoot : Bun.argv[rootFlag + 1];
  if (root === undefined) {
    console.error('check-playwright-collection: --root needs a directory');
    process.exit(2);
  }
  if (!checkPlaywrightCollection(root)) process.exit(1);
}
