import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';

import {
  componentProducerInputs,
  tokenProducerInputs,
} from '../packages/component-tooling/scripts/lib/producer-inputs.ts';
import {
  PACKAGE_RULES_FILE,
  ruleClaimRoots,
} from '../packages/component-tooling/scripts/lib/rule-claims.ts';
import { runWithHangGuard } from '../testing/testing/src/hang-guard.ts';
import { analyzeSource, isCodeFile, resolveSpecifier } from './affected-tests-graph.ts';
import { discoverWorkspaces } from './affected-tests.ts';

const root = resolve(import.meta.dir, '..');
const ENSURE_CINDER_GENERATED = 'components/core/scripts/ensure-cinder-generated.ts';
// The helper delegates its filesystem reads to the producer inventory, receipts and family
// discovery. Review their dynamic input domains together whenever any of them changes.
const cinderReaders = [
  ENSURE_CINDER_GENERATED,
  'packages/component-tooling/scripts/lib/producer-inputs.ts',
  'packages/component-tooling/scripts/lib/producer-receipt.ts',
  'packages/component-tooling/scripts/lib/component-families.ts',
  'packages/component-tooling/scripts/lib/component-meta.ts',
  'components/tokens/scripts/tokens/generated-outputs.ts',
];
// The rule files the helper counts: core's and each vendored workspace's, from the roots the
// manifest reads its package-level claims from rather than a second list.
const CINDER_RULE_FILES = ruleClaimRoots('components/core', true).map(
  (directory) => `$TURBO_ROOT$/${directory}/${PACKAGE_RULES_FILE}`,
);
const listing = await runWithHangGuard([
  'git',
  '-C',
  root,
  'ls-files',
  '-z',
  '--cached',
  '--others',
  '--exclude-standard',
]);
if (listing.exitCode !== 0) throw new Error(listing.stderr.toString());
const paths = new Set(
  listing.stdout
    .toString()
    .split('\0')
    .filter((path) => path.length > 0 && existsSync(resolve(root, path))),
);
const workspaces = discoverWorkspaces(root);
const dryRun = await runWithHangGuard(
  [
    resolve(root, 'node_modules/.bin/turbo'),
    'run',
    'ci:browser-fixtures',
    'ci:browser-interborough',
    '--dry=json',
    '--cache=local:r',
  ],
  { cwd: root },
);
if (dryRun.exitCode !== 0) throw new Error(dryRun.stderr.toString());
const plan = JSON.parse(dryRun.stdout.toString()) as {
  tasks: {
    taskId: string;
    directory: string;
    dependencies: string[];
    inputs: Record<string, string>;
  }[];
};
const plannedTask = (id: string) => {
  const task = plan.tasks.find((entry) => entry.taskId === id);
  if (task === undefined) throw new Error(`Turbo did not plan ${id}`);
  return task;
};

