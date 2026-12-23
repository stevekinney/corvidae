import { describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rejectionOf } from '../../testing/testing/src/helpers/promise-outcome.ts';
import type { Manifest } from '../affected-tests-manifest.ts';
import { computedPathSpecs, computedPathTests } from '../computed-path-tests.ts';
import {
  broaderObligations,
  diffSize,
  directManifest,
  directTests,
  FILE_LIMIT,
  FIXTURE_SPEC_LIMIT,
  fixtureSpecAdvice,
  laneAdmits,
  launchesBrowser,
  LINE_LIMIT,
  planSteps,
  prettierReadable,
  readScriptTests,
  run,
  runChecks,
  sizeWarnings,
  touchesRootTypecheck,
  UsageError,
  workspaceOf,
  type FocusedDependencies,
  type WorkspaceReference,
} from './focused-checks.ts';
import { isolatedReceiptProblems } from './isolated-receipt.ts';
import type { Runner } from './process-runner.ts';

test('design review documents scoped CI merge evidence, nightly suites and one named local capture', () => {
  const root = new URL('../../.agents/skills/design-review/', import.meta.url);
  for (const file of ['SKILL.md', 'references/capture.md']) {
    const documentation = readFileSync(new URL(file, root), 'utf8');
    expect(documentation).toContain('hosted scoped comparison');
    expect(documentation).toContain('scheduled `main.yml`');
    expect(documentation).toContain("bun scripts/design-review-capture.ts --grep '<named spec>'");
  }
  const capture = readFileSync(new URL('references/capture.md', root), 'utf8');
  expect(capture).toContain(
    'gh workflow run design-review-compare.yml --ref <branch> -f ref=<sha> -f specification=<name.spec.ts>',
  );
});

const workspaces: WorkspaceReference[] = [
  { name: '@lostgradient/weft', directory: 'packages/weft' },
  { name: '@lostgradient/operative', directory: 'packages/operative' },
  { name: '@lostgradient/testing', directory: 'testing/testing' },
  { name: '@lostgradient/examples', directory: 'components/examples' },
];

const planInput = (changed: string[]) => ({
  changed,
  existing: changed,
  workspaces,
  base: 'abc123',
});

const names = (changed: string[]) => planSteps(planInput(changed)).map((step) => step.name);

describe('workspaceOf', () => {
  test('picks the owning workspace and nothing for root or unrelated files', () => {
    expect(workspaceOf('packages/weft/src/a.ts', workspaces)?.name).toBe('@lostgradient/weft');
    expect(workspaceOf('components/examples/x.ts', workspaces)?.name).toBe(
      '@lostgradient/examples',
    );
    expect(workspaceOf('scripts/chef/a.ts', workspaces)).toBeUndefined();
    expect(workspaceOf('packages/weft-other/a.ts', workspaces)).toBeUndefined();
    expect(workspaceOf('package.json', workspaces)).toBeUndefined();
  });
});

describe('touchesRootTypecheck', () => {
  test('is true for root files and scripts, false inside other directories', () => {
    expect(touchesRootTypecheck('turbo.json')).toBe(true);
    expect(touchesRootTypecheck('scripts/chef/a.ts')).toBe(true);
    expect(touchesRootTypecheck('packages/weft/a.ts')).toBe(false);
  });
});

describe('broader obligations', () => {
  test('keeps the provider audit pending and names excluded browser tests', () => {
    expect(broaderObligations(['scripts/a.integration.test.ts'])).toEqual([
      expect.stringContaining('Full CI remains required'),
      expect.stringContaining('scripts/a.integration.test.ts require provider browser execution'),
    ]);
  });
});

describe('planSteps', () => {
  test('a scripts change adds the root type-check and no turbo step', () => {
    expect(names(['scripts/chef/a.ts'])).toEqual(['prettier', 'lint:root', 'typecheck:root']);
  });

  test('one turbo step filters every changed workspace once, in name order, and no dependents', () => {
    const turbo = planSteps(
      planInput([
        'packages/weft/a.ts',
        'packages/weft/b.ts',
        'packages/operative/a.ts',
        'components/examples/a.ts',
      ]),
    ).find((step) => step.name === 'turbo');
    expect(turbo?.command).toEqual([
      'bunx',
      'turbo',
      'run',
      'lint',
      'typecheck',
      '--concurrency=2',
      '--filter=@lostgradient/examples',
      '--filter=@lostgradient/operative',
      '--filter=@lostgradient/weft',
    ]);
  });

  test('the root type-check runs directly', () => {
    const step = planSteps(planInput(['scripts/chef/a.ts'])).find(
      (candidate) => candidate.name === 'typecheck:root',
    );
    expect(step?.command).toEqual(['bun', 'run', 'typecheck:root']);
  });

  test('prettier takes only files that exist, and is skipped when none do', () => {
    const steps = planSteps({
      ...planInput(['a.ts', 'gone.ts']),
      existing: ['a.ts'],
    });
    expect(steps[0]?.command).toEqual(['bunx', 'prettier', '--check', '--ignore-unknown', 'a.ts']);
    expect(planSteps({ ...planInput(['gone.ts']), existing: [] })[0]?.name).toBe('lint:root');
  });

  test('the test lanes read the direct manifest, and the isolated lanes only when selected', () => {
    const direct = { digest: 'dig', filters: ['@lostgradient/weft'], root: true, isolated: false };
    const quick = planSteps({ ...planInput(['a.ts']), direct }).filter((step) =>
      step.name.startsWith('tests'),
    );
    expect(quick).toEqual([
      {
        name: 'tests',
        command: [
          'env',
          'CORVIDAE_TEST_SELECTION=dig',
          'bunx',
          'turbo',
          'run',
          'test',
          '--filter=@lostgradient/weft',
        ],
      },
      {
        name: 'tests:root',
        command: [
          'env',
          'CORVIDAE_TEST_SELECTION=dig',
          'bunx',
          'turbo',
          'run',
          'test:self',
          '--filter=//',
        ],
      },
    ]);
    const both = planSteps({ ...planInput(['a.ts']), direct: { ...direct, isolated: true } });
    expect(both.map((step) => step.name).filter((name) => name.startsWith('tests'))).toEqual([
      'tests',
      'tests:root',
      'tests:isolated',
      'tests:root:isolated',
    ]);
    expect(both.at(-1)?.command.slice(-3)).toEqual([
      'test:self:slow',
      '--filter=//',
      '--concurrency=1',
    ]);
  });

  test('no direct test plans no test step, and never the dependency graph', () => {
    expect(names(['packages/weft/src/a.ts'])).toEqual(['prettier', 'lint:root', 'turbo']);
    const direct = { digest: 'd', filters: ['x'], root: true, isolated: true };
    const commands = planSteps({ ...planInput(['a.ts']), direct }).map((s) => s.command.join(' '));
    expect(commands.some((command) => command.includes('affected-tests'))).toBe(false);
  });
});

