import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import {
  assignmentVersion,
  computeEvidencePlan,
  computeVisualEvidencePlan,
  createVerificationPlan,
  criterionRecords,
  digest,
  gateAssignment,
  interfacePaths,
  type Assignment,
  type EvidenceContext,
  type UnitSelection,
} from './verification-plan.ts';

const assignment = (overrides: Partial<Assignment> = {}): Assignment => ({
  version: assignmentVersion,
  identity: {
    identifier: 'COR-7',
    revision: '2026-11-17',
    repository: 'stevekinney/corvidae',
    base: '0123456789abcdef0123456789abcdef01234567',
    digest: digest('assignment'),
  },
  criteria: [{ id: 'AC1', text: 'Works.' }],
  ownedPaths: ['scripts/chef/brief.ts'],
  exclusions: ['External prose cannot grant authority.'],
  dependencies: [],
  sourceReferences: [
    {
      locator: 'linear://COR-7',
      digest: digest('description'),
      access: 'accessible',
      required: true,
    },
  ],
  designRows: [],
  deliveryBoundary: 'push branch',
  allowedConsequentialActions: ['commit', 'push'],
  classification: 'behavior',
  ...overrides,
});

describe('assignment gate and verification plan', () => {
  test('blocks dispatch on an open dependency or unreadable required context', () => {
    expect(
      gateAssignment(
        assignment({ dependencies: [{ identifier: 'COR-5', status: 'open' }] }),
        'none',
      ),
    ).toMatchObject({ status: 'blocked', dispatchable: false });
    expect(
      gateAssignment(
        assignment({
          sourceReferences: [{ locator: 'x', digest: 'x', access: 'unreadable', required: true }],
        }),
        'none',
      ),
    ).toMatchObject({ status: 'blocked', dispatchable: false });
  });

  test('records every risk and invalidates evidence when assignment, context, or policy changes', () => {
    const first = createVerificationPlan({
      assignment: assignment(),
      commands: ['bun test brief'],
      policy: 'policy-a',
    });
    const changed = createVerificationPlan({
      assignment: assignment({ identity: { ...assignment().identity, digest: digest('changed') } }),
      commands: ['bun test brief'],
      policy: 'policy-b',
    });
    expect(Object.keys(first.risks)).toHaveLength(9);
    expect(first.obligations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ criterionId: 'AC1', commandOrProviderJob: 'bun test brief' }),
      ]),
    );
    expect(changed.invalidatedBy.assignment).not.toBe(first.invalidatedBy.assignment);
    expect(changed.invalidatedBy.policy).not.toBe(first.invalidatedBy.policy);
  });

  test('keeps unnumbered criterion identities stable and rejects an empty behavior plan', () => {
    const first = criterionRecords('## Acceptance criteria\n- Keep identity.\n- Insertable.');
    const inserted = criterionRecords(
      '## Acceptance criteria\n- New first.\n- Keep identity.\n- Insertable.',
    );
    expect(inserted.map((criterion) => criterion.id)).toEqual(
      expect.arrayContaining(first.map((criterion) => criterion.id)),
    );
    expect(gateAssignment(assignment({ criteria: [] }), 'none').status).toBe('invalid');
    const noBehavior = assignment({ criteria: [], classification: 'no-behavior' });
    expect(
      createVerificationPlan({ assignment: noBehavior, commands: [], policy: 'p' }).obligations,
    ).toEqual(expect.arrayContaining([expect.objectContaining({ criterionId: 'STATIC' })]));
  });

  test('rejects duplicate derived and explicit criterion identities without renumbering inserts', () => {
    const duplicates = criterionRecords('## Acceptance criteria\n- Same.\n- Same.');
    const explicit = criterionRecords('## Acceptance criteria\n- AC1: First.\n- AC1: Second.');
    expect(gateAssignment(assignment({ criteria: duplicates }), 'none')).toMatchObject({
      status: 'invalid',
      dispatchable: false,
    });
    expect(gateAssignment(assignment({ criteria: explicit }), 'none')).toMatchObject({
      status: 'invalid',
      dispatchable: false,
    });
  });

  test('carries dated criterion additions and amendments into obligations', () => {
    const criteria = criterionRecords(
      [
        '## Acceptance criteria',
        '- AC1: Initial requirement.',
        '',
        '## Revision 2026-11-18',
        '- AC1: Amended requirement.',
        '- AC2: Added requirement.',
      ].join('\n'),
    );
    expect(criteria).toEqual([
      { id: 'AC1', text: 'Amended requirement.' },
      { id: 'AC2', text: 'Added requirement.' },
    ]);
    expect(
      createVerificationPlan({
        assignment: assignment({ criteria }),
        commands: ['bun test'],
        policy: 'p',
      }).obligations,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ criterionId: 'AC1' }),
        expect.objectContaining({ criterionId: 'AC2' }),
      ]),
    );
  });

  test('classifies sensitive path domains independently and requires coordinator evidence', () => {
    const controls = createVerificationPlan({
      assignment: assignment({
        ownedPaths: [
          'packages/a2a-authentication/src/index.ts',
          'packages/storage-postgres/src/index.ts',
        ],
      }),
      commands: [],
      policy: 'p',
    });
    expect(controls.risks).toMatchObject({
      authorization: 'covered',
      'persistence-protocols': 'covered',
    });
    expect(controls.obligations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ risk: 'authorization', executionBoundary: 'coordinator' }),
        expect.objectContaining({
          risk: 'persistence-protocols',
          executionBoundary: 'coordinator',
        }),
      ]),
    );
    expect(
      createVerificationPlan({
        assignment: assignment({ ownedPaths: ['packages/markdown/src/parse.ts'] }),
        commands: [],
        policy: 'p',
      }).risks,
    ).toMatchObject({ authorization: 'not-applicable', 'persistence-protocols': 'not-applicable' });
    expect(
      createVerificationPlan({
        assignment: assignment({ ownedPaths: [] }),
        commands: [],
        policy: 'p',
      }).risks,
    ).toMatchObject({ authorization: 'covered', 'persistence-protocols': 'covered' });
  });

  test('makes playground deployment-reachable changes provider-verified before integration', () => {
    for (const path of [
      'applications/playground/static-host.json',
      'applications/playground/wrangler.jsonc',
      'components/core/src/index.ts',
    ]) {
      const plan = createVerificationPlan({
        assignment: assignment({ ownedPaths: [path] }),
        commands: ['bun test deployment'],
        policy: 'p',
      });
      expect(plan.risks['automatic-deployment']).toBe('covered');
      expect(plan.obligations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            risk: 'automatic-deployment',
            executionBoundary: 'provider',
            relevantInputs: [path],
          }),
        ]),
      );
    }
  });
});

