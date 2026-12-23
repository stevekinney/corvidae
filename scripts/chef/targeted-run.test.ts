import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { defaultManifestLayout } from '../../components/examples/browser/fixture-support/scripts/prepare-manifest.ts';

import { MANIFEST_PATH, manifestSlugs } from './evidence-plan.ts';
import { landingPlan } from './landing-plan.ts';
import type { Runner } from './process-runner.ts';
import {
  inputsFromPlan,
  OVERSIZE_RULE,
  validateInputs,
  WHOLE_SUITE_FILE_LIMIT,
  WORKSPACE,
  type TargetedDependencies,
} from './targeted-inputs.ts';
import { buildCommand, run, UsageError } from './targeted-run.ts';
import {
  computeEvidencePlan,
  type EvidenceContext,
  type EvidencePlan,
  type UnitSelection,
} from './verification-plan.ts';

const head = 'a'.repeat(40);

const known = new Set(['approval-card', 'description-list', 'terminal']);

/** A context whose unit selection is each changed `*.test.ts` of a workspace folder, as git sees it. */
function context(paths: string[] = []): EvidenceContext {
  return {
    knownSlugs: known,
    paths: new Set(paths),
    read: () => undefined,
    selectUnitTests: (changed): UnitSelection[] => {
      const byWorkspace = new Map<string, string[]>();
      for (const file of changed) {
        const match =
          /^((?:applications|components|packages|plugins|testing|configuration)\/[\w.-]+)\/.+\.test\.ts$/.exec(
            file,
          );
        if (match?.[1] !== undefined)
          byWorkspace.set(match[1], [...(byWorkspace.get(match[1]) ?? []), file]);
      }
      // The repository root's own `scripts/` tests are a lane of directory ''.
      const root = changed.filter((file) => /^scripts\/.+\.test\.ts$/.test(file));
      return [
        ...(root.length === 0 ? [] : [{ directory: '', mode: 'partial' as const, tests: root }]),
        ...[...byWorkspace].map(([directory, tests]) => ({
          directory,
          mode: 'partial' as const,
          tests,
        })),
      ];
    },
  };
}

function planOf(changed: string[]): EvidencePlan {
  return computeEvidencePlan(changed, context(changed));
}

function deriveInputs(changed: string[]) {
  return inputsFromPlan(planOf(changed)).inputs;
}