describe('direct test selection', () => {
  const present = (...paths: string[]) => {
    const known = new Set(paths);
    return (path: string) => known.has(path);
  };

  test('a changed source file selects its sibling tests, in its directory and with its stem', () => {
    const exists = present(
      'packages/weft/src/a.ts',
      'packages/weft/src/a.test.ts',
      'packages/weft/src/a.integration.test.ts',
      'packages/weft/src/b.test.ts',
      'packages/weft/other/a.test.ts',
    );
    expect(directTests(['packages/weft/src/a.ts'], exists)).toEqual([
      'packages/weft/src/a.integration.test.ts',
      'packages/weft/src/a.test.ts',
    ]);
  });

  test('a changed test file selects itself, and a deleted or documentation file selects nothing', () => {
    const exists = present('scripts/x.test.ts', 'scripts/x.test.ts', 'scripts/y.test.ts');
    expect(directTests(['scripts/x.test.ts', 'gone.ts', 'scripts/y.md'], exists)).toEqual([
      'scripts/x.test.ts',
    ]);
  });

  test('a governed process document selects the tests that guard it', () => {
    const documents = [
      'AGENTS.md',
      '.agents/skills/chef/SKILL.md',
      '.agents/skills/chef/references/planning-and-routing.md',
      '.claude/agents/chef-worker.md',
      '.codex/agents/chef-worker.toml',
    ];
    // The selection is derived from what each test's source names, so a new document test joins it.
    const scriptTests = new Map([
      ['scripts/process-docs-budget.test.ts', "readFileSync('AGENTS.md'); '.agents/skills/chef'"],
      ['scripts/process-docs-moved-rules.test.ts', "read('AGENTS.md')"],
      ['scripts/process-docs-references.test.ts', "'.claude/agents' '.codex/agents'"],
      ['scripts/chef/future-document.integration.test.ts', "'.codex/agents/chef-worker.toml'"],
      ['scripts/chef/unrelated.test.ts', 'nothing about documents'],
    ]);
    const exists = present(...documents, ...scriptTests.keys(), 'README.md');
    expect(directTests(['AGENTS.md'], exists, scriptTests)).toEqual([
      'scripts/process-docs-budget.test.ts',
      'scripts/process-docs-moved-rules.test.ts',
    ]);
    expect(directTests(['.codex/agents/chef-worker.toml'], exists, scriptTests)).toEqual([
      'scripts/chef/future-document.integration.test.ts',
      'scripts/process-docs-references.test.ts',
    ]);
    expect(directTests(['.agents/skills/chef/SKILL.md'], exists, scriptTests)).toEqual([
      'scripts/process-docs-budget.test.ts',
    ]);
    for (const path of documents)
      expect(directTests([path], exists, scriptTests).length, path).toBeGreaterThan(0);
    expect(
      directTests(['documentation/repository/guards.md', 'README.md'], exists, scriptTests),
    ).toEqual([]);
    expect(directTests(['AGENTS.md'], (path) => path !== 'AGENTS.md', scriptTests)).toEqual([]);
  });

  test('a change selects the fast-lane tests that read it by a computed path, never the isolated ones', () => {
    const testPaths = [
      'components/core/src/api-contract.test.ts',
      'components/core/src/convention.slow.test.ts',
      'packages/weft/src/a.test.ts',
    ];
    const exists = present(
      'components/data-list/src/components/data-list/data-list.types.ts',
      ...testPaths,
    );
    expect(
      directTests(
        ['components/data-list/src/components/data-list/data-list.types.ts'],
        exists,
        new Map(),
        testPaths,
      ),
    ).toEqual(['components/core/src/api-contract.test.ts']);
    expect(directTests(['packages/weft/src/b.ts'], exists, new Map(), testPaths)).toEqual([]);
    // A listed test that is gone selects nothing.
    expect(
      directTests(
        ['components/core/src/index.ts'],
        present('components/core/src/index.ts', 'components/core/src/convention.slow.test.ts'),
        new Map(),
        testPaths,
      ),
    ).toEqual([]);
  });

  // Each change that turned `main` red on 2026-11-28 and 2026-11-29 with the focused checks green,
  // and the test it broke: the focused checks now run that test.
  test.each([
    [
      'components/form-section/src/components/form-section/form-section.types.ts',
      'components/core/src/api-contract.test.ts',
    ],
    [
      'components/empty-state/src/components/empty-state/empty-state.meta.json',
      'components/core/src/manifest.test.ts',
    ],
    [
      'components/data-list/src/components/stacked-list-item/stacked-list-item.css',
      'components/examples/src/components/skeleton/skeleton-footprint.test.ts',
    ],
    [
      'components/tokens/src/tokens/sets/semantic.tokens.json',
      'applications/interborough/tests/source-styles.test.ts',
    ],
    [
      'components/tokens/src/tokens/themes/light.tokens.json',
      'applications/playground/src/shell-app/theme-color-editors.test.ts',
    ],
    [
      'applications/interborough/tests/e2e/31-reviews.spec.ts',
      'applications/interborough/scripts/design-review-capture.test.ts',
    ],
    [
      'components/quota-meter/src/components/quota-meter/quota-meter.examples.json',
      'packages/component-tooling/scripts/lib/metadata-files.test.ts',
    ],
    ['package.json', 'scripts/chef/text-guards.test.ts'],
    ['package.json', 'scripts/owner-rules.test.ts'],
    [
      'applications/interborough/src/routes/agents/agent-detail.svelte',
      'applications/interborough/src/routes/agents/agent-pages.test.ts',
    ],
    [
      'applications/interborough/src/routes/agents/agent-hooks.svelte',
      'applications/interborough/src/routes/agents/agent-tabs.test.ts',
    ],
    [
      'applications/interborough/src/routes/agent-editor/agent-editor-state.svelte.ts',
      'applications/interborough/src/routes/agent-editor/agent-editor-new-form.test.ts',
    ],
    [
      'applications/interborough/src/routes/agent-editor/agent-editor-models.ts',
      'applications/interborough/src/routes/agent-editor/agent-editor-model-field.test.ts',
    ],
    [
      'applications/interborough/src/routes/agent-editor/agent-editor-state.svelte.ts',
      'applications/interborough/src/routes/agent-editor/agent-try-drawer.test.ts',
    ],
  ])('a change to %s runs %s', (changed, broken) => {
    const root = join(import.meta.dir, '../..');
    const exists = (path: string) => existsSync(join(root, path));
    expect(exists(broken), broken).toBe(true);
    expect(directTests([changed], exists, new Map(), [broken])).toContain(broken);
  });

  describe('the Bureau operation contract (COR-2928)', () => {
    const root = join(import.meta.dir, '../..');
    const exists = (path: string) => existsSync(join(root, path));
    const bureau = 'packages/bureau/src/http';
    const host = 'applications/interborough/src/host';
    const contractTests = [
      `${bureau}/wire-golden.test.ts`,
      `${bureau}/operation-descriptions.test.ts`,
      `${bureau}/bureau-handler-authorization.test.ts`,
      `${bureau}/workspace-privacy.test.ts`,
      `${host}/scope-gate.test.ts`,
      `${host}/scope-classification.test.ts`,
    ];
    const select = (changed: string[]) => directTests(changed, exists, new Map(), contractTests);

    test.each([
      // COR-2428: the new `addreference` operation and the `modelClass` field both live here.
      `${bureau}/management/agent-definitions-operations.ts`,
      `${bureau}/management/management-schemas.ts`,
      `${bureau}/create-bureau-handler.ts`,
      `${bureau}/workspace-projection-fields.json`,
      'packages/bureau/src/bureau-events-operation.ts',
    ])(
      'a change to %s selects the wire, description, authorization, privacy and host scope tests',
      (changed) => {
        for (const path of contractTests) expect(exists(path), path).toBe(true);
        expect(select([changed])).toEqual(expect.arrayContaining(contractTests));
      },
    );

    test('names why each is selected, with the command that regenerates a stale golden', () => {
      const reasons = computedPathTests(
        [`${bureau}/management/agent-definitions-operations.ts`],
        contractTests,
      ).map((selection) => selection.reason);
      expect(reasons.length).toBe(contractTests.length);
      expect(reasons.join('\n')).toContain('bun scripts/update-wire-golden.ts');
    });

    test('the specification lookup reads a pattern rule, and a Bureau change arms it without throwing', () => {
      expect(() =>
        computedPathSpecs([`${bureau}/management/agent-definitions-operations.ts`], () => true),
      ).not.toThrow();
    });

    test('a Bureau change outside the operation contract leaves the group out', () => {
      for (const changed of [
        'packages/bureau/src/agent-catalog.ts',
        `${bureau}/management/agent-definitions-operations.test.ts`,
        `${bureau}/management/agent-definitions-fixtures.test-support.ts`,
      ])
        expect(
          select([changed]).filter((path) => contractTests.includes(path)),
          changed,
        ).toEqual([]);
    });
  });

  test('a rendered Agent route change selects the neighboring Agent route tests, and an unrelated route none (COR-2926)', () => {
    const root = join(import.meta.dir, '../..');
    const exists = (path: string) => existsSync(join(root, path));
    const routes = 'applications/interborough/src/routes';
    const testPaths = [
      `${routes}/agents/agent-pages.test.ts`,
      `${routes}/agents/agent-tabs.test.ts`,
      `${routes}/agent-editor/agent-editor-new-form.test.ts`,
      `${routes}/agent-editor/agent-editor-model-field.test.ts`,
      `${routes}/agent-editor/agent-editor-tool-picker.test.ts`,
      `${routes}/agent-editor/agent-try-drawer.test.ts`,
    ];
    for (const path of testPaths) expect(exists(path), path).toBe(true);
    const select = (changed: string[]) => directTests(changed, exists, new Map(), testPaths);
    // The COR-2427 header and Hooks tab changes, which left both tests unrun and red on main.
    expect(select([`${routes}/agents/agent-hooks.svelte`])).toEqual([
      `${routes}/agents/agent-pages.test.ts`,
      `${routes}/agents/agent-tabs.test.ts`,
    ]);
    // Initial model selection reaches the create, picker and Try before save witnesses.
    expect(select([`${routes}/agent-editor/agent-editor-state.svelte.ts`])).toEqual(
      expect.arrayContaining([
        `${routes}/agent-editor/agent-editor-new-form.test.ts`,
        `${routes}/agent-editor/agent-editor-model-field.test.ts`,
        `${routes}/agent-editor/agent-editor-tool-picker.test.ts`,
        `${routes}/agent-editor/agent-try-drawer.test.ts`,
      ]),
    );
    // Siblings aside, an unrelated route selects none of the Agent group.
    for (const changed of [
      `${routes}/schedules/schedule-list.svelte`,
      `${routes}/agent-editor/agent-editor-copy.ts`,
    ])
      expect(select([changed]).filter((path) => testPaths.includes(path))).toEqual([]);
  });

  test('the repository document tests are picked up when a governed document changes', () => {
    const tests = readScriptTests(join(import.meta.dir, '../..'));
    const selected = directTests(['AGENTS.md'], () => true, tests);
    for (const name of [
      'scripts/process-docs-budget.test.ts',
      'scripts/process-docs-references.test.ts',
    ])
      expect(selected, name).toContain(name);
  });

  test('a component file selects the test beside it', () => {
    const exists = present('c/a.svelte', 'c/a.test.ts', 'c/a.svelte.test.ts');
    expect(directTests(['c/a.svelte'], exists)).toEqual(['c/a.test.ts']);
  });

  test('an unrelated workspace is not selected', () => {
    const manifest = directManifest(
      directTests(
        ['packages/weft/src/a.ts'],
        present(
          'packages/weft/src/a.ts',
          'packages/weft/src/a.test.ts',
          'packages/operative/src/a.test.ts',
        ),
      ),
      workspaces,
    );
    expect(manifest?.filters).toEqual(['@lostgradient/weft']);
    expect(manifest?.root).toBe(false);
    expect(manifest?.manifest.workspaces).toEqual({
      'packages/weft': { mode: 'partial', files: ['src/a.test.ts'] },
    });
  });

  test('root tests stay root-relative, isolated ones are noted, browser fixtures are left to CI', () => {
    const manifest = directManifest(
      [
        'components/examples/browser/fixture-support/scripts/z.test.ts',
        'scripts/chef/a.integration.test.ts',
        'scripts/chef/a.test.ts',
      ],
      workspaces,
    );
    expect(manifest).toMatchObject({ filters: [], root: true, isolated: true });
    expect(manifest?.manifest.workspaces).toEqual({
      '.': {
        mode: 'partial',
        files: ['scripts/chef/a.integration.test.ts', 'scripts/chef/a.test.ts'],
      },
    });
    expect(
      directManifest(['components/examples/browser/fixture-support/scripts/z.test.ts'], workspaces),
    ).toBeUndefined();
  });
});