describe.each([
  { job: 'fixtures', task: '//#ci:browser-fixtures', script: 'ci:browser-fixtures' },
  {
    job: 'interborough',
    task: '//#ci:browser-interborough',
    script: 'ci:browser-interborough',
  },
])('the $job browser suite cache inputs', ({ job, task, script }) => {
  test('key every reachable root helper without keying unrelated root tooling', () => {
    const configuration = JSON.parse(readFileSync(resolve(root, 'turbo.json'), 'utf8')) as {
      tasks: Record<string, { inputs?: string[] }>;
    };
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    const command = manifest.scripts[script];
    if (command === undefined) throw new Error(`missing root script ${script}`);
    const directory =
      job === 'fixtures'
        ? 'components/examples/browser/fixture-support/'
        : 'applications/interborough/';
    const entrypoint =
      job === 'fixtures'
        ? 'components/examples/browser/fixture-support/scripts/prepare-sweeps.ts'
        : 'applications/interborough/scripts/run-gated-browser-suite.ts';
    // Workspace source follows its `transit` dependency; the root has no workspace dependency on
    // its runner helpers, so those are the files this task must declare itself. `hang-guard.ts`
    // is the one non-root helper imported by the root process wrapper, and the process ownership
    // library is another: the root scripts import its lease, group and lock primitives. Cinder's
    // `ensure-cinder-generated.ts` is owned by Cinder, but the browser tasks reach it and through it
    // the root process helpers, so the walk treats it like a root helper.
    const isRootHelper = (path: string) =>
      (path.startsWith('scripts/') ||
        path === 'testing/testing/src/hang-guard.ts' ||
        path === ENSURE_CINDER_GENERATED ||
        (path.startsWith('packages/process-lease/src/') &&
          !/\.test(?:-support)?\.ts$/u.test(path))) &&
      isCodeFile(path);
    const seen = new Set<string>();
    // Playwright loads its config, collected specs, web-server and application source at run time.
    // Ordinary Bun tests and unrelated package scripts are not browser runtime roots.
    const browserRuntimeRoots = [...paths].filter((path) => {
      if (!isCodeFile(path)) return false;
      if (job === 'fixtures')
        return (
          path === 'components/examples/browser/fixture-support/playwright.config.ts' ||
          path === 'components/examples/browser/fixture-support/scripts/prepare-manifest.ts' ||
          path === 'components/examples/browser/fixture-support/scripts/build.ts' ||
          path === 'components/examples/browser/fixture-support/scripts/serve.ts' ||
          path.startsWith('components/examples/browser/fixture-support/src/') ||
          (/^(?:components|packages)\/[^/]+\/browser\/tests\//u.test(path) &&
            /\.(?:playwright|spec)\.ts$/u.test(path))
        );
      return (
        path === 'applications/interborough/playwright.config.ts' ||
        path === 'applications/interborough/tests/e2e/e2e-server.ts' ||
        path === 'applications/interborough/scripts/build.ts' ||
        path.startsWith('applications/interborough/src/') ||
        (path.endsWith('.spec.ts') &&
          (path.startsWith('applications/interborough/tests/e2e/') ||
            path.startsWith('applications/interborough/tests/panels/')))
      );
    });
    const commandRoots = command
      .split(/[\s&|;'"\\]+/u)
      .filter((token) => paths.has(token) && isCodeFile(token));
    const pending = [...new Set([...commandRoots, ...browserRuntimeRoots])];
    const unsupportedDynamicEdges: string[] = [];
    const dynamicRootHelpers = new Set<string>();
    for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
      if (seen.has(current)) continue;
      seen.add(current);
      const analysis = analyzeSource(current, readFileSync(resolve(root, current), 'utf8'));
      if (
        !current.startsWith(directory) &&
        (analysis.importsDynamically || analysis.bundlesCode || analysis.scansRepository)
      ) {
        unsupportedDynamicEdges.push(current);
      }
      if (!current.startsWith(directory) && analysis.scansFileSystem)
        dynamicRootHelpers.add(current);
      for (const specifier of analysis.specifiers) {
        const target = resolveSpecifier(current, specifier, paths, workspaces);
        if (target !== null && (target.startsWith(directory) || isRootHelper(target)))
          pending.push(target);
      }
    }
    const inputs = configuration.tasks[task]?.inputs ?? [];
    const covers = (path: string) =>
      inputs.some((input) => {
        if (input.startsWith('!')) return false;
        const normalized = input.replace(/^\$TURBO_ROOT\$\//u, '');
        return normalized === path || new Bun.Glob(normalized).match(path);
      });
    // This must be the positive suite-wide input. The exclusions below it deliberately match the
    // directory too, and do not invalidate the cache when a runtime file changes.
    expect(inputs).toContain(`$TURBO_ROOT$/${directory}**`);
    expect(covers(entrypoint)).toBe(true);
    expect(Object.hasOwn(plannedTask(task).inputs, directory + 'playwright.config.ts')).toBe(true);
    const reachableRootHelpers = [...seen].filter(isRootHelper);
    const dynamicDomains = new Map([
      [
        ENSURE_CINDER_GENERATED,
        {
          // The browser tasks cover the workspace manifests, sources, rules, guidance and
          // decisions. The metadata graph below also covers the generator and executable
          // examples. Receipts and generated artifacts are derived from those inputs.
          fingerprint: '1b7cb04a949489ef1e340096c911d5d6d1bd4d140482a74e1e038ba4bd05edef',
          inputs: [
            '$TURBO_ROOT$/components/*/src/**',
            '$TURBO_ROOT$/components/*/package.json',
            '$TURBO_ROOT$/components/{core,tokens}/scripts/**',
            '$TURBO_ROOT$/components/core/documentation/**',
            '$TURBO_ROOT$/components/core/README.md',
            '$TURBO_ROOT$/components/ui.decisions.json',
            ...CINDER_RULE_FILES,
            '$TURBO_ROOT$/package.json',
            '$TURBO_ROOT$/bun.lock',
          ],
        },
      ],
      // The lease scans pending ownership records in the local lock directory, not source files.
      [
        'packages/process-lease/src/owned-process-lease.ts',
        {
          fingerprint: 'fd8d0ac010580f30d03ef1341ecc92b83eafa223eadcd40f94842c724b85b5c1',
          inputs: [],
        },
      ],
      // Lock and process inspection are host state, not repository source inputs. A source change
      // must nevertheless reclassify the edge rather than silently retain this waiver.
      [
        'packages/process-lease/src/reclaim.ts',
        {
          fingerprint: '93d20a359ff0433d643932b49bb09178008c362d1c5e90e803c63269d49d4c65',
          inputs: [],
        },
      ],
    ]);
    for (const path of dynamicRootHelpers) {
      const classification = dynamicDomains.get(path);
      if (classification === undefined)
        throw new Error(`${path} has no proven dynamic input domain`);
      const hash = new Bun.CryptoHasher('sha256');
      for (const reader of path === ENSURE_CINDER_GENERATED ? cinderReaders : [path])
        hash.update(readFileSync(resolve(root, reader), 'utf8'));
      expect(hash.digest('hex'), `${path} dynamic classification drifted`).toBe(
        classification.fingerprint,
      );
      for (const input of classification.inputs) expect(inputs).toContain(input);
    }
    if (dynamicRootHelpers.has(ENSURE_CINDER_GENERATED)) {
      // The Cinder metadata task keys tooling sources and its own manifest. It reaches the tooling
      // manifest through the tooling package's transit task (`^transit`, never its own package's,
      // so an example edit does not reach it). Verify the effective Turbo graph for both suite entrypoints.
      const workspace = job === 'fixtures' ? 'examples' : 'interborough';
      const suite = plannedTask(task);
      const metadata = plannedTask(`@lostgradient/${workspace}#metadata`);
      const cinder = plannedTask('@lostgradient/cinder#metadata');
      const tooling = plannedTask('@lostgradient/component-tooling#transit');
      expect(suite.dependencies).toContain(metadata.taskId);
      expect(metadata.dependencies).toContain(cinder.taskId);
      expect(cinder.dependencies).toContain(tooling.taskId);
      expect(cinder.dependencies).toContain('@lostgradient/tokens#metadata');
      // Check the actual task inputs, including the split family tasks and token helpers.
      // Ignored outputs are rebuilt by their producers and have no source entry in Git.
      const keyed = new Set(Object.keys(suite.inputs));
      for (const candidate of plan.tasks) {
        if (candidate !== cinder && !cinder.dependencies.includes(candidate.taskId)) continue;
        for (const input of Object.keys(candidate.inputs))
          keyed.add(
            relative(root, resolve(root, candidate.directory, input))
              .split(sep)
              .join('/'),
          );
      }
      const sources = [
        ...tokenProducerInputs(root, resolve(root, 'components/tokens')),
        ...componentProducerInputs(root, resolve(root, 'components/core'), true),
      ].map((input) => relative(root, input).split(sep).join('/'));
      expect(sources.filter((input) => paths.has(input) && !keyed.has(input))).toEqual([]);
      expect(Object.hasOwn(cinder.inputs, 'package.json')).toBe(true);
      expect(
        Object.hasOwn(
          cinder.inputs,
          '../../packages/component-tooling/scripts/generate-component-artifacts.ts',
        ),
      ).toBe(true);
      expect(
        Object.hasOwn(cinder.inputs, '../../packages/component-tooling/src/schema-types.ts'),
      ).toBe(true);
      expect(Object.hasOwn(tooling.inputs, 'package.json')).toBe(true);
      for (const path of paths) {
        if (
          !/^packages\/component-tooling\/(?:scripts|src)\//u.test(path) ||
          /\.test\.[cm]?[jt]s$/u.test(path)
        )
          continue;
        const input = relative('components/core', path).split(sep).join('/');
        expect(Object.hasOwn(cinder.inputs, input), `${path} is absent from Cinder metadata`).toBe(
          true,
        );
      }
      const metadataInputs = configuration.tasks['metadata']?.inputs ?? [];
      expect(metadataInputs).toContain('$TURBO_ROOT$/packages/component-tooling/scripts/**');
      expect(metadataInputs).toContain('$TURBO_ROOT$/packages/component-tooling/src/**');
    }
    expect(reachableRootHelpers).toContain(ENSURE_CINDER_GENERATED);
    // The group starts this fixed executable by path, which the static import graph cannot see.
    if (reachableRootHelpers.includes('packages/process-lease/src/owned-process-group.ts')) {
      const group = readFileSync(
        resolve(root, 'packages/process-lease/src/owned-process-group.ts'),
        'utf8',
      );
      expect(new Bun.CryptoHasher('sha256').update(group).digest('hex')).toBe(
        'b56d6ad0da72e5b4b2645b0dc9ae6c767ff0a77676f72d3d09a3a6db84fdb81d',
      );
      expect(group).toContain("join(import.meta.dir, 'owned-process-gate.ts')");
      expect(covers('packages/process-lease/src/owned-process-gate.ts')).toBe(true);
    }
    expect(unsupportedDynamicEdges, 'a root helper needs a proven bounded dynamic domain').toEqual(
      [],
    );
    expect(reachableRootHelpers.filter((path) => !covers(path)).toSorted()).toEqual([]);
    expect(inputs.some((input) => /scripts\/\*\.ts/u.test(input))).toBe(false);
    expect(command).toContain(entrypoint);
    expect(commandRoots).toContain(entrypoint);
  });
});