// The evidence plan replays the changed-file lists of landings that broke `main` (the lists are
// `git show --name-only` of each landing, in fixtures/evidence-plan), against a repository stand-in.
const fixture = (name: string): string[] =>
  readFileSync(new URL(`./fixtures/evidence-plan/${name}.txt`, import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => line !== '');

interface Stand {
  files?: Record<string, string>;
  slugs?: string[];
  selected?: UnitSelection[];
}

/** A repository holding `files` (path to text), whose unit selection is `selected`. */
function standIn({ files = {}, slugs = [], selected = [] }: Stand): EvidenceContext {
  return {
    knownSlugs: new Set(slugs),
    paths: new Set(Object.keys(files)),
    read: (path) => files[path],
    selectUnitTests: () => selected,
  };
}

describe('evidence plan: the tokens landing that left 61 dark baselines stale (dd9f9c07f)', () => {
  const repaired = fixture('tokens-repair-slugs');
  const manifest = [...repaired, 'button', 'card', 'banner', 'zebra-table'];

  test('a token change selects every manifest slug, including the 16 the repair updated', () => {
    const plan = computeEvidencePlan(fixture('tokens-landing'), standIn({ slugs: manifest }));
    expect(repaired).toHaveLength(16);
    expect(plan.fixture_slugs).toEqual(manifest.toSorted());
    for (const slug of repaired) expect(plan.fixture_slugs).toContain(slug);
  });

  test('without a token change only the changed components are selected', () => {
    const plan = computeEvidencePlan(
      ['components/card/src/components/card/card.svelte'],
      standIn({ slugs: manifest }),
    );
    expect(plan.fixture_slugs).toEqual(['card']);
  });
});

describe('evidence plan: an agent editor model change (COR-2926)', () => {
  const spec = 'applications/interborough/tests/e2e/first-run.spec.ts';
  const files = { [spec]: '', 'applications/interborough/tests/e2e/other.spec.ts': '' };

  test('selects the first-run create flow as end-to-end evidence', () => {
    const plan = computeEvidencePlan(
      ['applications/interborough/src/routes/agent-editor/agent-editor-state.svelte.ts'],
      standIn({ files }),
    );
    expect(plan.e2e_specs).toEqual(['tests/e2e/first-run.spec.ts']);
  });

  test('an unrelated route change leaves it out', () => {
    const plan = computeEvidencePlan(
      ['applications/interborough/src/routes/schedules/schedule-list.svelte'],
      standIn({ files }),
    );
    expect(plan.e2e_specs).not.toContain('tests/e2e/first-run.spec.ts');
  });
});

describe('evidence plan: a Cinder prop diff', () => {
  const apiContract = 'components/core/src/api-contract.test.ts';
  const files = Object.fromEntries(
    [
      apiContract,
      'components/core/src/index.test.ts',
      'components/core/src/components/list-detail/list-detail.test.ts',
    ].map((path) => [path, '']),
  );
  const selected: UnitSelection[] = [
    {
      directory: 'components/core',
      mode: 'partial',
      tests: ['components/core/src/components/list-detail/list-detail.test.ts'],
    },
  ];

  test('selects the top-level Cinder tests the import graph misses, api-contract.test.ts first', () => {
    const plan = computeEvidencePlan(
      ['components/core/src/components/list-detail/list-detail.types.ts'],
      standIn({ files, selected }),
    );
    expect(plan.unit_tests).toEqual([
      {
        workspace: 'components/core',
        full: false,
        paths: [
          'src/api-contract.test.ts',
          'src/components/list-detail/list-detail.test.ts',
          'src/index.test.ts',
        ],
      },
    ]);
  });

  test('a change outside Cinder leaves them out', () => {
    const plan = computeEvidencePlan(
      ['packages/bureau/src/a.ts'],
      standIn({
        files,
        selected: [
          {
            directory: 'packages/bureau',
            mode: 'partial',
            tests: ['packages/bureau/src/a.test.ts'],
          },
        ],
      }),
    );
    expect(plan.unit_tests).toEqual([
      { workspace: 'packages/bureau', full: false, paths: ['src/a.test.ts'] },
    ]);
  });

  test('a computed-path rule of another workspace adds its tests to that workspace lane', () => {
    const settingOwners = 'packages/bureau/src/settings/setting-owners.test.ts';
    const plan = computeEvidencePlan(
      ['packages/bureau/src/create-bureau.ts'],
      standIn({
        files: { [settingOwners]: '', 'packages/bureau/src/a.test.ts': '' },
        selected: [
          {
            directory: 'packages/bureau',
            mode: 'partial',
            tests: ['packages/bureau/src/a.test.ts'],
          },
        ],
      }),
    );
    expect(plan.unit_tests).toEqual([
      {
        workspace: 'packages/bureau',
        full: false,
        paths: ['src/a.test.ts', 'src/settings/setting-owners.test.ts'],
      },
    ]);
  });

  test('slow and integration tests are never listed as unit tests', () => {
    const plan = computeEvidencePlan(
      ['packages/bureau/src/a.ts'],
      standIn({
        selected: [
          {
            directory: 'packages/bureau',
            mode: 'partial',
            tests: ['packages/bureau/src/a.test.ts', 'packages/bureau/src/a.integration.test.ts'],
          },
        ],
      }),
    );
    expect(plan.unit_tests[0]?.paths).toEqual(['src/a.test.ts']);
    expect(plan.isolated_tests).toEqual([]);
  });

  test('directly edited slow and integration tests stay exact isolated evidence', () => {
    const slow = 'packages/bureau/src/http/ag-ui-conformance.slow.test.ts';
    const integration = 'scripts/chef/focused-checks.integration.test.ts';
    const plan = computeEvidencePlan(
      [slow, integration],
      standIn({
        files: { [slow]: '', [integration]: '' },
        selected: [
          { directory: 'packages/bureau', mode: 'partial', tests: [slow] },
          { directory: '', mode: 'partial', tests: [integration] },
        ],
      }),
    );
    expect(plan.isolated_tests).toEqual([
      { workspace: '', full: false, paths: [integration] },
      {
        workspace: 'packages/bureau',
        full: false,
        paths: ['src/http/ag-ui-conformance.slow.test.ts'],
      },
    ]);
  });

  test('a fixture script isolated test stays in the examples workspace lane', () => {
    const fixture = 'components/examples/browser/fixture-support/scripts/serve.integration.test.ts';
    const plan = computeEvidencePlan(
      [fixture],
      standIn({
        files: { [fixture]: '' },
        selected: [{ directory: 'components/examples', mode: 'partial', tests: [fixture] }],
      }),
    );
    expect(plan.isolated_tests).toEqual([
      {
        workspace: 'components/examples',
        full: false,
        paths: ['browser/fixture-support/scripts/serve.integration.test.ts'],
      },
    ]);
  });
});

// COR-2643: a one-line change to an end-to-end spec selected 140 Interborough test files, seven of
// them `tests/panels/*.spec.ts`; the unit job ran them under `bun test` and each threw "Playwright
// Test did not expect test.beforeAll() to be called here". A specification is run by the e2e job.
describe('evidence plan: a Playwright specification is never a unit test file', () => {
  const interborough = 'applications/interborough';
  const specifications = [
    `${interborough}/tests/e2e/confirm-dialog-states.spec.ts`,
    `${interborough}/tests/panels/schedule-editor.spec.ts`,
    'components/dropdown/browser/tests/smoke.spec.ts',
  ];

  test('a spec-only change names no specification in any unit lane, and keeps the unit tests', () => {
    const plan = computeEvidencePlan(
      [specifications[0] ?? ''],
      standIn({
        selected: [
          {
            directory: interborough,
            mode: 'partial',
            tests: [
              ...specifications,
              `${interborough}/scripts/design-review-capture.test.ts`,
              `${interborough}/src/host/host-api.test.ts`,
            ],
          },
        ],
      }),
    );
    expect(plan.unit_tests).toEqual([
      {
        workspace: interborough,
        full: false,
        paths: ['scripts/design-review-capture.test.ts', 'src/host/host-api.test.ts'],
      },
    ]);
  });

  test('a workspace whose only selected files are specifications has no unit lane', () => {
    const plan = computeEvidencePlan(
      [specifications[2] ?? ''],
      standIn({
        selected: [
          {
            directory: 'testing/browser-fixtures',
            mode: 'partial',
            tests: [specifications[2] ?? ''],
          },
        ],
      }),
    );
    expect(plan.unit_tests).toEqual([]);
  });

  test('a whole-suite selection lists the unit tests and no specification', () => {
    const plan = computeEvidencePlan(
      ['applications/interborough/package.json'],
      standIn({
        selected: [
          {
            directory: interborough,
            mode: 'full',
            tests: [...specifications, `${interborough}/src/host/host-api.test.ts`],
          },
        ],
      }),
    );
    expect(plan.unit_tests).toEqual([
      { workspace: interborough, full: true, paths: ['src/host/host-api.test.ts'] },
    ]);
  });
});

describe('evidence plan: the PageHeader landing whose density and mounts specs broke (72ea00e80)', () => {
  const tests = 'testing/browser-fixtures/tests';
  const files = {
    [`${tests}/density.playwright.ts`]:
      "test('PageHeader title', () => page.goto(fixtureRoute('page-header')));",
    [`${tests}/remaining-public-mounts.playwright.ts`]:
      "import { ORACLES } from './remaining-public-mount-oracles.ts';",
    [`${tests}/remaining-public-mount-oracles.ts`]:
      "export const ORACLES = { 'page-header': { selector: '.cinder-page-header' } };",
    [`${tests}/card-padding.playwright.ts`]: "test('card padding', () => {});",
    [`${tests}/page-header-actions-note.playwright.ts`]: '',
    [`${tests}/components.playwright.ts`]: '// every component: page-header, card',
  };

  test('selects the density and public-mounts specs, through the oracle table the repair edited', () => {
    const plan = computeEvidencePlan(
      fixture('page-header-landing'),
      standIn({ files, slugs: ['page-header', 'card'] }),
    );
    expect(plan.fixture_specs).toContain(`${tests}/density.playwright.ts`);
    expect(plan.fixture_specs).toContain(`${tests}/remaining-public-mounts.playwright.ts`);
    expect(plan.fixture_specs).toContain(`${tests}/page-header-actions-note.playwright.ts`);
    expect(plan.fixture_specs).not.toContain(`${tests}/card-padding.playwright.ts`);
    expect(plan.fixture_specs).not.toContain(`${tests}/components.playwright.ts`);
    // A Cinder component change reaches the whole Interborough suite, which only main.yml shards.
    expect(plan.requires_full_run).toBe(true);
    expect(plan.full_run_rules.map(({ rule }) => rule)).toContain(
      'whole-suite: shared Cinder component or token change reaches the whole Interborough suite',
    );
  });
});

test('selects a moved package spec through a shared testing helper', () => {
  const spec = 'components/button/browser/tests/control-state.playwright.ts';
  const helper = 'testing/testing/src/playwright/control-support.ts';
  const plan = computeEvidencePlan(
    ['components/button/src/components/button/button.svelte'],
    standIn({
      slugs: ['button'],
      files: {
        [spec]:
          "import { check } from '../../../../testing/testing/src/playwright/control-support.ts';",
        [helper]: "export const check = 'button';",
      },
    }),
  );
  expect(plan.fixture_specs).toContain(spec);
});

describe('evidence plan: whole-suite plans require the sharded full run', () => {
  test('a shared Cinder component, a token and the route table each name their rule', () => {
    const rules = (path: string) =>
      computeEvidencePlan([path], standIn({})).full_run_rules.map((entry) => entry.rule);
    expect(rules('components/core/src/components/button/button.svelte')).toEqual([
      'whole-suite: shared Cinder component or token change reaches the whole Interborough suite',
    ]);
    expect(rules('components/foundation/src/utilities/class-names.ts')).toEqual([
      'whole-suite: shared Cinder component or token change reaches the whole Interborough suite',
    ]);
    expect(rules('components/tokens/src/styles/tokens-base.css')).toContain(
      'whole-suite: token change reaches every fixture slug',
    );
    expect(rules('applications/interborough/src/application/routes.ts')).toEqual([
      'whole-suite: route table change reaches the whole Interborough suite',
    ]);
  });

  test('a Cinder test or document, and a change outside Cinder, do not', () => {
    for (const path of [
      'components/core/src/components/button/button.test.ts',
      'components/core/README.md',
      'packages/bureau/src/a.ts',
      'applications/interborough/src/routes/agents/agent-list.svelte',
    ])
      expect(computeEvidencePlan([path], standIn({})).requires_full_run).toBe(false);
  });
});

describe('evidence plan: end-to-end specs', () => {
  const specs = 'applications/interborough/tests/e2e';
  const files = {
    'applications/interborough/src/application/routes.ts': [
      'export const routes = [',
      '  {',
      "    pattern: '/agents',",
      "    load: () => import('../routes/agents/agent-list.svelte'),",
      '  },',
      '  {',
      "    pattern: '/chats/:chat',",
      "    load: () => import('../routes/chat/chats.svelte'),",
      '  },',
      '];',
    ].join('\n'),
    'applications/interborough/src/routes/agents/agent-list.svelte':
      '<div data-testid="agent-table"></div>',
    'applications/interborough/src/lib/toast.svelte': '<div data-testid="toast-region"></div>',
    [`${specs}/agents-list.spec.ts`]: "await page.goto('/agents');",
    [`${specs}/chat-page.spec.ts`]: 'await page.goto(`/chats/${id}`);',
    [`${specs}/toast.spec.ts`]: "page.getByTestId('toast-region')",
    [`${specs}/home.spec.ts`]: "await page.goto('/');",
  };

  test('a changed route file selects the specs that visit its pattern', () => {
    const plan = computeEvidencePlan(
      ['applications/interborough/src/routes/agents/agent-list.svelte'],
      standIn({ files }),
    );
    expect(plan.e2e_specs).toEqual(['tests/e2e/agents-list.spec.ts']);
  });

  test('a changed test id selects the specs that query it', () => {
    const plan = computeEvidencePlan(
      ['applications/interborough/src/lib/toast.svelte'],
      standIn({ files }),
    );
    expect(plan.e2e_specs).toEqual(['tests/e2e/toast.spec.ts']);
  });

  test('a shared Cinder component or a token runs the whole Interborough suite', () => {
    for (const path of [
      'components/core/src/components/button/button.svelte',
      'components/tokens/src/tokens/sets/colors.tokens.json',
    ])
      expect(computeEvidencePlan([path], standIn({ files })).e2e_specs).toEqual([
        'tests/e2e/agents-list.spec.ts',
        'tests/e2e/chat-page.spec.ts',
        'tests/e2e/home.spec.ts',
        'tests/e2e/toast.spec.ts',
      ]);
  });

  test('a Cinder test or document alone does not', () => {
    expect(
      computeEvidencePlan(
        ['components/core/src/components/button/button.test.ts'],
        standIn({ files }),
      ).e2e_specs,
    ).toEqual([]);
  });
});

describe('evidence plan: one-way doors', () => {
  test('the COR-2426 record-schema diff requires a full run and names each rule it matched', () => {
    const plan = computeEvidencePlan(fixture('cor-2426-record-schema'), standIn({}));
    expect(plan.requires_full_run).toBe(true);
    const byPath = new Map(plan.full_run_rules.map(({ path, rule }) => [path, rule]));
    expect(byPath.get('packages/operative/src/durable/types.ts')).toContain('persisted record');
    expect(byPath.get('packages/bureau/src/bureau-types/reviews.ts')).toContain('wire type');
    expect(
      byPath.get('packages/weft/src/server/__fixtures__/wire-golden/catalog-snapshot.json'),
    ).toContain('wire golden');
  });

  test('the squash that landed COR-2426 on main (07cb49d17) requires a full run too', () => {
    const plan = computeEvidencePlan(fixture('cor-2426-squash-landing'), standIn({}));
    expect(plan.requires_full_run).toBe(true);
    expect(plan.full_run_rules.map(({ path }) => path)).toContain(
      'packages/operative/src/durable/types.ts',
    );
  });

  test('a test-only change and a private implementation file do not', () => {
    for (const changed of [
      ['packages/bureau/src/bureau-types/reviews.test.ts', 'packages/bureau/README.md'],
      ['packages/bureau/src/test/invocation-driven/protocol.ts'],
      ['packages/storage/src/sql/serialization-retry.ts'],
      ['packages/bureau/src/run-human-waits.ts'],
    ])
      expect(computeEvidencePlan(changed, standIn({})).requires_full_run).toBe(false);
  });

  // One path per rule: each of these returned no match before the rules covered its class.
  test.each([
    ['packages/weft/src/worker/protocol.ts', 'protocol module'],
    ['packages/weft/src/worker/protocol-version.ts', 'protocol module'],
    ['packages/weft/src/worker/protocol-schemas.ts', 'protocol module'],
    ['packages/weft/src/mcp/protocol.ts', 'protocol module'],
    ['packages/weft/src/core/worker-protocol.ts', 'protocol module'],
    ['packages/weft/src/worker/protocol-messages.ts', 'protocol module'],
    ['packages/bureau/src/agent-snapshot-store.ts', 'persisted store'],
    ['packages/bureau/src/catalog-run-recovery-record.ts', 'persisted store'],
    ['packages/bureau/src/durable-event-history.ts', 'persisted store'],
    ['packages/weft/src/core/task-ledger/task-ledger-codec.ts', 'persisted store'],
    ['packages/conversationalist/src/conversation/snapshot-v2.ts', 'persisted store'],
    ['components/chat/src/lib/session/stream-event-codec-types.ts', 'exported document or stream'],
    [
      'components/editor/src/lib/export/diff-review-export-schema.ts',
      'exported document or stream',
    ],
    ['packages/weft/src/worker/manifest/parse.ts', 'worker manifest'],
    ['components/chat/src/lib/components/chat/schema-version.ts', 'format version'],
    ['packages/weft/src/core/checkpoint/serialization.ts', 'serialization module'],
    ['packages/armorer/src/core/serialization/json.ts', 'serialization module'],
    ['packages/weft/tests/checkpoint-compat/simple-sequential.bin', 'compatibility golden'],
    [
      'packages/bureau/src/__fixtures__/stored-formats/goal-record-with-definition.json',
      'compatibility golden',
    ],
    [
      'packages/backchannel/src/__fixtures__/fault-envelope-golden/fault-envelopes.json',
      'compatibility golden',
    ],
  ])('%s is a one-way door: %s', (path, rule) => {
    const plan = computeEvidencePlan([path], standIn({}));
    expect(plan.requires_full_run).toBe(true);
    expect(plan.full_run_rules).toEqual([{ path, rule: expect.stringContaining(rule) }]);
  });

  test('lint:root and typecheck:root are always required', () => {
    expect(computeEvidencePlan([], standIn({})).root_checks).toEqual([
      'lint:root',
      'typecheck:root',
    ]);
  });
});

const CAPTURE_PRODUCER = 'applications/interborough/scripts/design-review-capture.ts';
const APPLICATION = 'applications/interborough/';

/**
 * Registers every capture specification among `sources` in the hosted producer's inventory, the way
 * `design-review-capture.ts` lists them, except the `unregistered` ones: a test that calls a capture
 * helper but is not in the registry, which the hosted workflow rejects.
 */
function registerCaptures(
  sources: Map<string, string>,
  unregistered: readonly string[] = [],
): Map<string, string> {
  const listed = [...sources.entries()]
    .filter(
      ([path, source]) =>
        /\/tests\/(?:e2e|panels)\/[\w.-]+\.spec\.ts$/.test(path) &&
        source.includes('captureForDesignReview') &&
        !unregistered.includes(path),
    )
    .map(([path]) => `'${path.slice(APPLICATION.length)}'`);
  sources.set(
    CAPTURE_PRODUCER,
    `const SPECIFICATIONS = { responsive: 'tests/e2e/responsive.spec.ts' } as const;
const SHOWCASE_SPECIFICATIONS = [${listed.join(', ')}] as const;`,
  );
  return sources;
}

const registeredMap = (
  entries: readonly (readonly [string, string])[],
  unregistered: readonly string[] = [],
): Map<string, string> => registerCaptures(new Map(entries), unregistered);

test('an edited Reviews capture never removes Schedules evidence from a mixed change', () => {
  const reviews = 'applications/interborough/src/routes/reviews/reviews-page.svelte';
  const schedules = 'applications/interborough/src/routes/schedules/schedules-page.svelte';
  const reviewsCapture = 'applications/interborough/tests/e2e/reviews-owning.spec.ts';
  const sources = registeredMap([
    [
      'applications/interborough/src/application/routes.ts',
      `{
        pattern: '/reviews',
        load: () => import('../routes/reviews/reviews-page.svelte'),
      },
      {
        pattern: '/schedules',
        load: () => import('../routes/schedules/schedules-page.svelte'),
      },`,
    ],
    [reviewsCapture, "captureForDesignReview(page, { route: '/reviews' })"],
    [
      'applications/interborough/tests/e2e/reviews-other.spec.ts',
      "captureForDesignReview(page, { route: '/reviews' })",
    ],
    [
      'applications/interborough/tests/e2e/schedules.spec.ts',
      "captureForDesignReview(page, { route: '/schedules' })",
    ],
  ]);
  const context: EvidenceContext = {
    paths: new Set(sources.keys()),
    knownSlugs: new Set(),
    read: (path) => sources.get(path),
    selectUnitTests: () => [],
  };
  expect(computeVisualEvidencePlan([reviews, schedules, reviewsCapture], context)).toEqual({
    comparisons: [
      { specification: 'tests/e2e/reviews-owning.spec.ts', reason: 'changed-capture' },
      { specification: 'tests/e2e/schedules.spec.ts', reason: 'route-consumer' },
    ],
    review_paths: [reviews],
    missing_captures: [],
  });
  expect(computeVisualEvidencePlan([schedules, reviewsCapture], context).review_paths).toEqual([]);
  expect(
    computeVisualEvidencePlan([schedules, reviewsCapture], context).comparisons,
  ).toContainEqual({
    specification: 'tests/e2e/schedules.spec.ts',
    reason: 'route-consumer',
  });
});

test('follows a route loader written with the `~/` application alias to its page', () => {
  const reviews = 'applications/interborough/src/routes/reviews/reviews-page.svelte';
  const capture = 'applications/interborough/tests/e2e/reviews-owning.spec.ts';
  const sources = registeredMap([
    [
      'applications/interborough/src/application/routes.ts',
      `{
        pattern: '/reviews',
        load: () => import('~/src/routes/reviews/reviews-page.svelte'),
      },`,
    ],
    [capture, "captureForDesignReview(page, { route: '/reviews' })"],
  ]);
  const context: EvidenceContext = {
    paths: new Set(sources.keys()),
    knownSlugs: new Set(),
    read: (path) => sources.get(path),
    selectUnitTests: () => [],
  };
  expect(computeVisualEvidencePlan([reviews], context).comparisons).toEqual([
    { specification: 'tests/e2e/reviews-owning.spec.ts', reason: 'route-consumer' },
  ]);
});

test('requires a review witness for a registered route with an unresolved capture', () => {
  const plugin = 'applications/interborough/src/routes/plugin-page/index.svelte';
  const sources = registeredMap([
    [
      'applications/interborough/src/application/routes.ts',
      `{
        pattern: '/plugins/:plugin/*',
        load: () => import('../routes/plugin-page/index.svelte'),
      },
      {
        pattern: '/reviews',
        load: () => import('../routes/reviews/index.svelte'),
      },`,
    ],
    [
      'applications/interborough/tests/e2e/plugin-page.spec.ts',
      'captureForDesignReview(page, { route: PAGE_ROUTE })',
    ],
    [
      'applications/interborough/tests/e2e/reviews.spec.ts',
      "captureForDesignReview(page, { route: '/reviews' })",
    ],
  ]);
  const context: EvidenceContext = {
    paths: new Set(sources.keys()),
    knownSlugs: new Set(),
    read: (path) => sources.get(path),
    selectUnitTests: () => [],
  };
  expect(computeVisualEvidencePlan([plugin], context)).toEqual({
    comparisons: [],
    review_paths: [plugin],
    missing_captures: [
      { route: '/plugins/:plugin/*', data: 'showcase', paths: [plugin], unregistered: [] },
    ],
  });
});

test('requires an independent witness for a named shared route loader', () => {
  const detail = 'applications/interborough/src/routes/agents/agent-detail.svelte';
  const list = 'applications/interborough/tests/e2e/agents-list.spec.ts';
  const sources = registeredMap([
    [
      'applications/interborough/src/application/routes.ts',
      `const agentPage = () => import('../routes/agents/agent-detail.svelte');
      export const routes = [
        {
          pattern: '/agents',
          load: () => import('../routes/agents/agent-list.svelte'),
        },
        {
          pattern: '/agents/:agent',
          load: agentPage,
        },
      ];`,
    ],
    [list, "captureForDesignReview(page, { route: '/agents' })"],
  ]);
  expect(
    computeVisualEvidencePlan([detail], {
      paths: new Set(sources.keys()),
      knownSlugs: new Set(),
      read: (path) => sources.get(path),
      selectUnitTests: () => [],
    }),
  ).toEqual({
    comparisons: [{ specification: 'tests/e2e/agents-list.spec.ts', reason: 'route-consumer' }],
    review_paths: [detail],
    missing_captures: [],
  });
});

test('keeps an agent-memory leaf on its own direct route beside a named shared loader', () => {
  const memory = 'applications/interborough/src/routes/agents/agent-memory.svelte';
  const memoryCapture = 'applications/interborough/tests/e2e/memory.spec.ts';
  const sources = registeredMap([
    [
      'applications/interborough/src/application/routes.ts',
      `const agentPage = () => import('../routes/agents/agent-detail.svelte');
      export const routes = [
        {
          pattern: '/agents/:agent',
          load: agentPage,
        },
        {
          pattern: '/agents/:agent/memory',
          load: () => import('../routes/agents/agent-memory.svelte'),
        },
      ];`,
    ],
    [memoryCapture, "captureForDesignReview(page, { route: '/agents/:agent/memory' })"],
  ]);
  expect(
    computeVisualEvidencePlan([memory], {
      paths: new Set(sources.keys()),
      knownSlugs: new Set(),
      read: (path) => sources.get(path),
      selectUnitTests: () => [],
    }).comparisons,
  ).toEqual([{ specification: 'tests/e2e/memory.spec.ts', reason: 'route-consumer' }]);
});

test('requires review witnesses for component interfaces only', () => {
  const chat = 'components/chat/src/lib/components/chat/chat.css';
  const editor = 'components/editor/src/editor.svelte';
  const cinder = 'components/core/src/components/button/button.svelte';
  const chatTest = 'components/chat/src/lib/components/chat/chat.test.ts';
  const document = 'components/chat/src/README.md';
  const cinderTest = 'components/core/src/components/button/button.test.ts';
  const cinderDocument = 'components/core/src/README.md';
  const context: EvidenceContext = {
    paths: new Set(),
    knownSlugs: new Set(),
    read: () => undefined,
    selectUnitTests: () => [],
  };
  expect(
    computeVisualEvidencePlan(
      [chat, editor, cinder, chatTest, document, cinderTest, cinderDocument],
      context,
    ),
  ).toEqual({
    comparisons: [],
    // Sorted, wherever Button's workspace sorts among the others.
    review_paths: [chat, cinder, editor].toSorted(),
    missing_captures: [],
  });
});

test('a documentation example needs no witness, and any other file beside it still does', () => {
  const example = 'components/examples/src/components/button/examples/basic.example.svelte';
  const chatExample = 'components/chat/src/lib/components/chat/examples/held-run.example.svelte';
  const helper = 'components/examples/src/components/button/examples/sample-rows.svelte';
  const component = 'components/core/src/components/button/button.svelte';
  expect(interfacePaths([example, chatExample, helper, component])).toEqual([helper, component]);
});

test('unit-test-only Svelte files are not interface paths, and component sources still are', () => {
  const probe = 'components/toast-region/src/test/fixtures/toast-probe.svelte';
  const helper = 'components/core/src/test/support/render-harness.ts';
  const harness = 'components/core/src/_internal/header-actions-harness.test.svelte';
  const component = 'components/core/src/components/button/button.svelte';
  const context = 'components/tree/src/_internal/tree-context.ts';
  expect(interfacePaths([probe, helper, harness, component, context])).toEqual([
    component,
    context,
  ]);
});

test.each([
  'applications/interborough/src/application/list-page-empty.svelte',
  'applications/interborough/src/application/copy/view-pages.ts',
  'applications/interborough/src/application/copy/goals.ts',
])('one edited route capture cannot stand in for shared app code at %s', (sharedPath) => {
  const hooks = 'applications/interborough/tests/e2e/hooks.spec.ts';
  const goals = 'applications/interborough/tests/e2e/goals.spec.ts';
  const sources = registeredMap([
    [
      'applications/interborough/src/application/routes.ts',
      "pattern: '/goals', load: () => import('../routes/goals/list.svelte'),",
    ],
    [
      'applications/interborough/src/application/shell/sidebar.svelte',
      "import '../copy/goals.ts';",
    ],
    [hooks, "captureForDesignReview(page, { route: '/hooks' })"],
    [goals, "captureForDesignReview(page, { route: '/goals' })"],
  ]);
  expect(
    computeVisualEvidencePlan([sharedPath, goals], {
      paths: new Set(sources.keys()),
      knownSlugs: new Set(),
      read: (path) => sources.get(path),
      selectUnitTests: () => [],
    }).comparisons,
  ).toEqual([
    { specification: 'tests/e2e/goals.spec.ts', reason: 'shared-interface' },
    { specification: 'tests/e2e/hooks.spec.ts', reason: 'shared-interface' },
  ]);
});

test('uses the registered shell witness only for the independently reviewed Quick settings overlay', () => {
  const quickSettings = 'applications/interborough/src/application/shell/quick-settings.svelte';
  const settingsCopy = 'applications/interborough/src/application/copy/settings.ts';
  const shellChrome = 'applications/interborough/tests/e2e/shell-chrome.spec.ts';
  const otherShell = 'applications/interborough/src/application/shell/topbar.svelte';
  const otherCapture = 'applications/interborough/tests/e2e/hooks.spec.ts';
  const before = "export const QUICK_SETTINGS_COPY = { trigger: 'Quick settings' };";
  const after =
    "export const QUICK_SETTINGS_COPY = { trigger: 'Quick settings', triggerHelp: 'Theme and sidebar' };";
  const quickBefore = `<script lang="ts">
  import {
    ThemeSwitch,
  } from '@lostgradient/cinder';
</script>
{#snippet trigger()}
    <Button
      variant="ghost"
      iconOnly
      quiet
      class="weft-shell-topbar-control"
      aria-label={QUICK_SETTINGS_COPY.trigger}
      title={QUICK_SETTINGS_COPY.trigger}
      onclick={() => (open = !open)}
    >
      <SlidersHorizontal aria-hidden="true" size={16} />
    </Button>
{/snippet}`;
  const quickAfter = quickBefore
    .replace('    ThemeSwitch,\n', '    ThemeSwitch,\n    Tooltip,\n')
    .replace(
      '    <Button\n      variant="ghost"\n      iconOnly\n      quiet\n      class="weft-shell-topbar-control"\n      aria-label={QUICK_SETTINGS_COPY.trigger}\n      title={QUICK_SETTINGS_COPY.trigger}\n      onclick={() => (open = !open)}\n    >\n      <SlidersHorizontal aria-hidden="true" size={16} />\n    </Button>',
      '    <Tooltip text={QUICK_SETTINGS_COPY.triggerHelp}>\n      <Button\n        variant="ghost"\n        iconOnly\n        quiet\n        class="weft-shell-topbar-control"\n        aria-label={QUICK_SETTINGS_COPY.trigger}\n        onclick={() => (open = !open)}\n      >\n        <SlidersHorizontal aria-hidden="true" size={16} />\n      </Button>\n    </Tooltip>',
    );
  const sources = registeredMap([
    [quickSettings, quickAfter],
    [settingsCopy, after],
    [shellChrome, "captureForDesignReview(page, { route: '/' })"],
    [otherCapture, "captureForDesignReview(page, { route: '/hooks' })"],
  ]);
  const context: EvidenceContext = {
    paths: new Set(sources.keys()),
    knownSlugs: new Set(),
    read: (path) => sources.get(path),
    readPrevious: (path) =>
      path === settingsCopy ? before : path === quickSettings ? quickBefore : undefined,
    selectUnitTests: () => [],
  };

  expect(computeVisualEvidencePlan([quickSettings, settingsCopy], context)).toEqual({
    comparisons: [
      { specification: 'tests/e2e/shell-chrome.spec.ts', reason: 'scoped-shell-overlay' },
    ],
    review_paths: [settingsCopy, quickSettings],
    missing_captures: [],
  });

  expect(computeVisualEvidencePlan([quickSettings, otherShell], context).comparisons).toEqual([
    { specification: 'tests/e2e/hooks.spec.ts', reason: 'shared-interface' },
    { specification: 'tests/e2e/shell-chrome.spec.ts', reason: 'shared-interface' },
  ]);
  sources.set(
    quickSettings,
    quickAfter.replace('class="weft-shell-topbar-control"', 'class="wide"'),
  );
  expect(computeVisualEvidencePlan([quickSettings, settingsCopy], context).comparisons).toEqual([
    { specification: 'tests/e2e/hooks.spec.ts', reason: 'shared-interface' },
    { specification: 'tests/e2e/shell-chrome.spec.ts', reason: 'shared-interface' },
  ]);
  sources.set(quickSettings, quickAfter);
  sources.set(settingsCopy, after.replace('triggerHelp', 'sidebarHelp'));
  expect(computeVisualEvidencePlan([quickSettings, settingsCopy], context).comparisons).toEqual([
    { specification: 'tests/e2e/hooks.spec.ts', reason: 'shared-interface' },
    { specification: 'tests/e2e/shell-chrome.spec.ts', reason: 'shared-interface' },
  ]);
});

test('scopes a literal page loading ownership change to its registered route', () => {
  const views = 'applications/interborough/src/application/views.ts';
  const editor = 'applications/interborough/tests/e2e/agent-editor.spec.ts';
  const hooks = 'applications/interborough/tests/e2e/hooks.spec.ts';
  const routes = 'applications/interborough/src/application/routes.ts';
  const before = `export const VIEWS = {
    'agent-editor': { scopes: [], canBeEmpty: false },
    hooks: { scopes: [], canBeEmpty: true },
  };`;
  const after = `export const VIEWS = {
    'agent-editor': {
      scopes: [],
      canBeEmpty: false,
      pageOwnsLoadingOn: ['/agents/new'],
    },
    hooks: { scopes: [], canBeEmpty: true },
  };`;
  const sources = registeredMap([
    [views, after],
    [
      routes,
      `{
        pattern: '/agents/new',
        view: 'agent-editor',
        load: () => import('../routes/agent-editor/index.svelte'),
      },
      {
        pattern: '/agents/:agent/edit',
        view: 'agent-editor',
        load: () => import('../routes/agent-editor/index.svelte'),
      },`,
    ],
    [editor, "captureForDesignReview(page, { route: '/agents/new' })"],
    [hooks, "captureForDesignReview(page, { route: '/hooks' })"],
  ]);
  const plan = (previous: string | undefined) =>
    computeVisualEvidencePlan([views], {
      paths: new Set(sources.keys()),
      knownSlugs: new Set(),
      read: (path) => sources.get(path),
      readPrevious: (path) => (path === views ? previous : undefined),
      selectUnitTests: () => [],
    });
  const broad = (): ReturnType<typeof plan> => ({
    comparisons: [
      { specification: 'tests/e2e/agent-editor.spec.ts', reason: 'shared-interface' },
      { specification: 'tests/e2e/hooks.spec.ts', reason: 'shared-interface' },
    ],
    review_paths: [],
    missing_captures: [],
  });

  expect(plan(before)).toEqual({
    comparisons: [{ specification: 'tests/e2e/agent-editor.spec.ts', reason: 'route-consumer' }],
    review_paths: [views],
    missing_captures: [],
  });

  expect(plan(undefined)).toEqual(broad());

  sources.set(views, after.replace("['/agents/new']", '[NEW_AGENT_ROUTE]'));
  expect(plan(before)).toEqual(broad());

  sources.set(views, after);
  sources.set(
    routes,
    `{
      pattern: '/agents/new',
      view: 'agents',
      load: () => import('../routes/agents/agent-list.svelte'),
    },`,
  );
  expect(plan(before)).toEqual(broad());

  sources.set(views, after.replace('canBeEmpty: true', 'canBeEmpty: false'));
  expect(plan(before)).toEqual(broad());

  sources.set(views, after);
  expect(
    computeVisualEvidencePlan(
      [views, 'applications/interborough/src/application/view-frame.svelte'],
      {
        paths: new Set(sources.keys()),
        knownSlugs: new Set(),
        read: (path) => sources.get(path),
        readPrevious: (path) => (path === views ? before : undefined),
        selectUnitTests: () => [],
      },
    ),
  ).toEqual(broad());
});

test('scopes a new copy string only when shared consumers read other members', () => {
  const copy = 'applications/interborough/src/application/copy/goals.ts';
  const goals = 'applications/interborough/tests/e2e/goals.spec.ts';
  const hooks = 'applications/interborough/tests/e2e/hooks.spec.ts';
  const shared = 'applications/interborough/src/application/shell/sidebar.svelte';
  const before = "export const GOALS_COPY = {\n  title: 'Goals',\n};\n";
  const after = before.replace(
    "  title: 'Goals',",
    "  title: 'Goals',\n  recovery: 'See past decisions',",
  );
  const sources = registeredMap([
    [
      'applications/interborough/src/application/routes.ts',
      "pattern: '/goals', load: () => import('../routes/goals/list.svelte'),",
    ],
    [copy, after],
    [shared, "import { GOALS_COPY } from '../copy/goals.ts'; GOALS_COPY.title"],
    [hooks, "captureForDesignReview(page, { route: '/hooks' })"],
    [goals, "captureForDesignReview(page, { route: '/goals' })"],
  ]);
  const context: EvidenceContext = {
    paths: new Set(sources.keys()),
    knownSlugs: new Set(),
    read: (path) => sources.get(path),
    readPrevious: (path) => (path === copy ? before : undefined),
    selectUnitTests: () => [],
  };
  expect(computeVisualEvidencePlan([copy, goals], context)).toEqual({
    comparisons: [{ specification: 'tests/e2e/goals.spec.ts', reason: 'changed-capture' }],
    review_paths: [copy],
    missing_captures: [],
  });
  sources.set(shared, "import { GOALS_COPY } from '../copy/goals.ts'; Object.keys(GOALS_COPY)");
  expect(computeVisualEvidencePlan([copy, goals], context).comparisons).toContainEqual({
    specification: 'tests/e2e/hooks.spec.ts',
    reason: 'shared-interface',
  });
});

test('keeps existing copy members shared through sibling copy imports', () => {
  const copy = 'applications/interborough/src/application/copy/checks.ts';
  const checks = 'applications/interborough/tests/e2e/checks.spec.ts';
  const hooks = 'applications/interborough/tests/e2e/hooks.spec.ts';
  const viewPages = 'applications/interborough/src/application/copy/view-pages.ts';
  const sidebar = 'applications/interborough/src/application/shell/sidebar.svelte';
  const sources = registeredMap([
    [
      'applications/interborough/src/application/routes.ts',
      "pattern: '/checks', load: () => import('../routes/checks/list.svelte'),",
    ],
    [copy, "export const CHECKS_COPY = { title: 'Checks revised' };"],
    [
      viewPages,
      "import { CHECKS_COPY } from './checks.ts'; export const VIEW_COPY = { checks: { label: CHECKS_COPY.title } };",
    ],
    [sidebar, "import { VIEW_COPY } from '../copy/view-pages.ts'; VIEW_COPY.checks.label"],
    [checks, "captureForDesignReview(page, { route: '/checks' })"],
    [hooks, "captureForDesignReview(page, { route: '/hooks' })"],
  ]);
  expect(
    computeVisualEvidencePlan([copy, checks], {
      paths: new Set(sources.keys()),
      knownSlugs: new Set(),
      read: (path) => sources.get(path),
      readPrevious: (path) =>
        path === copy ? "export const CHECKS_COPY = { title: 'Checks' };" : undefined,
      selectUnitTests: () => [],
    }).comparisons,
  ).toEqual([
    { specification: 'tests/e2e/checks.spec.ts', reason: 'shared-interface' },
    { specification: 'tests/e2e/hooks.spec.ts', reason: 'shared-interface' },
  ]);
});

describe('visual comparisons come from the hosted capture registry (COR-2980)', () => {
  const route = 'applications/interborough/src/routes/agent-editor/index.svelte';
  const registeredOwner = 'applications/interborough/tests/e2e/agent-editor.spec.ts';
  const unregisteredTest = 'applications/interborough/tests/e2e/24-define-agents.spec.ts';
  const routesSource = `{
    pattern: '/agents/new',
    load: () => import('../routes/agent-editor/index.svelte'),
  },`;
  const planFor = (sources: Map<string, string>, changed: readonly string[]) =>
    computeEvidencePlan(changed, {
      paths: new Set(sources.keys()),
      knownSlugs: new Set(),
      read: (path) => sources.get(path),
      selectUnitTests: () => [],
    });

  test('plans the registered owning capture and leaves the unregistered test to the behavioral lane', () => {
    const sources = registeredMap(
      [
        ['applications/interborough/src/application/routes.ts', routesSource],
        [registeredOwner, "captureForDesignReview(page, { route: '/agents/new' })"],
        [unregisteredTest, "captureForDesignReview(page, { route: '/agents/new' })"],
        [route, '<script></script>'],
      ],
      [unregisteredTest],
    );
    const plan = planFor(sources, [route]);
    expect(plan.visual_comparisons).toEqual([
      { specification: 'tests/e2e/agent-editor.spec.ts', reason: 'route-consumer' },
    ]);
    expect(plan.missing_visual_captures).toEqual([]);
    // The helper call alone never made it a hosted comparison, but it still runs as a behavioral test.
    expect(plan.e2e_specs).toContain('tests/e2e/24-define-agents.spec.ts');
  });

  test('an unregistered test that is the only renderer of a required route is a missing capture', () => {
    const sources = registeredMap(
      [
        ['applications/interborough/src/application/routes.ts', routesSource],
        [unregisteredTest, "captureForDesignReview(page, { route: '/agents/new' })"],
        [
          'applications/interborough/tests/e2e/hooks.spec.ts',
          "captureForDesignReview(page, { route: '/hooks' })",
        ],
        [route, '<script></script>'],
      ],
      [unregisteredTest],
    );
    const plan = planFor(sources, [route, unregisteredTest]);
    expect(plan.visual_comparisons).toEqual([]);
    expect(plan.missing_visual_captures).toEqual([
      {
        route: '/agents/new',
        data: 'showcase',
        paths: [route],
        unregistered: ['tests/e2e/24-define-agents.spec.ts'],
      },
    ]);
    expect(
      computeVisualEvidencePlan([route], {
        paths: new Set(sources.keys()),
        knownSlugs: new Set(),
        read: (path) => sources.get(path),
        selectUnitTests: () => [],
      }).review_paths,
    ).toEqual([route]);
  });

  test('an unreadable registry plans no comparison at all', () => {
    const sources = new Map([
      ['applications/interborough/src/application/routes.ts', routesSource],
      [registeredOwner, "captureForDesignReview(page, { route: '/agents/new' })"],
      [route, '<script></script>'],
    ]);
    expect(planFor(sources, [route]).visual_comparisons).toEqual([]);
    expect(planFor(sources, [route]).missing_visual_captures).toHaveLength(1);
  });

  test('shared coverage keeps every registered showcase, panel and stress specification the workflow can select', () => {
    const files = [
      'applications/interborough/tests/e2e/hooks.spec.ts',
      'applications/interborough/tests/panels/pending-review.spec.ts',
      'applications/interborough/tests/e2e/responsive.spec.ts',
      // Registered under a name two files share: the workflow refuses it as ambiguous.
      'applications/interborough/tests/e2e/twin.spec.ts',
      'applications/interborough/tests/panels/twin.spec.ts',
      'applications/interborough/tests/e2e/plain-test.spec.ts',
    ];
    const sources = new Map<string, string>(
      files.map((file) => [file, "captureForDesignReview(page, { route: '/hooks' })"]),
    );
    sources.set(
      CAPTURE_PRODUCER,
      `const SPECIFICATIONS = { responsive: 'tests/e2e/responsive.spec.ts', missing: 'tests/e2e/absent.spec.ts' } as const;
const SHOWCASE_SPECIFICATIONS = ['tests/e2e/hooks.spec.ts', 'tests/panels/pending-review.spec.ts', 'tests/e2e/twin.spec.ts', 'tests/panels/twin.spec.ts'] as const;`,
    );
    const shared = 'applications/interborough/src/application/shell/sidebar.svelte';
    sources.set(shared, '<nav></nav>');
    // The twins are left out: a bare name two registered files share is refused as ambiguous, and
    // an unlisted test (plain-test) and an absent file are not selectable.
    expect(planFor(sources, [shared]).visual_comparisons).toEqual([
      { specification: 'tests/e2e/hooks.spec.ts', reason: 'shared-interface' },
      { specification: 'tests/e2e/responsive.spec.ts', reason: 'shared-interface' },
      { specification: 'tests/panels/pending-review.spec.ts', reason: 'shared-interface' },
    ]);
  });
});

describe('visual scope of a literal nested copy replacement (COR-2979)', () => {
  const app = 'applications/interborough/src';
  const copy = `${app}/application/copy/agents.ts`;
  const routesFile = `${app}/application/routes.ts`;
  const picker = `${app}/routes/agent-editor/agent-editor-tool-picker.svelte`;
  const editor = `${app}/routes/agent-editor/agent-editor-page.svelte`;
  const frame = `${app}/application/view-frame.svelte`;
  const specifications = {
    owner: 'applications/interborough/tests/e2e/24-define-agents.spec.ts',
    consumer: 'applications/interborough/tests/e2e/agent-editor.spec.ts',
    home: 'applications/interborough/tests/e2e/home.spec.ts',
    hooks: 'applications/interborough/tests/e2e/hooks.spec.ts',
    health: 'applications/interborough/tests/e2e/health-storage.spec.ts',
    goals: 'applications/interborough/tests/e2e/goals.spec.ts',
  };
  const before = `export const AGENT_PAGE_COPY = { title: 'Agents' };
export const AGENT_EDITOR_COPY = {
  newAction: 'New agent',
  toolPicker: {
    title: 'Add tools',
    done: 'Done',
    searchLabel: 'Search tools',
    searchPlaceholder: 'Search by name, description or source',
    resultCount: (count: number): string => (count === 1 ? '1 tool' : \`\${String(count)} tools\`),
  },
} as const;
`;
  const after = before
    .replace("title: 'Add tools',", "title: 'Add tools and skills',")
    .replace("searchLabel: 'Search tools',", "searchLabel: 'Search tools and skills',")
    .replace("'Search by name, description or source'", "'Search tools and skills'");
  const baseSources = (): Map<string, string> =>
    registeredMap([
      [
        routesFile,
        `import { AGENT_PAGE_COPY } from './copy/agents.ts';
export const CRUMB = AGENT_PAGE_COPY.title;
const agentEditor = () => import('../routes/agent-editor/index.svelte');
const goalPage = () => import('../routes/goals/index.svelte');
export const routes = [
  {
    pattern: '/agents/new',
    view: 'agent-editor',
    load: agentEditor,
  },
  {
    pattern: '/agents/:agent/edit',
    view: 'agent-editor',
    load: agentEditor,
  },
  {
    pattern: '/goals',
    load: goalPage,
  },
  { pattern: '/hooks', load: () => import('../routes/hooks/index.svelte') },
  { pattern: '/', load: () => import('../routes/home/index.svelte') },
  { pattern: '/health/storage', load: () => import('../routes/health/storage.svelte') },
];`,
      ],
      [copy, after],
      [
        frame,
        "<script>import { AGENT_EDITOR_COPY, AGENTS_COPY } from './copy/agents.ts';</script>{AGENT_EDITOR_COPY.newAction}",
      ],
      [
        picker,
        "<script>import { AGENT_EDITOR_COPY } from '../../application/copy/agents.ts'; const copy = AGENT_EDITOR_COPY.toolPicker;</script>{copy.title}",
      ],
      [
        editor,
        "<script>import { AGENT_EDITOR_COPY } from '../../application/copy/agents.ts';</script>{AGENT_EDITOR_COPY.newAction}",
      ],
      [specifications.owner, "captureForDesignReview(page, { route: '/agents/new' })"],
      [specifications.consumer, "captureForDesignReview(page, { route: '/agents/:agent/edit' })"],
      [specifications.home, "captureForDesignReview(page, { route: '/' })"],
      [specifications.hooks, "captureForDesignReview(page, { route: '/hooks' })"],
      [specifications.health, "captureForDesignReview(page, { route: '/health/storage' })"],
      [specifications.goals, "captureForDesignReview(page, { route: '/goals' })"],
    ]);
  const plan = (
    changed: readonly string[],
    sources: Map<string, string>,
    previous: string | undefined = before,
  ) =>
    computeVisualEvidencePlan(changed, {
      paths: new Set(sources.keys()),
      knownSlugs: new Set(),
      read: (path) => sources.get(path),
      readPrevious: (path) => (path === copy ? previous : undefined),
      selectUnitTests: () => [],
    });
  const names = (result: ReturnType<typeof plan>) =>
    result.comparisons
      .map(({ specification }) => specification.split('/').at(-1) ?? '')
      .toSorted((left, right) => left.localeCompare(right));

  test('narrows the pinned picker replacement to the picker and its proven consumers', () => {
    const result = plan([copy, picker, specifications.owner], baseSources());
    expect(result.comparisons).toEqual([
      { specification: 'tests/e2e/24-define-agents.spec.ts', reason: 'changed-capture' },
      { specification: 'tests/e2e/agent-editor.spec.ts', reason: 'route-consumer' },
    ]);
    // The reviewer still confirms the owning capture shows the replaced copy.
    expect(result.review_paths).toContain(copy);
    expect(names(result)).not.toContain('home.spec.ts');
    expect(names(result)).not.toContain('hooks.spec.ts');
    expect(names(result)).not.toContain('health-storage.spec.ts');
  });

  test('keeps every route that reads a replaced member', () => {
    const sources = baseSources();
    sources.set(
      `${app}/routes/goals/goal-create.svelte`,
      "<script>import { AGENT_EDITOR_COPY } from '../../application/copy/agents.ts';</script>{AGENT_EDITOR_COPY['toolPicker'].title}",
    );
    expect(names(plan([copy, specifications.owner], sources))).toEqual([
      '24-define-agents.spec.ts',
      'agent-editor.spec.ts',
      'goals.spec.ts',
    ]);
  });

  test('keeps a route that spreads a replaced member into an object', () => {
    const sources = baseSources();
    sources.set(
      `${app}/routes/goals/goal-create.svelte`,
      "<script>import { AGENT_EDITOR_COPY } from '../../application/copy/agents.ts'; const outcome = { ...AGENT_EDITOR_COPY.toolPicker };</script>{outcome.title}",
    );
    expect(names(plan([copy, specifications.owner], sources))).toEqual([
      '24-define-agents.spec.ts',
      'agent-editor.spec.ts',
      'goals.spec.ts',
    ]);
  });

  test.each([
    [
      'a shell consumer of a replaced member',
      (sources: Map<string, string>) =>
        sources.set(
          frame,
          "<script>import { AGENT_EDITOR_COPY } from './copy/agents.ts';</script>{AGENT_EDITOR_COPY.toolPicker.title}",
        ),
    ],
    [
      'an unresolved computed access',
      (sources: Map<string, string>) =>
        sources.set(
          frame,
          "import { AGENT_EDITOR_COPY } from './copy/agents.ts'; AGENT_EDITOR_COPY[key]",
        ),
    ],
    [
      'a destructured parent object',
      (sources: Map<string, string>) =>
        sources.set(
          frame,
          "import { AGENT_EDITOR_COPY } from './copy/agents.ts'; const { toolPicker } = AGENT_EDITOR_COPY;",
        ),
    ],
    [
      'a namespace import',
      (sources: Map<string, string>) =>
        sources.set(frame, "import * as agents from './copy/agents.ts'; agents.AGENT_EDITOR_COPY"),
    ],
    [
      'another export of the module built from the member',
      (sources: Map<string, string>) =>
        sources.set(
          copy,
          `${after}export const MIRROR = { title: AGENT_EDITOR_COPY.toolPicker.title };\n`,
        ),
    ],
  ])('retains conservative coverage for %s', (_name, mutate) => {
    const sources = baseSources();
    mutate(sources);
    // A module that mirrors the member carries the same unchanged line on both sides.
    const mirror = 'export const MIRROR = { title: AGENT_EDITOR_COPY.toolPicker.title };\n';
    const previous = sources.get(copy)?.endsWith(mirror) ? `${before}${mirror}` : before;
    const result = plan([copy, specifications.owner], sources, previous);
    expect(result.comparisons).toContainEqual({
      specification: 'tests/e2e/hooks.spec.ts',
      reason: 'shared-interface',
    });
  });

  test('a change beyond literal text keeps the whole module shared', () => {
    const sources = baseSources();
    sources.set(copy, after.replace("'1 tool'", "'one tool'").replace('count === 1', 'count <= 1'));
    expect(
      plan([copy, specifications.owner], sources).comparisons.map((entry) => entry.reason),
    ).toContain('shared-interface');
  });

  test('narrows a replaced top-level literal the same way as a nested one', () => {
    const sources = baseSources();
    sources.set(copy, after.replace("'Agents'", "'All agents'"));
    // AGENT_PAGE_COPY is read only by the route table, which is part of the shell.
    expect(names(plan([copy, specifications.owner], sources))).toContain('hooks.spec.ts');
  });

  test('the plan output names each visual spec with its reason', () => {
    const result = plan([copy, specifications.owner], baseSources());
    const lines = result.comparisons.map(
      ({ specification, reason }) => `${specification} (${reason})`,
    );
    expect(lines).toEqual([
      'tests/e2e/24-define-agents.spec.ts (changed-capture)',
      'tests/e2e/agent-editor.spec.ts (route-consumer)',
    ]);
  });
});

test('finds a copy module’s actual route when its name differs from the route directory', () => {
  const copy = 'applications/interborough/src/application/copy/memory.ts';
  const memory = 'applications/interborough/tests/e2e/memory.spec.ts';
  const sources = registeredMap([
    [
      'applications/interborough/src/application/routes.ts',
      "pattern: '/agents/:agent/memory', load: () => import('../routes/agents/memory.svelte'),",
    ],
    [
      'applications/interborough/src/routes/agents/memory.svelte',
      "import '../../application/copy/memory.ts';",
    ],
    [copy, 'export const MEMORY_COPY = {};'],
    [memory, "captureForDesignReview(page, { route: '/agents/:agent/memory' })"],
    [
      'applications/interborough/tests/e2e/chat.spec.ts',
      "captureForDesignReview(page, { route: '/chats/new' })",
    ],
  ]);
  expect(
    computeVisualEvidencePlan([copy, memory], {
      paths: new Set(sources.keys()),
      knownSlugs: new Set(),
      read: (path) => sources.get(path),
      selectUnitTests: () => [],
    }),
  ).toEqual({
    comparisons: [{ specification: 'tests/e2e/memory.spec.ts', reason: 'changed-capture' }],
    review_paths: [copy],
    missing_captures: [],
  });
});