describe('fixture spec advice', () => {
  const specs = new Map([
    ['components/core/browser/tests/citation.playwright.ts', 'test("Citation rows")'],
    [
      'components/core/browser/tests/chat-harness.playwright.ts',
      'await page.locator(".cinder-citation"); // the Citation list',
    ],
    ['components/core/browser/tests/chat-claim-sources.playwright.ts', 'test("claims")'],
    ['components/core/browser/tests/banner-glyph-alignment.playwright.ts', 'test("glyph")'],
    ['components/core/browser/tests/button-group-joins.playwright.ts', 'test("joins")'],
    ['components/core/browser/tests/components.playwright.ts', 'runFixtureSweep()'],
    ['components/core/browser/tests/markdown-editor-toolbar.playwright.ts', 'test("toolbar")'],
  ]);
  const cinder = (name: string, file = `${name}.svelte`) =>
    `components/core/src/components/${name}/${file}`;

  test('is silent for a change outside Cinder, Chat and Editor source', () => {
    expect(fixtureSpecAdvice(['packages/weft/src/a.ts', 'scripts/a.ts'], specs)).toBeUndefined();
  });

  test('is silent for a change to tests and documents alone', () => {
    const changed = [cinder('citation', 'citation.test.ts'), cinder('citation', 'README.md')];
    expect(fixtureSpecAdvice(changed, specs)).toBeUndefined();
  });

  test('names the specs whose file or source names a changed Cinder component, without the sweep', () => {
    const advice = fixtureSpecAdvice([cinder('citation')], specs);
    expect(advice).toContain(
      'bun scripts/chef/targeted-run.ts --fixture-spec components/core/browser/tests/chat-harness.playwright.ts --fixture-spec components/core/browser/tests/citation.playwright.ts',
    );
    expect(advice).not.toContain('playwright test');
  });

  test('matches a file name on whole words, so butt is not button', () => {
    expect(fixtureSpecAdvice([cinder('butt')], specs)).toContain('which no fixture spec names');
    expect(fixtureSpecAdvice([cinder('button-group')], specs)).toContain(
      'button-group-joins.playwright.ts',
    );
  });

  test('names a Chat change by the specs with chat in their file name', () => {
    const advice = fixtureSpecAdvice(['components/chat/src/lib/components/chat/chat.css'], specs);
    expect(advice).toContain(
      '--fixture-spec components/core/browser/tests/chat-claim-sources.playwright.ts --fixture-spec components/core/browser/tests/chat-harness.playwright.ts',
    );
  });

  test('names an Editor change by its component directory', () => {
    const changed = ['components/editor/src/lib/components/markdown-editor/toolbar.svelte'];
    expect(fixtureSpecAdvice(changed, specs)).toContain(
      '--fixture-spec components/core/browser/tests/markdown-editor-toolbar.playwright.ts',
    );
  });

  test('scopes shared Cinder styles, tokens and code to affected fixture slugs in CI', () => {
    for (const path of [
      'components/core/src/styles/foundation.css',
      'components/core/src/tokens/space.ts',
      'components/core/src/_internal/frame.svelte',
      'components/foundation/src/styles/foundation.css',
      'components/foundation/src/_internal/frame.svelte',
    ]) {
      const advice = fixtureSpecAdvice([path, cinder('citation')], specs);
      expect(advice).toContain(
        'bun scripts/chef/targeted-run.ts --fixture-components <affected-slug>[,<affected-slug>...]',
      );
      expect(advice).toContain('comma-separated affected fixture slugs');
      expect(advice).toContain('scheduled `main.yml`');
      expect(advice).not.toContain('--fixture-spec');
      expect(advice).not.toContain('playwright test');
    }
  });

  test('names affected Cinder slugs when the selected specs exceed the limit', () => {
    const many = new Map(
      Array.from({ length: FIXTURE_SPEC_LIMIT + 1 }, (_, index) => [
        `components/core/browser/tests/card-${index}.playwright.ts`,
        '',
      ]),
    );
    const advice = fixtureSpecAdvice([cinder('card')], many);
    expect(advice).toContain(`which ${FIXTURE_SPEC_LIMIT + 1} fixture specs name`);
    expect(advice).toContain('bun scripts/chef/targeted-run.ts --fixture-components card`');
    expect(advice).not.toContain('playwright test');
    const atLimit = new Map([...many].slice(0, FIXTURE_SPEC_LIMIT));
    expect(fixtureSpecAdvice([cinder('card')], atLimit)).toContain(
      '--fixture-spec components/core/browser/tests/card-0.playwright.ts',
    );
  });

  test('gives a component scope template when no spec names the change', () => {
    const advice = fixtureSpecAdvice(['components/chat/src/lib/a.svelte'], new Map());
    expect(advice).toContain('which no fixture spec names');
    expect(advice).toContain('--fixture-components <affected-slug>[,<affected-slug>...]');
    expect(advice).not.toContain('playwright test');
  });
});