function fake(
  changed: string[],
  existing: string[] = [],
  deleted: string[] = [],
  renamedFrom: string[] = [],
): {
  dependencies: TargetedDependencies;
  calls: string[][];
} {
  const calls: string[][] = [];
  const runner: Runner = (command) => {
    calls.push(command);
    if (command[1] === 'merge-base') return { code: 0, stdout: `${head}\n`, stderr: '' };
    if (command.includes('--name-status')) return { code: 0, stdout: '', stderr: '' };
    if (command[1] === 'diff') {
      // `--diff-filter=d` leaves deleted files out, as git does.
      const listed = command.includes('--diff-filter=d') ? changed : [...changed, ...deleted];
      const nullDelimited = command.includes('-z');
      if (command.includes('--no-renames')) listed.push(...renamedFrom);
      const delimiter = nullDelimited ? '\0' : '\n';
      return { code: 0, stdout: `${listed.join(delimiter)}${delimiter}`, stderr: '' };
    }
    if (command[1] === 'rev-parse')
      return { code: 0, stdout: command.includes('--verify') ? head : 'chef/x\n', stderr: '' };
    if (command[1] === 'ls-remote')
      return { code: 0, stdout: `${head}\t${command.at(-1)}`, stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  return {
    dependencies: {
      runner,
      exists: (path) => existing.includes(path),
      knownSlugs: () => known,
      context: () => context(changed),
      preflight: () => {},
    },
    calls,
  };
}

describe('deriveInputs', () => {
  test('reads components, specs and the busiest workspace of unit files from the diff', () => {
    const inputs = deriveInputs([
      'components/core/src/components/approval-card/approval-card.svelte',
      'components/core/src/components/not-fixtured/x.svelte',
      'components/terminal/browser/fixtures/terminal.svelte',
      'components/approval-card/browser/tests/approval-card-input-rows.playwright.ts',
      'applications/interborough/tests/e2e/chat-responsive.spec.ts',
      'components/core/src/components/approval-card/approval-card.test.ts',
      'components/core/src/components/table/table.test.ts',
      'packages/armorer/src/a.test.ts',
      'README.md',
    ]);
    expect(inputs).toEqual({
      fixtureComponents: ['approval-card', 'terminal'],
      fixtureSpecs: [
        'components/approval-card/browser/tests/approval-card-input-rows.playwright.ts',
      ],
      e2eSpecs: ['tests/e2e/chat-responsive.spec.ts'],
      isolatedLanes: [],
      unitLanes: [
        {
          workspace: 'components/core',
          paths: [
            'src/components/approval-card/approval-card.test.ts',
            'src/components/table/table.test.ts',
          ],
          config: '',
        },
        { workspace: 'packages/armorer', paths: ['src/a.test.ts'], config: '' },
      ],
    });
  });
});

describe('unit lanes', () => {
  test('the root runs browser fixture tests while Examples keeps its component tests', () => {
    const fixture = 'components/examples/browser/fixture-support/scripts/chat-stress-cases.test.ts';
    const component = 'components/examples/src/card.test.ts';
    const inventory = 'components/examples/browser/fixture-support/src/capture-inventory.test.ts';
    const script = 'scripts/chef/targeted-run.test.ts';
    const inputs = deriveInputs([fixture, component, inventory, script]);
    expect(inputs.unitLanes).toEqual([
      { workspace: '.', paths: [script, fixture], config: '' },
      {
        workspace: 'components/examples',
        paths: ['browser/fixture-support/src/capture-inventory.test.ts', 'src/card.test.ts'],
        config: '',
      },
    ]);
    const { dependencies } = fake(
      [],
      [fixture, component, inventory, script, 'components/examples/package.json'],
    );
    expect(validateInputs(inputs, dependencies)).toEqual([]);
    const explicit = run(
      [
        '--dry-run',
        '--json',
        '--ref',
        'b',
        '--unit-workspace',
        'components/examples',
        '--unit-path',
        './browser/fixture-support/scripts/chat-stress-cases.test.ts',
      ],
      dependencies,
    );
    expect(JSON.parse(explicit.output).inputs.unitLanes).toEqual([
      { workspace: '.', paths: [fixture], config: '' },
    ]);
  });

  test('an Interborough UI test runs under bunfig.ui.toml, a host test under the default', () => {
    expect(
      deriveInputs(['applications/interborough/src/application/view-frame.test.ts']).unitLanes,
    ).toEqual([
      {
        workspace: 'applications/interborough',
        paths: ['src/application/view-frame.test.ts'],
        config: './bunfig.ui.toml',
      },
    ]);
    expect(
      deriveInputs(['applications/interborough/src/host/panel-build-cache.test.ts']).unitLanes,
    ).toEqual([
      {
        workspace: 'applications/interborough',
        paths: ['src/host/panel-build-cache.test.ts'],
        config: '',
      },
    ]);
  });

  test('host and UI tests in one diff become two lanes, none dropped', () => {
    const { inputs, undispatchable } = inputsFromPlan(
      planOf([
        'applications/interborough/src/host/a.test.ts',
        'applications/interborough/src/application/b.test.ts',
        'applications/interborough/src/routes/c.test.ts',
      ]),
    );
    expect(inputs.unitLanes).toEqual([
      {
        workspace: 'applications/interborough',
        paths: ['src/application/b.test.ts', 'src/routes/c.test.ts'],
        config: './bunfig.ui.toml',
      },
      { workspace: 'applications/interborough', paths: ['src/host/a.test.ts'], config: '' },
    ]);
    expect(undispatchable).toEqual([]);
  });

  test('another workspace keeps its default bunfig', () => {
    expect(deriveInputs(['packages/bureau/src/x.test.ts']).unitLanes[0]?.config).toBe('');
  });

  test('directly changed isolated files are one-file lanes through their owning workspace', () => {
    expect(
      deriveInputs([
        'packages/bureau/src/http/ag-ui-conformance.slow.test.ts',
        'scripts/chef/focused-checks.integration.test.ts',
      ]).isolatedLanes,
    ).toEqual([
      {
        workspace: '.',
        paths: ['scripts/chef/focused-checks.integration.test.ts'],
        config: '',
      },
      {
        workspace: 'packages/bureau',
        paths: ['src/http/ag-ui-conformance.slow.test.ts'],
        config: '',
      },
    ]);
  });

  test('every lane is dispatched: the root, Interborough and Cinder together, none left on stderr', () => {
    const plan: EvidencePlan = {
      ...planOf([]),
      unit_tests: [
        { workspace: '', paths: ['scripts/a.test.ts', 'scripts/groom/b.test.ts'], full: false },
        {
          workspace: 'applications/interborough',
          paths: ['src/a.test.ts', 'src/b.test.ts'],
          full: false,
        },
        { workspace: 'components/core', paths: ['src/api-contract.test.ts'], full: false },
      ],
    };
    const { inputs, undispatchable } = inputsFromPlan(plan);
    expect(undispatchable).toEqual([]);
    expect(inputs.unitLanes).toEqual([
      { workspace: '.', paths: ['scripts/a.test.ts', 'scripts/groom/b.test.ts'], config: '' },
      {
        workspace: 'applications/interborough',
        paths: ['src/a.test.ts', 'src/b.test.ts'],
        config: './bunfig.ui.toml',
      },
      { workspace: 'components/core', paths: ['src/api-contract.test.ts'], config: '' },
    ]);
    const command = buildCommand('b', inputs);
    const sent = command.find((value) => value.startsWith('unit_lanes='));
    expect(JSON.parse(sent?.slice('unit_lanes='.length) ?? '[]')).toEqual(inputs.unitLanes);
  });

  test('a lane that wants its whole suite, or a workspace the workflow cannot enter, is undispatchable', () => {
    const whole = inputsFromPlan({
      ...planOf([]),
      unit_tests: [{ workspace: 'components/core', paths: [], full: true }],
    });
    expect(whole.undispatchable).toEqual(['components/core: its whole suite']);
    const outside = inputsFromPlan({
      ...planOf([]),
      unit_tests: [{ workspace: 'tools/elsewhere', paths: ['a.test.ts'], full: false }],
    });
    expect(outside.undispatchable[0]).toContain('cannot enter');
  });

  test('a plan reaching scripts/groom stays targeted, and so does every workspace the manifest lists', () => {
    const groom = inputsFromPlan({
      ...planOf([]),
      unit_tests: [{ workspace: 'scripts/groom', paths: ['groom.test.ts'], full: false }],
    });
    expect(groom.undispatchable).toEqual([]);
    expect(groom.inputs.unitLanes).toEqual([
      { workspace: 'scripts/groom', paths: ['groom.test.ts'], config: '' },
    ]);
    const root = join(import.meta.dir, '..', '..');
    const manifest: { workspaces: string[] } = JSON.parse(
      readFileSync(join(root, 'package.json'), 'utf8'),
    );
    const workspaces = manifest.workspaces.flatMap((pattern) =>
      pattern.endsWith('/*')
        ? readdirSync(join(root, pattern.slice(0, -2)), { withFileTypes: true })
            .filter(
              (entry) =>
                entry.isDirectory() &&
                existsSync(join(root, pattern.slice(0, -2), entry.name, 'package.json')),
            )
            .map((entry) => `${pattern.slice(0, -2)}/${entry.name}`)
        : [pattern],
    );
    expect(workspaces).toContain('scripts/groom');
    for (const workspace of workspaces) expect(WORKSPACE.test(workspace)).toBe(true);
  });

  test('lanes that fit one dispatch are named file by file', () => {
    const lanes = [
      { workspace: 'packages/a', paths: ['src/b.test.ts', 'test/a.test.ts'], config: '' },
    ];
    const mapped = inputsFromPlan({
      ...planOf([]),
      unit_tests: lanes.map((lane) => ({ ...lane, full: false })),
    });
    expect(mapped.inputs.unitLanes).toEqual(lanes);
    expect(mapped.undispatchable).toEqual([]);
  });

  test('oversized file lists never widen to a folder containing other kinds of tests', () => {
    const paths = Array.from(
      { length: 900 },
      (_, index) => `tests/panels/review-panel-${index}.test.ts`,
    );
    const workspace = 'applications/interborough';
    const selected = [...paths, 'root.test.ts', 'test/a.test.ts'];
    const mapped = inputsFromPlan({
      ...planOf([]),
      unit_tests: [{ workspace, paths: selected, full: false }],
    });
    expect(mapped.inputs.unitLanes).toEqual([]);
    expect(mapped.undispatchable).toEqual([
      '902 test files across 1 unit lane exceed the dispatch input limit',
    ]);
    expect(selected).toEqual([...paths, 'root.test.ts', 'test/a.test.ts']);
  });

  test('lanes spanning many directories are never truncated', () => {
    const paths = Array.from(
      { length: 4000 },
      (_, index) => `src/area-${index}/deeper-${index}/file-${index}.test.ts`,
    );
    const mapped = inputsFromPlan({
      ...planOf([]),
      unit_tests: [{ workspace: 'packages/a', paths, full: false }],
    });
    expect(mapped.inputs.unitLanes).toEqual([]);
    expect(mapped.undispatchable).toEqual([
      '4000 test files across 1 unit lane exceed the dispatch input limit',
    ]);
  });
});

describe('validateInputs unit lanes', () => {
  const cinderPath = 'components/core/src/api-contract.test.ts';
  const validate = (workspace: string, paths: string[]) =>
    validateInputs(
      {
        fixtureComponents: [],
        fixtureSpecs: [],
        e2eSpecs: [],
        unitLanes: [{ workspace, paths, config: '' }],
        isolatedLanes: [],
      },
      fake([], [...paths, 'components/core/package.json', `components/core/${paths[0]}`])
        .dependencies,
    );

  test('a root lane path that lives in another workspace names the lane it belongs to', () => {
    const problems = validate('.', [cinderPath]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("belongs to the workspace 'components/core'");
    expect(problems[0]).toContain("'components/core' lane");
  });

  test('root scripts tests and the groom tests the root runs stay valid on the root lane', () => {
    expect(validate('.', ['scripts/chef/a.test.ts'])).toEqual([]);
    expect(validate('.', ['scripts/groom/b.test.ts'])).toEqual([]);
  });

  test('the same path on its own workspace lane stays valid', () => {
    expect(validate('components/core', ['src/api-contract.test.ts'])).toEqual([]);
  });
});

describe('run', () => {
  test('a unit config without a unit workspace is refused, never checked as an absolute path', () => {
    const checked: string[] = [];
    const { dependencies } = fake([]);
    const tracking = {
      ...dependencies,
      exists: (path: string) => (checked.push(path), false),
    };
    expect(() =>
      run(
        ['--dry-run', '--fixture-components', 'terminal', '--unit-config', './bunfig.ui.toml'],
        tracking,
      ),
    ).toThrow('needs --unit-workspace');
    expect(checked.some((path) => path.startsWith('/'))).toBe(false);
  });

  test('a deleted test is left out of the derived selection instead of refusing the run', () => {
    const { dependencies } = fake(
      ['packages/bureau/src/kept.test.ts'],
      ['packages/bureau/package.json', 'packages/bureau/src/kept.test.ts'],
      ['packages/bureau/src/removed.test.ts'],
    );
    const result = run(['--dry-run', '--json'], dependencies);
    expect(JSON.parse(result.output).inputs.unitLanes).toEqual([
      { workspace: 'packages/bureau', paths: ['src/kept.test.ts'], config: '' },
    ]);
  });

  test('builds the command from the diff and passes only inputs that name something', () => {
    const { dependencies, calls } = fake([
      'components/description-list/browser/fixtures/description-list.svelte',
    ]);
    const result = run(['--dry-run'], dependencies);
    expect(result.output).toBe(
      `'gh' 'workflow' 'run' 'targeted-checks.yml' '--ref' 'chef/x' '-f' 'plan_digest=${landingPlan(['components/description-list/browser/fixtures/description-list.svelte']).digest}' '-f' 'fixture_components=description-list'\n# requires_full_run: false`,
    );
    expect(calls.some((call) => call[0] === 'gh')).toBe(false);
  });

  test('a plan with root, Interborough and Cinder lanes dispatches all of them whole, with a digest', () => {
    const changed = [
      'scripts/chef/a.test.ts',
      'applications/interborough/src/application/b.test.ts',
      'components/core/src/components/table/table.test.ts',
    ];
    const { dependencies } = fake(changed, [
      'scripts/chef/a.test.ts',
      'applications/interborough/package.json',
      'applications/interborough/./bunfig.ui.toml',
      'applications/interborough/src/application/b.test.ts',
      'components/core/package.json',
      'components/core/src/components/table/table.test.ts',
    ]);
    const parsed = JSON.parse(run(['--dry-run', '--json'], dependencies).output);
    expect(parsed.requiresFullRun).toBe(false);
    expect(parsed.inputs.unitLanes.map((lane: { workspace: string }) => lane.workspace)).toEqual([
      '.',
      'applications/interborough',
      'components/core',
    ]);
    const sent = parsed.command.find((value: string) => value.startsWith('unit_lanes='));
    expect(JSON.parse(sent.slice('unit_lanes='.length))).toEqual(parsed.inputs.unitLanes);
    expect(parsed.command).toContain(`plan_digest=${landingPlan(changed).digest}`);
  });

  test('a plan the dispatch would have to truncate dispatches main.yml, names the rule, and carries no digest', () => {
    const changed = Array.from(
      { length: 4000 },
      (_, index) => `packages/big/src/area-${index}/deeper-${index}/file-${index}.test.ts`,
    );
    const { dependencies, calls } = fake(changed, ['packages/big/package.json']);
    const result = run(['--dry-run', '--json'], dependencies);
    const parsed = JSON.parse(result.output);
    expect(parsed.requiresFullRun).toBe(true);
    expect(parsed.command.slice(0, 5)).toEqual(['gh', 'workflow', 'run', 'main.yml', '--ref']);
    expect(parsed.command.join(' ')).not.toContain('plan_digest');
    expect(run(['--dry-run'], dependencies).output).toContain(OVERSIZE_RULE);
    expect(calls.some((call) => call[0] === 'gh')).toBe(false);
  });

  test('oversized automatic and explicit lists in one directory use the full workflow', () => {
    const workspace = 'applications/interborough';
    const paths = Array.from(
      { length: 900 },
      (_, index) => `tests/panels/review-panel-${index}.test.ts`,
    );
    const changed = paths.map((path) => `${workspace}/${path}`);
    const { dependencies, calls } = fake(changed, [
      ...changed,
      `${workspace}/package.json`,
      `${workspace}/./bunfig.ui.toml`,
      `${workspace}/tests/panels/`,
    ]);
    for (const selection of [
      [],
      ['--unit-workspace', workspace, ...paths.flatMap((path) => ['--unit-path', path])],
    ]) {
      const result = run(['--dry-run', '--json', ...selection], dependencies);
      const parsed = JSON.parse(result.output);
      expect(parsed.requiresFullRun).toBe(true);
      expect(parsed.command).toEqual([
        'gh',
        'workflow',
        'run',
        'main.yml',
        '--ref',
        'chef/x',
        '-f',
        'heavy_suites=true',
      ]);
      expect(parsed.inputs.unitLanes).toEqual([]);
      expect(run(['--dry-run', ...selection], dependencies).output).toContain(OVERSIZE_RULE);
    }
    expect(calls.some((call) => call[0] === 'gh')).toBe(false);
  });

  test('an explicit selection names no plan: it carries no digest, so landing never counts it', () => {
    const { dependencies } = fake(
      [],
      ['components/core/package.json', 'components/core/src/a.test.ts'],
    );
    const parsed = JSON.parse(
      run(
        [
          '--dry-run',
          '--json',
          '--unit-workspace',
          'components/core',
          '--unit-path',
          'src/a.test.ts',
        ],
        dependencies,
      ).output,
    );
    expect(parsed.command.join(' ')).not.toContain('plan_digest');
  });

  test('an ordinary rename puts both paths in the automatic targeted plan digest', () => {
    const destination = 'scripts/chef/new-name.ts';
    const source = 'scripts/chef/old-name.ts';
    const { dependencies, calls } = fake([destination], [], [], [source]);
    const result = JSON.parse(run(['--dry-run', '--json'], dependencies).output);
    expect(result.command).toContain(`plan_digest=${landingPlan([source, destination]).digest}`);
    expect(calls).toContainEqual([
      'git',
      'diff',
      '--name-only',
      '-z',
      '--no-renames',
      'origin/main...HEAD',
    ]);
  });

  test('a rename away from a protected golden dispatches the full workflow', () => {
    const destination = 'scripts/chef/renamed-golden.json';
    const source = 'packages/bureau/src/http/__fixtures__/wire-golden/local.openrpc.json';
    const { dependencies } = fake([destination], [], [], [source]);
    const result = JSON.parse(run(['--dry-run', '--json'], dependencies).output);
    expect(result.command).toEqual([
      'gh',
      'workflow',
      'run',
      'main.yml',
      '--ref',
      'chef/x',
      '-f',
      'heavy_suites=true',
    ]);
  });

  test('a deleted protected golden dispatches the full workflow with no targeted digest', () => {
    const golden = 'packages/bureau/src/http/__fixtures__/wire-golden/local.openrpc.json';
    const { dependencies } = fake(['scripts/chef/a.ts'], [], [golden]);
    const command = run(['--dry-run', '--json'], dependencies).output;
    expect(JSON.parse(command).command).toEqual([
      'gh',
      'workflow',
      'run',
      'main.yml',
      '--ref',
      'chef/x',
      '-f',
      'heavy_suites=true',
    ]);
    expect(JSON.parse(command).command.join(' ')).not.toContain('plan_digest');
    expect(landingPlan(['scripts/chef/a.ts', golden]).digest).not.toBe(
      landingPlan(['scripts/chef/a.ts']).digest,
    );
  });

  test('a deleted ordinary test stays targeted while a mixed deletion takes the widest tier', () => {
    const deletedTest = 'packages/bureau/src/removed.test.ts';
    const targeted = JSON.parse(
      run(['--dry-run', '--json'], fake([], [], [deletedTest]).dependencies).output,
    );
    expect(targeted.requiresFullRun).toBe(false);
    expect(targeted.inputs.unitLanes).toEqual([]);

    const protectedGolden = 'packages/bureau/src/http/__fixtures__/wire-golden/local.openrpc.json';
    const mixed = JSON.parse(
      run(
        ['--dry-run', '--json'],
        fake(['packages/bureau/src/kept.test.ts'], [], [protectedGolden]).dependencies,
      ).output,
    );
    expect(mixed.requiresFullRun).toBe(true);
    expect(mixed.command).toContain('main.yml');
    expect(mixed.command.join(' ')).not.toContain('plan_digest');
  });

  test('--json with no inputs prints { ref, inputs, command, requiresFullRun } from the plan', () => {
    const { dependencies } = fake([
      'packages/bureau/src/http/__fixtures__/wire-golden/local.openrpc.json',
      'components/core/src/components/description-list/description-list.svelte',
    ]);
    const parsed = JSON.parse(run(['--dry-run', '--json'], dependencies).output);
    expect(Object.keys(parsed).toSorted()).toEqual([
      'command',
      'inputs',
      'missingCaptures',
      'ref',
      'requiresFullRun',
      'visualComparisons',
    ]);
    expect(parsed.ref).toBe('chef/x');
    expect(parsed.requiresFullRun).toBe(true);
  });

  test('reports a route no registered capture renders before any hosted comparison is requested (COR-2980)', () => {
    const route = 'applications/interborough/src/routes/agent-editor/index.svelte';
    const unregistered = 'applications/interborough/tests/e2e/24-define-agents.spec.ts';
    const sources = new Map([
      [
        'applications/interborough/src/application/routes.ts',
        `{
  pattern: '/agents/new',
  load: () => import('../routes/agent-editor/index.svelte'),
},`,
      ],
      [unregistered, "captureForDesignReview(page, { route: '/agents/new' })"],
      [
        'applications/interborough/scripts/design-review-capture.ts',
        "const SPECIFICATIONS = { responsive: 'tests/e2e/responsive.spec.ts' } as const;\nconst SHOWCASE_SPECIFICATIONS = ['tests/e2e/hooks.spec.ts'] as const;",
      ],
      [
        'applications/interborough/tests/e2e/hooks.spec.ts',
        "captureForDesignReview(page, { route: '/hooks' })",
      ],
    ]);
    const { dependencies, calls } = fake([route], [unregistered]);
    const result = run(['--dry-run', '--json'], {
      ...dependencies,
      context: () => ({
        knownSlugs: known,
        paths: new Set(sources.keys()),
        read: (path) => sources.get(path),
        selectUnitTests: () => [],
      }),
    });
    const parsed = JSON.parse(result.output);
    // The unregistered test is not planned as a hosted comparison; the gap is reported instead.
    expect(parsed.visualComparisons).toEqual([]);
    expect(parsed.missingCaptures).toEqual([
      {
        route: '/agents/new',
        data: 'showcase',
        paths: [route],
        unregistered: ['tests/e2e/24-define-agents.spec.ts'],
      },
    ]);
    expect(result.notes.join('\n')).toContain('no registered capture renders /agents/new');
    expect(calls.filter((call) => call[0] === 'gh')).toEqual([]);
  });

  test('a plan that requires a full run dispatches main.yml, and says so in text and JSON', () => {
    for (const changed of [
      ['components/core/src/components/description-list/description-list.svelte'],
      ['components/tokens/src/tokens/sets/colors.tokens.json'],
      ['packages/weft/src/worker/protocol.ts'],
    ]) {
      const { dependencies, calls } = fake(changed);
      const json = JSON.parse(run(['--dry-run', '--json'], dependencies).output);
      expect(json.command).toEqual([
        'gh',
        'workflow',
        'run',
        'main.yml',
        '--ref',
        'chef/x',
        '-f',
        'heavy_suites=true',
      ]);
      expect(json.requiresFullRun).toBe(true);
      expect(json.inputs.fixtureComponents).toEqual([]);
      const text = run(['--dry-run'], fake(changed).dependencies).output;
      expect(text).toContain("'main.yml'");
      expect(text).toContain('Dispatching main.yml');
      expect(text).toContain('requires_full_run: true');
      expect(() => run(['--ref', 'b'], dependencies)).toThrow('coordinator decision');
      expect(calls.filter((call) => call[0] === 'gh')).toEqual([]);
    }
  });

  test('a delivery binding dispatches main.yml with exactly the three verification inputs, planning nothing', () => {
    const request = 'a'.repeat(64);
    const plan = 'b'.repeat(64);
    const base = 'c'.repeat(40);
    const bound = [
      '--ref',
      'chef/x',
      '--verification-request',
      request,
      '--verification-plan',
      plan,
      '--verification-base',
      base,
    ];
    const { dependencies, calls } = fake(['a.ts']);
    const json = JSON.parse(run([...bound, '--dry-run', '--json'], dependencies).output);
    expect(json.command).toEqual([
      'gh',
      'workflow',
      'run',
      'main.yml',
      '--ref',
      'chef/x',
      '-f',
      `verification_request=${request}`,
      '-f',
      `verification_plan=${plan}`,
      '-f',
      `verification_base=${base}`,
    ]);
    expect(Object.keys(json).toSorted()).toEqual(['command', 'inputs', 'ref', 'requiresFullRun']);
    expect(json.requiresFullRun).toBe(true);
    // No diff, no manifest and no git: a bound run is planned by its request, not by this script.
    expect(calls).toEqual([]);
    expect(() => run(bound, dependencies)).toThrow('delivery-request.ts prepare');
    expect(calls).toEqual([]);
  });

  test('a delivery binding is refused when partial, malformed, refless or mixed with a selection', () => {
    const { dependencies, calls } = fake(['a.ts']);
    const request = ['--verification-request', 'a'.repeat(64)];
    expect(() => run(['--dry-run', '--ref', 'b', ...request], dependencies)).toThrow('go together');
    const all = [
      ...request,
      '--verification-plan',
      'b'.repeat(64),
      '--verification-base',
      'c'.repeat(40),
    ];
    expect(() => run(['--dry-run', ...all], dependencies)).toThrow('needs --ref');
    expect(() =>
      run(['--dry-run', '--ref', 'b', ...all, '--e2e-spec', 'tests/e2e/x.spec.ts'], dependencies),
    ).toThrow('--e2e-spec');
    expect(() =>
      run(
        [
          '--dry-run',
          '--ref',
          'b',
          '--verification-request',
          'x',
          '--verification-plan',
          'b'.repeat(64),
          '--verification-base',
          'c'.repeat(40),
        ],
        dependencies,
      ),
    ).toThrow('SHA-256 request key');
    expect(calls).toEqual([]);
  });

  test('a whole suite of a few files stays targeted; a large one wants the full run', () => {
    const lane = (count: number) => ({
      ...planOf([]),
      unit_tests: [
        {
          workspace: 'plugins/demo',
          paths: Array.from({ length: count }, (_, index) => `src/${index}.test.ts`),
          full: true,
        },
      ],
    });
    expect(inputsFromPlan(lane(WHOLE_SUITE_FILE_LIMIT)).undispatchable).toEqual([]);
    expect(inputsFromPlan(lane(WHOLE_SUITE_FILE_LIMIT + 1)).undispatchable).toEqual([
      'plugins/demo: its whole suite',
    ]);
  });

  test('a plan without requires_full_run still dispatches targeted-checks.yml', () => {
    const { dependencies } = fake([
      'components/description-list/browser/fixtures/description-list.svelte',
    ]);
    const json = JSON.parse(run(['--dry-run', '--json'], dependencies).output);
    expect(json.requiresFullRun).toBe(false);
    expect(json.command.slice(0, 4)).toEqual(['gh', 'workflow', 'run', 'targeted-checks.yml']);
    expect(json.inputs.fixtureComponents).toEqual(['description-list']);
  });

  test('automatic dispatch includes the fixture of a deleted test without running that test', () => {
    const surviving = 'components/core/src/components/approval-card/approval-card.test.ts';
    const deleted = 'components/core/src/components/description-list/description-list.test.ts';
    const { dependencies } = fake(
      [surviving],
      ['components/core/package.json', surviving],
      [deleted],
    );
    const json = JSON.parse(run(['--dry-run', '--json'], dependencies).output);
    expect(json.inputs.fixtureComponents).toEqual(['approval-card', 'description-list']);
    expect(json.inputs.unitLanes.flatMap((lane: { paths: string[] }) => lane.paths)).toEqual([
      'src/components/approval-card/approval-card.test.ts',
    ]);
  });

  test('a fixture missing from the head is not dispatched and remains a comparison obligation', () => {
    const deleted = 'components/core/src/components/description-list/description-list.test.ts';
    const { dependencies } = fake([], [], [deleted]);
    const result = run(['--dry-run', '--json'], {
      ...dependencies,
      knownSlugs: () => new Set(['approval-card']),
      previousSlugs: () => known,
    });
    const json = JSON.parse(result.output);
    expect(json.requiresFullRun).toBe(false);
    expect(json.inputs.fixtureComponents).toEqual([]);
    expect(json.command.slice(0, 4)).toEqual(['gh', 'workflow', 'run', 'targeted-checks.yml']);
    expect(result.notes).toContain(
      'fixture comparison still requires base-only components: description-list',
    );
  });

  test('explicit inputs report the whole-suite flag too, yet still dispatch targeted-checks.yml', () => {
    const { dependencies, calls } = fake([
      'components/core/src/components/description-list/description-list.svelte',
    ]);
    const json = JSON.parse(
      run(['--dry-run', '--json', '--fixture-components', 'terminal'], dependencies).output,
    );
    expect(json.requiresFullRun).toBe(true);
    expect(json.command[3]).toBe('targeted-checks.yml');
    expect(calls.some((call) => call[0] === 'gh')).toBe(false);
  });

  test('the one-way-door flag is computed for explicit inputs too, and names the rule', () => {
    const { dependencies } = fake(['packages/operative/src/durable/types.ts']);
    const result = run(['--dry-run', '--fixture-components', 'terminal'], dependencies);
    expect(result.output).toContain('requires_full_run: true');
    expect(result.output).toContain('packages/operative/src/durable/types.ts: persisted record');
  });

  test('dispatches an explicit named required check on its pinned head', () => {
    const { dependencies, calls } = fake([]);
    run(
      [
        '--ref',
        'b',
        '--fixture-components',
        'approval-card',
        '--required-check',
        'COR-2652:AC1',
        '--head',
        head,
      ],
      dependencies,
    );
    expect(calls.filter((call) => call[0] === 'gh')).toEqual([
      [
        'gh',
        'workflow',
        'run',
        'targeted-checks.yml',
        '--ref',
        'b',
        '-f',
        'fixture_components=approval-card',
        '-f',
        `chef_candidate=${head}`,
      ],
    ]);
    expect(calls).toContainEqual(['git', '-c', 'core.fsmonitor=false', 'status', '--porcelain']);
  });

  test('a failed required preflight does not dispatch', () => {
    const { dependencies, calls } = fake([]);
    dependencies.preflight = () => {
      throw new Error('lint failed');
    };
    expect(() =>
      run(
        [
          '--ref',
          'b',
          '--fixture-components',
          'approval-card',
          '--required-check',
          'COR-2652:AC1',
          '--head',
          head,
        ],
        dependencies,
      ),
    ).toThrow('lint failed');
    expect(calls.some((call) => call[0] === 'gh')).toBe(false);
  });

  test('passes the explicit candidate worktree to the required preflight', () => {
    const { dependencies } = fake([]);
    let root = '';
    dependencies.preflight = (input) => {
      root = input.root;
    };
    run(
      [
        '--worktree',
        '/candidate-checkout',
        '--ref',
        'b',
        '--fixture-components',
        'approval-card',
        '--required-check',
        'COR-2652:AC1',
        '--head',
        head,
      ],
      dependencies,
    );
    expect(root).toBe('/candidate-checkout');
  });

  test('refuses an unknown slug with the valid ones, before any dispatch', () => {
    const { dependencies, calls } = fake([]);
    expect(() => run(['--fixture-components', 'approval-crad'], dependencies)).toThrow(
      /unknown component slugs: approval-crad\. Known slugs: approval-card, description-list, terminal/,
    );
    expect(calls.some((call) => call[0] === 'gh')).toBe(false);
  });

  test('refuses a spec or file that is not one the workflow accepts', () => {
    const { dependencies } = fake([], ['tests/e2e/a.spec.ts']);
    expect(() => run(['--fixture-spec', 'scripts/other.ts'], dependencies)).toThrow(UsageError);
    expect(() => run(['--e2e-spec', 'tests/e2e/missing.spec.ts'], dependencies)).toThrow(
      /End-to-end spec/,
    );
    expect(() =>
      run(['--unit-workspace', 'components/nope', '--unit-path', 'a.test.ts'], dependencies),
    ).toThrow(/Unit workspace/);
    expect(() => run(['--unit-path', 'a.test.ts'], dependencies)).toThrow(/Unit workspace/);
  });

  test('accepts existing explicit specs and unit files', () => {
    const { dependencies } = fake(
      [],
      [
        'applications/interborough/tests/e2e/a.spec.ts',
        'components/core/package.json',
        'components/core/src/a.test.ts',
      ],
    );
    const result = run(
      [
        '--dry-run',
        '--ref',
        'b',
        '--e2e-spec',
        'tests/e2e/a.spec.ts',
        '--unit-workspace',
        'components/core',
        '--unit-path',
        'src/a.test.ts',
      ],
      dependencies,
    );
    expect(result.output).toContain('e2e_specs=tests/e2e/a.spec.ts');
    expect(result.output).toContain(
      `unit_lanes=[{"workspace":"components/core","paths":["src/a.test.ts"],"config":""}]`,
    );
  });

  test('dispatches with no input when the diff reaches no browser or unit file, for the lint and type-check job', () => {
    const { dependencies, calls } = fake(['packages/bureau/src/table-cell.ts']);
    const result = run(['--ref', 'b', '--dry-run'], dependencies);
    expect(result.output).toContain('only lint and type-check');
    const planned = JSON.parse(run(['--ref', 'b', '--dry-run', '--json'], dependencies).output);
    expect(calls.filter((call) => call[0] === 'gh')).toEqual([]);
    expect([planned.command]).toEqual([
      [
        'gh',
        'workflow',
        'run',
        'targeted-checks.yml',
        '--ref',
        'b',
        '-f',
        `plan_digest=${landingPlan(['packages/bureau/src/table-cell.ts']).digest}`,
      ],
    ]);
  });
});

describe('the workflow and the manifest', () => {
  test('qualification trusts only its checked-out workspace before making worktrees', async () => {
    const workflow = await Bun.file(
      new URL('../../.github/workflows/targeted-checks.yml', import.meta.url),
    ).text();
    const job = workflow.slice(
      workflow.indexOf('\n  cor-2653-qualification:'),
      workflow.indexOf('\n  unit:'),
    );
    const trust = 'git config --global --add safe.directory "$GITHUB_WORKSPACE"';
    expect(job).toContain(trust);
    expect(job.indexOf(trust)).toBeLessThan(
      job.indexOf('bun scripts/chef/cor-2653-qualification.ts'),
    );
    expect(job).not.toContain('safe.directory "*"');
  });

  test('qualification runs cannot acquire a targeted landing name even with a digest', async () => {
    const workflow = await Bun.file(
      new URL('../../.github/workflows/targeted-checks.yml', import.meta.url),
    ).text();
    const runName = workflow.split('\n').find((line) => line.startsWith('run-name:'));
    expect(runName).toContain(
      "startsWith(inputs.e2e_specs, 'COR-2653-qualification:') && 'COR-2653 qualification'",
    );
    expect(runName?.indexOf('COR-2653 qualification')).toBeLessThan(
      runName?.indexOf('inputs.plan_digest') ?? -1,
    );
  });

  test('buildCommand names every input of targeted-checks.yml', async () => {
    const workflow = await Bun.file(
      new URL('../../.github/workflows/targeted-checks.yml', import.meta.url),
    ).text();
    const command = buildCommand(
      'b',
      {
        fixtureComponents: ['a'],
        fixtureSpecs: ['b'],
        e2eSpecs: ['c'],
        unitLanes: [{ workspace: '.', paths: ['e'], config: '' }],
        isolatedLanes: [{ workspace: '.', paths: ['scripts/a.integration.test.ts'], config: '' }],
      },
      'f'.repeat(64),
    );
    for (const argument of command.filter((value) => value.includes('=')))
      expect(workflow).toContain(`      ${argument.split('=')[0]}:`);
  });

  test('the unit job no longer takes the retired single-lane inputs', async () => {
    const workflow = await Bun.file(
      new URL('../../.github/workflows/targeted-checks.yml', import.meta.url),
    ).text();
    for (const retired of ['unit_workspace', 'unit_paths', 'unit_config'])
      expect(workflow).not.toContain(`      ${retired}:`);
  });

  test('the unit lane provisions Chromium from the runner classification', async () => {
    const workflow = Bun.YAML.parse(
      await Bun.file(
        new URL('../../.github/workflows/targeted-checks.yml', import.meta.url),
      ).text(),
    ) as { jobs: { unit: { steps: { id?: string; run?: string; if?: string }[] } } };
    const steps = workflow.jobs.unit.steps;
    const classify = steps.findIndex(({ id }) => id === 'unit-scope');
    const install = steps.findIndex(({ run }) =>
      run?.includes('playwright install --with-deps chromium'),
    );
    expect(classify).toBeGreaterThanOrEqual(0);
    expect(install).toBeGreaterThan(classify);
    expect(steps[classify]?.run).toContain('targeted-unit.sh --classify');
    expect(steps[install]?.if).toContain('steps.unit-scope.outputs.curated');
  });

  // The slugs come from the generated manifest the suite reads, not a copy of its fixture roots:
  // a glob of those roots lost `terminal` when the terminal package took over its fixtures.
  test('the slugs are the generated manifest entries, at the path prepare-manifest writes', () => {
    const directory = mkdtempSync(join(tmpdir(), 'targeted-run-manifest-'));
    const path = join(directory, 'manifest.json');
    writeFileSync(
      path,
      JSON.stringify({ digest: 'x', entries: [{ slug: 'terminal' }, { slug: 'button' }] }),
    );
    try {
      expect([...manifestSlugs(path)].toSorted()).toEqual(['button', 'terminal']);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    expect(MANIFEST_PATH).toBe(join(defaultManifestLayout.outputDirectory, 'manifest.json'));
  });
});