describe('size warnings', () => {
  test('counts lines outside test files and files together', () => {
    const numstat = ['500\t100\tsrc/a.ts', '900\t0\tsrc/a.test.ts', '-\t-\timage.png'].join('\n');
    expect(diffSize(numstat, new Map([['new.ts', 10]]))).toEqual({ files: 4, codeLines: 610 });
  });

  test('warns above either limit and is quiet at the limits', () => {
    expect(sizeWarnings({ files: FILE_LIMIT, codeLines: LINE_LIMIT })).toEqual([]);
    expect(sizeWarnings({ files: 1, codeLines: LINE_LIMIT + 1 })).toHaveLength(1);
    expect(sizeWarnings({ files: FILE_LIMIT + 1, codeLines: LINE_LIMIT + 1 })).toHaveLength(2);
  });
});

/** A runner answering git and the selection from a table; nothing starts a process. */
function fakeRunner(
  options: {
    changed?: string[];
    untracked?: string[];
    numstat?: string;
    head?: string;
    dirty?: boolean;
  } = {},
): {
  runner: Runner;
  calls: string[][];
} {
  const calls: string[][] = [];
  const runner: Runner = (command) => {
    calls.push(command);
    const text = command.join(' ');
    const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
    if (text.startsWith('git merge-base')) return ok('base-sha\n');
    if (text.startsWith('git diff --name-only')) return ok((options.changed ?? []).join('\n'));
    if (text.startsWith('git ls-files')) return ok((options.untracked ?? []).join('\n'));
    if (text.startsWith('git diff --numstat'))
      return ok(
        options.numstat ?? (options.changed ?? []).map((path) => `1\t0\t${path}`).join('\n'),
      );
    if (text === 'git rev-parse --show-toplevel') return ok('/repo\n');
    if (text === 'git rev-parse HEAD') return ok(`${options.head ?? 'c'.repeat(40)}\n`);
    if (text === 'git status --porcelain') return ok(options.dirty === true ? ' M a.ts\n' : '');
    return { code: 1, stdout: '', stderr: `unexpected ${text}` };
  };
  return { runner, calls };
}

function dependencies(
  runner: Runner,
  exitCodes: Record<string, number> = {},
): FocusedDependencies & { executed: string[] } {
  const executed: string[] = [];
  return {
    runner,
    executed,
    execute: (command) => {
      const text = command.join(' ');
      executed.push(text);
      const hit = Object.entries(exitCodes).find(([key]) => text.includes(key));
      return hit?.[1] ?? 0;
    },
    // Every changed file and its plain sibling test exist; isolated siblings only when named.
    exists: (path) => !path.includes('.slow.') && !path.includes('.integration.'),
    writeSelection: () => 'digest',
    readText: () => 'a\nb\n',
    workspaces: () => workspaces,
    fixtureSpecs: () => new Map(),
    scriptTests: () => new Map(),
    testPaths: () => [],
    log: () => {},
    // The fake root `/repo` has no `tmp/`; the saved-result tests below use the real writer.
    saved: { begin: () => {}, complete: () => {} },
  };
}

describe('runChecks', () => {
  const options = { base: 'origin/main', json: false, dryRun: false };

  test('leaves routine PR root lint to hosted CI and keeps direct tests', async () => {
    const { runner } = fakeRunner({ changed: ['packages/weft/src/a.ts'] });
    const deps = dependencies(runner);
    const result = await runChecks('/repo', { ...options, pullRequest: true }, deps);
    expect(result.code).toBe(0);
    expect(deps.executed).toEqual([
      expect.stringContaining('prettier --check'),
      expect.stringContaining('turbo run lint typecheck'),
      expect.stringContaining('turbo run test'),
    ]);
    expect(result.output).toContain('pending broader obligation: lint:root on the pull request');
  });

  describe('the delivery receipt for a directly edited isolated test (COR-2918)', () => {
    const head = 'c'.repeat(40);
    const slow = 'packages/weft/src/a.slow.test.ts';
    const integration = 'scripts/chef/a.integration.test.ts';
    const receiptOf = async (
      changed: string[],
      exitCodes: Record<string, number> = {},
      extra: Parameters<typeof fakeRunner>[0] = {},
      flags: Partial<{ dryRun: boolean; noTests: boolean }> = {},
    ) => {
      const { runner } = fakeRunner({ changed, ...extra });
      const deps = {
        ...dependencies(runner, exitCodes),
        exists: () => true,
        testPaths: () => changed,
      };
      const result = await runChecks('/repo', { ...options, json: true, ...flags }, deps);
      return { result, parsed: JSON.parse(result.output), deps };
    };

    test('an edited slow test and an edited integration test are named with their stages and exits', async () => {
      const { parsed, result } = await receiptOf([slow, integration]);
      expect(result.code).toBe(0);
      expect(parsed.receipt).toMatchObject({
        commit: head,
        clean: true,
        isolatedTests: [
          { path: slow, stage: 'tests:isolated' },
          { path: integration, stage: 'tests:root:isolated' },
        ],
        stages: [
          { name: 'tests:isolated', exitCode: 0 },
          { name: 'tests:root:isolated', exitCode: 0 },
        ],
      });
      expect(isolatedReceiptProblems(parsed.receipt, head)).toEqual([]);
    });

    test('a root integration is admitted only when the owning test:self:slow invocation selects it', async () => {
      const rootPackage = readFileSync(join(import.meta.dir, '../../package.json'), 'utf8');
      const { runner } = fakeRunner({ changed: [integration] });
      const result = await runChecks(
        '/repo',
        { ...options, json: true },
        {
          ...dependencies(runner),
          exists: () => true,
          testPaths: () => [integration],
          readText: (path) => (path === 'package.json' ? rootPackage : 'a\nb\n'),
        },
      );
      const { receipt } = JSON.parse(result.output);
      expect(receipt.isolatedTests).toEqual([
        { path: integration, stage: 'tests:root:isolated', admitted: true },
      ]);
      expect(isolatedReceiptProblems(receipt, head)).toEqual([]);
    });

    test('a failing isolated stage cannot read as a passing receipt', async () => {
      const { parsed, result } = await receiptOf([slow], { 'test:slow': 1 });
      expect(result.code).toBe(1);
      expect(isolatedReceiptProblems(parsed.receipt, head)).toEqual([
        `${slow}: tests:isolated exited 1`,
      ]);
    });

    test('a dry run, --no-tests, a dirty tree and another commit all fail the receipt, each for its own reason', async () => {
      const dry = await receiptOf([slow], {}, {}, { dryRun: true });
      expect(dry.parsed.receipt.stages).toEqual([{ name: 'tests:isolated', exitCode: null }]);
      expect(isolatedReceiptProblems(dry.parsed.receipt, head)).toEqual([
        `${slow}: tests:isolated has no exit code (planned, not run)`,
      ]);
      const skipped = await receiptOf([slow], {}, {}, { noTests: true });
      expect(skipped.parsed.receipt.isolatedTests).toEqual([
        { path: slow, stage: 'tests:isolated' },
      ]);
      expect(skipped.parsed.receipt.stages).toEqual([]);
      expect(isolatedReceiptProblems(skipped.parsed.receipt, head)).toEqual([
        `${slow}: no tests:isolated result in the receipt`,
      ]);
      const dirty = await receiptOf([slow], {}, { dirty: true });
      expect(dirty.parsed.receipt.clean).toBe(false);
      expect(isolatedReceiptProblems(dirty.parsed.receipt, head)).toEqual([
        `${slow}: the working tree was not clean at ${head}`,
      ]);
      const { parsed } = await receiptOf([slow]);
      expect(isolatedReceiptProblems(parsed.receipt, 'd'.repeat(40))).toEqual([
        `${slow}: the receipt is for ${head}, not ${'d'.repeat(40)}`,
      ]);
    });

    test('the COR-2427 conformance test routes through the planner to the isolated stage', async () => {
      const conformance = 'packages/bureau/src/http/ag-ui-conformance.slow.test.ts';
      const { runner } = fakeRunner({ changed: [conformance] });
      const result = await runChecks(
        '/repo',
        { ...options, json: true },
        {
          ...dependencies(runner),
          exists: () => true,
          testPaths: () => [conformance],
          workspaces: () => [
            ...workspaces,
            { name: '@lostgradient/bureau', directory: 'packages/bureau' },
          ],
        },
      );
      const { receipt } = JSON.parse(result.output);
      expect(receipt.isolatedTests).toEqual([{ path: conformance, stage: 'tests:isolated' }]);
      expect(isolatedReceiptProblems(receipt, head)).toEqual([]);
    });

    test('an unreadable commit gives a receipt that vouches for nothing', async () => {
      const { runner } = fakeRunner({ changed: [slow] });
      const unreadable: Runner = (command, runOptions) =>
        command.join(' ') === 'git rev-parse HEAD'
          ? { code: 128, stdout: '', stderr: 'fatal' }
          : runner(command, runOptions);
      const result = await runChecks(
        '/repo',
        { ...options, json: true },
        { ...dependencies(unreadable), exists: () => true, testPaths: () => [slow] },
      );
      const { receipt } = JSON.parse(result.output);
      expect(receipt.commit).toBe('');
      expect(isolatedReceiptProblems(receipt, head)).not.toEqual([]);
    });

    test('an ordinary change lists no isolated test and plans the same steps as before', async () => {
      const { parsed, deps } = await receiptOf(['packages/weft/src/b.test.ts']);
      expect(parsed.receipt.isolatedTests).toEqual([]);
      expect(parsed.receipt.stages).toEqual([]);
      expect(deps.executed.some((command) => command.includes('test:slow'))).toBe(false);
      expect(isolatedReceiptProblems(parsed.receipt, head)).toEqual([]);
    });

    test('the text result names each isolated test at the commit with its stage outcome', async () => {
      const { runner } = fakeRunner({ changed: [slow] });
      const result = await runChecks('/repo', options, {
        ...dependencies(runner),
        exists: () => true,
        testPaths: () => [slow],
      });
      expect(result.output).toContain(
        `focused-checks: 1 isolated test(s) at ${head}: ${slow} (tests:isolated: exit 0)`,
      );
    });

    describe('the commit and tree are read before any step runs', () => {
      /** A runner whose HEAD and tree state follow `state`, which a step can change mid-run. */
      const driftingRun = async (drift: (state: { head: string; dirty: boolean }) => void) => {
        const state = { head: head, dirty: false };
        const { runner: base } = fakeRunner({ changed: [slow] });
        const runner: Runner = (command) => {
          const text = command.join(' ');
          if (text === 'git rev-parse HEAD')
            return { code: 0, stdout: `${state.head}\n`, stderr: '' };
          if (text === 'git status --porcelain')
            return { code: 0, stdout: state.dirty ? ' M a.ts\n' : '', stderr: '' };
          return base(command);
        };
        let ran = 0;
        const deps = {
          ...dependencies(runner),
          exists: () => true,
          testPaths: () => [slow],
          // Every step passes; the first one is where the checkout drifts.
          execute: () => {
            ran += 1;
            if (ran === 1) drift(state);
            return 0;
          },
        };
        const result = await runChecks('/repo', { ...options, json: true }, deps);
        return JSON.parse(result.output);
      };

      test('a HEAD that moves mid-run leaves a receipt that vouches for no commit', async () => {
        const parsed = await driftingRun((state) => {
          state.head = 'd'.repeat(40);
        });
        expect(parsed.receipt.commit).toBe('');
        expect(parsed.receipt.clean).toBe(false);
        expect(isolatedReceiptProblems(parsed.receipt, head)).not.toEqual([]);
        expect(isolatedReceiptProblems(parsed.receipt, 'd'.repeat(40))).not.toEqual([]);
      });

      test('a tree that turns dirty mid-run is not reported clean', async () => {
        const parsed = await driftingRun((state) => {
          state.dirty = true;
        });
        expect(parsed.receipt.clean).toBe(false);
        expect(isolatedReceiptProblems(parsed.receipt, head)).not.toEqual([]);
      });

      test('a checkout that holds still keeps the commit it started at', async () => {
        const parsed = await driftingRun(() => {});
        expect(parsed.receipt.commit).toBe(head);
        expect(parsed.receipt.clean).toBe(true);
        expect(isolatedReceiptProblems(parsed.receipt, head)).toEqual([]);
      });
    });

    describe('an isolated test no test:slow invocation admits is not receipted as passed', () => {
      const interborough = {
        name: '@lostgradient/interborough',
        directory: 'applications/interborough',
      };
      const unadmitted = 'applications/interborough/tests/e2e/connect-host.integration.test.ts';
      const admitted = 'applications/interborough/src/host/connect-host.integration.test.ts';
      const packageText = readFileSync(
        join(import.meta.dir, '../../applications/interborough/package.json'),
        'utf8',
      );
      const run = async (changed: string[]) => {
        const { runner } = fakeRunner({ changed });
        const deps = {
          ...dependencies(runner),
          exists: () => true,
          testPaths: () => changed,
          workspaces: () => [...workspaces, interborough],
          readText: (path: string) =>
            path === 'applications/interborough/package.json' ? packageText : 'a\nb\n',
        };
        const result = await runChecks('/repo', { ...options, json: true }, deps);
        return JSON.parse(result.output);
      };

      test('Interborough lanes admit neither invocation for a tests/e2e integration test', async () => {
        const parsed = await run([unadmitted]);
        expect(parsed.receipt.isolatedTests).toEqual([
          { path: unadmitted, stage: 'tests:isolated', admitted: false },
        ]);
        const problems = isolatedReceiptProblems(parsed.receipt, head);
        expect(problems).toHaveLength(1);
        expect(problems[0]).toContain(unadmitted);
        expect(problems[0]).toContain('no test:slow invocation');
        expect(parsed.warnings.join('\n')).toContain(unadmitted);
      });

      test('a test one invocation admits is receipted and passes', async () => {
        const parsed = await run([admitted]);
        expect(parsed.receipt.isolatedTests).toEqual([
          { path: admitted, stage: 'tests:isolated', admitted: true },
        ]);
        expect(isolatedReceiptProblems(parsed.receipt, head)).toEqual([]);
      });

      test('Playground admits discovered isolated files and rejects unrelated paths', async () => {
        const playgroundPackage = readFileSync(
          join(import.meta.dir, '../../applications/playground/package.json'),
          'utf8',
        );
        expect(
          await laneAdmits(
            playgroundPackage,
            'src/playground-server.slow.test.ts',
            'applications/playground',
            'test:slow',
          ),
        ).toBe(true);
        expect(
          await laneAdmits(
            playgroundPackage,
            'src/playground-server.test.ts',
            'applications/playground',
            'test:slow',
          ),
        ).toBe(false);
      });

      test('a workspace whose package.json cannot be read is not judged', async () => {
        const { runner } = fakeRunner({ changed: [slow] });
        const result = await runChecks(
          '/repo',
          { ...options, json: true },
          { ...dependencies(runner), exists: () => true, testPaths: () => [slow] },
        );
        const [entry] = JSON.parse(result.output).receipt.isolatedTests;
        expect(entry).toEqual({ path: slow, stage: 'tests:isolated' });
      });
    });
  });

  test('names the selected direct tests, and the first-run browser spec an editor change needs (COR-2926)', async () => {
    const editor = 'applications/interborough/src/routes/agent-editor/agent-editor-state.svelte.ts';
    const { runner } = fakeRunner({ changed: [editor] });
    const withPaths = {
      ...dependencies(runner),
      testPaths: () => [
        'applications/interborough/src/routes/agent-editor/agent-editor-new-form.test.ts',
      ],
    };
    const result = await runChecks('/repo', options, withPaths);
    expect(result.output).toMatch(
      /\d+ direct test\(s\) selected: .*agent-editor-new-form\.test\.ts/u,
    );
    expect(result.output).toContain(
      'pending broader obligation: applications/interborough/tests/e2e/first-run.spec.ts is related browser evidence',
    );
    const jsonResult = await runChecks('/repo', { ...options, json: true }, withPaths);
    const json = JSON.parse(jsonResult.output);
    expect(json.directTests).toContain(
      'applications/interborough/src/routes/agent-editor/agent-editor-new-form.test.ts',
    );
  });

  test('keeps root Markdown edits focused on the pull request route', () => {
    const changed = ['README.md', 'MIGRATION.md', 'AGENTS.md'];
    expect(
      planSteps({ ...planInput(changed), pullRequest: true }).map((step) => step.name),
    ).toEqual(['prettier']);
    expect(names(changed)).toEqual(['prettier', 'lint:root', 'typecheck:root']);
  });

  test('keeps local root lint for CI and root tooling changes even on the PR route', () => {
    for (const path of [
      'scripts/chef/a.ts',
      '.github/workflows/pull-request.yml',
      'configuration/typescript/base.json',
    ]) {
      expect(
        planSteps({ ...planInput([path]), pullRequest: true }).map((step) => step.name),
      ).toContain('lint:root');
    }
  });

  test('runs every step, keeps going after a failure and names the failed ones', async () => {
    const { runner } = fakeRunner({ changed: ['scripts/chef/a.ts'] });
    const deps = dependencies(runner, { 'lint:root': 1, typecheck: 2 });
    const result = await runChecks('/repo', options, deps);
    expect(deps.executed).toHaveLength(4);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      'focused-checks: 2 passed, 2 failed (lint:root, typecheck:root)',
    );
    expect(result.output).toContain('pending broader obligation');
  });

  test('reports a step ended by a signal as killed, with exit code 3 and not as failed', async () => {
    const { runner } = fakeRunner({ changed: ['scripts/chef/a.ts'] });
    const deps = {
      ...dependencies(runner),
      execute: (command: string[]) => (command.includes('lint:root') ? { signal: 'SIGTERM' } : 0),
    };
    const result = await runChecks('/repo', options, deps);
    expect(result.code).toBe(3);
    expect(result.output).toContain('focused-checks: lint:root: killed by SIGTERM');
    expect(result.output).toContain('3 passed, 0 failed, 1 killed by a signal');
    expect(result.output).not.toContain('(lint:root)');
  });

  test('reports a step with no result as hung with exit code 4, and a signal outranks it', async () => {
    const { runner } = fakeRunner({ changed: ['scripts/chef/a.ts'] });
    const hung = {
      ...dependencies(runner),
      execute: (command: string[]) => (command.includes('lint:root') ? { hung: true as const } : 1),
    };
    const result = await runChecks('/repo', options, hung);
    expect(result.code).toBe(4);
    expect(result.output).toContain('focused-checks: lint:root: hung');
    expect(result.output).toContain('3 failed');
    const both = {
      ...dependencies(runner),
      execute: (command: string[]) =>
        command.includes('lint:root')
          ? { hung: true as const }
          : command.includes('prettier')
            ? { signal: 'SIGKILL' }
            : 0,
    };
    const bothResult = await runChecks('/repo', options, both);
    expect(bothResult.code).toBe(3);
  });

  test('carries the signal and the hang in the --json steps, with ok false', async () => {
    const { runner } = fakeRunner({ changed: ['scripts/chef/a.ts'] });
    const deps = {
      ...dependencies(runner),
      execute: (command: string[]) => (command.includes('lint:root') ? { signal: 'SIGTERM' } : 0),
    };
    const jsonResult = await runChecks('/repo', { ...options, json: true }, deps);
    const parsed = JSON.parse(jsonResult.output) as {
      ok: boolean;
      steps: { name: string; exitCode: number | null; signal?: string }[];
    };
    expect(parsed.ok).toBe(false);
    expect(parsed.steps.find((step) => step.name === 'lint:root')).toMatchObject({
      exitCode: null,
      signal: 'SIGTERM',
    });
  });

  test('leaves the browser-launching test out of every lane, and names the CI command', async () => {
    const { runner } = fakeRunner({
      changed: [
        'testing/testing/src/probe.integration.test.ts',
        'testing/testing/src/c.slow.test.ts',
      ],
    });
    const written: Manifest[] = [];
    const deps = {
      ...dependencies(runner),
      exists: () => true,
      writeSelection: (manifest: Manifest) => (written.push(manifest), 'digest'),
      readText: (path: string) =>
        path.includes('probe') ? 'const browser = await chromium.launch();\n' : 'a\n',
    };
    const result = await runChecks('/repo', options, deps);
    expect(written[0]?.workspaces['testing/testing']?.files).toEqual(['src/c.slow.test.ts']);
    expect(deps.executed.at(-1)).toBe(
      'env CORVIDAE_TEST_SELECTION=digest bunx turbo run test:slow --filter=@lostgradient/testing --concurrency=1',
    );
    expect(result.output).toContain(
      'testing/testing/src/probe.integration.test.ts launch a browser',
    );
    expect(result.output).toContain('only the full `main.yml` CI run does');
    expect(result.code).toBe(0);
  });

  test('keeps a selected test whose browser launch is gated', async () => {
    const { runner } = fakeRunner({ changed: ['packages/weft/src/x.integration.test.ts'] });
    const deps = {
      ...dependencies(runner),
      exists: () => true,
      readText: () =>
        "describe.skipIf(!enabled)('x', () => { chromium.launch({ headless: true }); });",
    };
    await runChecks('/repo', options, deps);
    expect(deps.executed.at(-1)).toContain('test:slow');
  });

  test('recognizes a test that launches a browser', () => {
    expect(launchesBrowser('const b = await chromium.launch();')).toBe(true);
    expect(launchesBrowser('await chromium.launchPersistentContext(dir, {})')).toBe(true);
    expect(launchesBrowser("import type { Page } from 'playwright';")).toBe(false);
  });

  test('exits 0 with a passed summary when every step passes', async () => {
    const { runner } = fakeRunner({ changed: ['packages/weft/a.ts'] });
    const result = await runChecks('/repo', options, dependencies(runner));
    expect(result.code).toBe(0);
    expect(result.output).toContain('focused-checks: 4 passed, 0 failed');
    expect(result.output).toContain('pending broader obligation');
  });

  test('plans against the merge base, runs the direct tests and never the dependency graph', async () => {
    const { runner, calls } = fakeRunner({ changed: ['packages/weft/src/x.integration.test.ts'] });
    const deps = { ...dependencies(runner), exists: () => true };
    await runChecks('/repo', options, deps);
    expect(calls[0]).toEqual(['git', 'merge-base', 'origin/main', 'HEAD']);
    expect(deps.executed.some((command) => command.includes('affected-tests'))).toBe(false);
    expect(deps.executed.at(-1)).toBe(
      'env CORVIDAE_TEST_SELECTION=digest bunx turbo run test:slow --filter=@lostgradient/weft --concurrency=1',
    );
  });

  test('includes untracked files and drops duplicates', async () => {
    const { runner } = fakeRunner({ changed: ['a.ts'], untracked: ['a.ts', 'b.ts'] });
    const dry = await runChecks('/repo', { ...options, dryRun: true }, dependencies(runner));
    expect(dry.output).toContain('prettier: bunx prettier --check --ignore-unknown a.ts b.ts');
  });

  test('--dry-run runs nothing and exits 0', async () => {
    const { runner } = fakeRunner({ changed: ['scripts/a.ts'] });
    const deps = dependencies(runner);
    const result = await runChecks('/repo', { ...options, dryRun: true }, deps);
    expect(deps.executed).toEqual([]);
    expect(result.code).toBe(0);
    expect(result.output).toContain('lint:root: bun run lint:root');
    expect(result.output).toContain('dry run, 4 steps planned');
  });

  test('--no-tests keeps format, lint and type-check and plans no test lane', async () => {
    const { runner } = fakeRunner({ changed: ['scripts/chef/a.ts', 'packages/weft/src/b.ts'] });
    const withTests = dependencies(runner);
    const full = await run(['--dry-run'], withTests, '/repo');
    expect(full.output).toContain('tests:root:');
    const deps = dependencies(runner);
    let written = 0;
    deps.writeSelection = () => {
      written += 1;
      return 'digest';
    };
    const result = await run(['--dry-run', '--no-tests'], deps, '/repo');
    expect(result.code).toBe(0);
    for (const name of ['prettier:', 'lint:root:', 'typecheck:root:', 'turbo:'])
      expect(result.output).toContain(name);
    expect(result.output).not.toMatch(/^ {2}tests/mu);
    expect(result.output).toContain('dry run, 4 steps planned');
    expect(written).toBe(0);
  });

  test('--json reports ok, steps and warnings; an oversized diff warns without failing', async () => {
    const { runner } = fakeRunner({
      changed: ['scripts/a.ts'],
      numstat: `${LINE_LIMIT + 1}\t0\tscripts/a.ts`,
    });
    const result = await runChecks('/repo', { ...options, json: true }, dependencies(runner));
    const parsed = JSON.parse(result.output);
    expect(result.code).toBe(0);
    expect(parsed.ok).toBe(true);
    expect(parsed.steps[0]).toEqual({
      name: 'prettier',
      command: 'bunx prettier --check --ignore-unknown scripts/a.ts',
      exitCode: 0,
    });
    expect(parsed.warnings).toHaveLength(1);
    expect(parsed.warnings[0]).toContain('consider splitting');
  });

  test('a text run prints the warning above the summary', async () => {
    const { runner } = fakeRunner({
      changed: Array.from({ length: FILE_LIMIT + 1 }, (_, index) => `f${index}.md`),
    });
    const result = await runChecks('/repo', options, dependencies(runner));
    expect(result.output.split('\n')[0]).toContain('warning');
    expect(result.code).toBe(0);
  });

  test('a component change warns with its fixture specs and runs no browser step', async () => {
    const { runner } = fakeRunner({
      changed: ['components/citation/src/components/citation/citation.svelte'],
    });
    const deps = {
      ...dependencies(runner),
      fixtureSpecs: () =>
        new Map([['components/citation/browser/tests/citation.playwright.ts', '']]),
    };
    const result = await runChecks('/repo', { ...options, json: true }, deps);
    const parsed = JSON.parse(result.output);
    expect(parsed.warnings).toEqual([
      expect.stringContaining(
        'bun scripts/chef/targeted-run.ts --fixture-spec components/citation/browser/tests/citation.playwright.ts',
      ),
    ]);
    expect(result.output).not.toContain('playwright test');
    expect(deps.executed.some((command) => command.includes('playwright test'))).toBe(false);
    expect(result.code).toBe(0);
  });

  test('an unreadable changed set fails with exit 1', async () => {
    const runner: Runner = () => ({ code: 128, stdout: '', stderr: 'fatal: bad revision' });
    const result = await runChecks('/repo', options, dependencies(runner));
    expect(result.code).toBe(1);
    expect(result.output).toContain('could not read the changed files');
  });
});

describe('run', () => {
  test('rejects unknown options and positionals with a UsageError', async () => {
    const { runner } = fakeRunner();
    expect(await rejectionOf(run(['--nope'], { runner }, '/repo'))).toBeInstanceOf(UsageError);
    expect(await rejectionOf(run(['extra'], { runner }, '/repo'))).toBeInstanceOf(UsageError);
    expect(await rejectionOf(run(['--base'], { runner }, '/repo'))).toBeInstanceOf(UsageError);
  });

  test('--check-receipt reads a saved result against the delivered commit and fails a missing stage (COR-2918)', async () => {
    const head = 'c'.repeat(40);
    const directory = mkdtempSync(join(tmpdir(), 'focused-receipt-'));
    try {
      const saved = (stages: object[]) => {
        const file = join(directory, `${stages.length}.json`);
        writeFileSync(
          file,
          JSON.stringify({
            receipt: {
              commit: head,
              clean: true,
              isolatedTests: [
                { path: 'packages/weft/src/a.slow.test.ts', stage: 'tests:isolated' },
              ],
              stages,
            },
          }),
        );
        return file;
      };
      const passing = await run(
        ['--check-receipt', saved([{ name: 'tests:isolated', exitCode: 0 }]), '--head', head],
        {},
        '/repo',
      );
      expect(passing.code).toBe(0);
      const missing = await run(['--check-receipt', saved([]), '--head', head], {}, '/repo');
      expect(missing.code).toBe(1);
      expect(missing.output).toContain('no tests:isolated result');
      const unreadable = await run(
        ['--check-receipt', join(directory, 'absent.json'), '--head', head],
        {},
        '/repo',
      );
      expect(unreadable.code).toBe(1);
      expect(await rejectionOf(run(['--check-receipt', saved([])], {}, '/repo'))).toBeInstanceOf(
        UsageError,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('passes --base through and resolves the checkout from Git when no root is given', async () => {
    const { runner, calls } = fakeRunner({ changed: ['a.md'] });
    const deps = dependencies(runner);
    const result = await run(['--base', 'main', '--dry-run'], deps);
    expect(result.code).toBe(0);
    expect(calls[0]).toEqual(['git', 'rev-parse', '--show-toplevel']);
    expect(calls[1]).toEqual(['git', 'merge-base', 'main', 'HEAD']);
  });
});

describe('prettierReadable', () => {
  test('names a file that exists, and neither a deleted file nor a symbolic link', () => {
    const root = mkdtempSync(join(tmpdir(), 'focused-checks-'));
    try {
      mkdirSync(join(root, 'skill'));
      writeFileSync(join(root, 'skill', 'SKILL.md'), '# Skill\n');
      symlinkSync('skill', join(root, 'linked'));
      expect(prettierReadable(root, 'skill/SKILL.md')).toBe(true);
      expect(prettierReadable(root, 'linked')).toBe(false);
      expect(prettierReadable(root, 'gone.md')).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('the saved result (COR-2972)', () => {
  const head = 'c'.repeat(40);
  const withRoot = async (action: (root: string) => Promise<void>) => {
    const root = mkdtempSync(join(tmpdir(), 'focused-saved-'));
    try {
      await action(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  const realSaving = (runner: Runner, exitCodes: Record<string, number> = {}) => {
    const { saved: _fake, ...rest } = dependencies(runner, exitCodes);
    return rest;
  };

  test('a parent signal while collecting receipts cannot save a pass', async () => {
    await withRoot(async (root) => {
      const { runner } = fakeRunner({ changed: ['scripts/chef/a.integration.test.ts'] });
      const interruption: { signal?: NodeJS.Signals } = {};
      const result = await runChecks(
        root,
        { base: 'origin/main', json: true, dryRun: false },
        {
          ...realSaving(runner),
          interruption,
          exists: () => true,
          readText: (path) => {
            if (path === 'package.json') interruption.signal = 'SIGTERM';
            return '';
          },
        },
      );
      expect(result.code).toBe(3);
      expect(JSON.parse(result.output).ok).toBe(false);
      const lookup = await run(['--saved-result', '--head', head], {}, root);
      expect(lookup.code).toBe(1);
      const next = await runChecks(
        root,
        { base: 'origin/main', json: true, dryRun: false },
        realSaving(runner),
      );
      expect(next.code).toBe(0);
    });
  });

  test('a passing run is saved for its commit and looked up as passed, with stdout discarded', async () => {
    await withRoot(async (root) => {
      const { runner } = fakeRunner({ changed: ['packages/weft/src/a.ts'] });
      const result = await runChecks(
        root,
        { base: 'origin/main', json: false, dryRun: false },
        realSaving(runner),
      );
      expect(result.code).toBe(0);
      const looked = await run(['--saved-result', '--head', head], {}, root);
      expect(looked.code).toBe(0);
      expect(looked.output).toContain('passed');
      const saved = JSON.parse(
        readFileSync(join(root, 'tmp/chef/focused-checks', `${head}.json`), 'utf8'),
      );
      expect(saved).toMatchObject({ ok: true, code: 0, clean: true, commit: head, checkout: root });
      expect(existsSync(join(root, 'tmp/chef/focused-checks', `${head}.running.json`))).toBe(false);
    });
  });

  test('a run that fails after passing an earlier stage is saved as failed, naming the stage', async () => {
    await withRoot(async (root) => {
      const { runner } = fakeRunner({ changed: ['packages/weft/src/a.ts'] });
      const result = await runChecks(
        root,
        { base: 'origin/main', json: false, dryRun: false },
        realSaving(runner, { 'turbo run lint typecheck': 1 }),
      );
      expect(result.code).toBe(1);
      const saved = JSON.parse(
        readFileSync(join(root, 'tmp/chef/focused-checks', `${head}.json`), 'utf8'),
      );
      expect(saved.ok).toBe(false);
      expect(saved.steps[0]).toMatchObject({ name: 'prettier', exitCode: 0 });
      const looked = await run(['--saved-result', '--head', head], {}, root);
      expect(looked.code).toBe(1);
      expect(looked.output).toContain('failed');
      expect(looked.output).toContain('turbo');
    });
  });

  test('a dry run saves nothing, and a passing run on a dirty tree vouches for nothing', async () => {
    await withRoot(async (root) => {
      const clean = fakeRunner({ changed: ['packages/weft/src/a.ts'] }).runner;
      await runChecks(root, { base: 'origin/main', json: false, dryRun: true }, realSaving(clean));
      expect(existsSync(join(root, 'tmp'))).toBe(false);
      const dirty = fakeRunner({ changed: ['packages/weft/src/a.ts'], dirty: true }).runner;
      await runChecks(root, { base: 'origin/main', json: false, dryRun: false }, realSaving(dirty));
      const looked = await run(['--saved-result', '--head', head], {}, root);
      expect(looked.code).toBe(1);
      expect(looked.output).toContain('not clean');
    });
  });

  test('a checkout that moves during the run still ends the attempt, saved as vouching for nothing', async () => {
    await withRoot(async (root) => {
      const inner = fakeRunner({ changed: ['packages/weft/src/a.ts'] }).runner;
      let reads = 0;
      const moving: Runner = (command, options) =>
        command.join(' ') === 'git rev-parse HEAD' && reads++ > 0
          ? { code: 0, stdout: `${'d'.repeat(40)}\n`, stderr: '' }
          : inner(command, options);
      await runChecks(
        root,
        { base: 'origin/main', json: false, dryRun: false },
        realSaving(moving),
      );
      expect(existsSync(join(root, 'tmp/chef/focused-checks', `${head}.running.json`))).toBe(false);
      const looked = await run(['--saved-result', '--head', head], {}, root);
      expect(looked.code).toBe(1);
      expect(looked.output).toContain('not clean');
    });
  });

  test('--json output keeps its shape when a result is saved', async () => {
    await withRoot(async (root) => {
      const { runner } = fakeRunner({ changed: ['packages/weft/src/a.ts'] });
      const result = await runChecks(
        root,
        { base: 'origin/main', json: true, dryRun: false },
        realSaving(runner),
      );
      expect(Object.keys(JSON.parse(result.output)).toSorted()).toEqual([
        'broaderObligations',
        'directTests',
        'ok',
        'receipt',
        'steps',
        'warnings',
      ]);
    });
  });

  test('a run that cannot save still returns its result and says so', async () => {
    const { runner } = fakeRunner({ changed: ['packages/weft/src/a.ts'] });
    const lines: string[] = [];
    const failing = () => {
      throw new Error('read-only');
    };
    const result = await runChecks(
      '/repo',
      { base: 'origin/main', json: false, dryRun: false },
      {
        ...dependencies(runner),
        log: (line) => lines.push(line),
        saved: { begin: failing, complete: failing },
      },
    );
    expect(result.code).toBe(0);
    expect(lines.filter((line) => line.includes('could not save the result'))).toHaveLength(2);
  });
});
