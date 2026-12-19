import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rejectionOf } from '../../testing/testing/src/helpers/promise-outcome.ts';
import {
  blockerLines,
  briefRoute,
  charterRules,
  deliveryRule,
  designLinks,
  designRowIds,
  issueBodyDigestOf,
  issueVerificationLead,
  pathsIn,
  pushRule,
  renderBrief,
  rowCarriage,
  run,
  sectionOf,
  stripShared,
  verificationCommands,
} from './brief.ts';
import type { FetchLike, IssueSummary } from './linear.ts';
import type { Runner } from './process-runner.ts';
import { UsageError } from './process-runner.ts';
import { digest } from './verification-plan.ts';

const description = [
  'Some intro.',
  '',
  '## Execution brief',
  'Add the thing in `scripts/chef/thing.ts` and test it.',
  '### Detail',
  'Nested text stays in the section.',
  '',
  '## Acceptance criteria',
  '- It works.',
  '- It is tested.',
  '',
  '## Files',
  '- `scripts/chef/thing.ts:12`',
  '- `scripts/chef/thing.test.ts`',
  '- `not-a-path`',
  '',
  '## Notes',
  'Ignore me.',
].join('\n');

// A synthetic commit keeps the unit suite independent of checkout depth and Git history.
const pinnedBase = '1'.repeat(40);

const issue = (text: string | null): IssueSummary => ({
  id: 'u1',
  identifier: 'COR-7',
  title: 'Add the thing',
  description: text,
  updatedAt: '2026-10-23T00:00:00Z',
  state: { id: 's', name: 'Todo' },
  team: { id: 't', key: 'COR', parent: null },
});

let sandbox: string;
beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'brief-'));
});
afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

describe('designRowIds and designLinks', () => {
  test('finds bold row IDs and leading row IDs, once each, in order', () => {
    expect(
      designRowIds('* **11a** (Chat): x\n* **12a** (Chat): y\n- 04f: z\n* **11a** again'),
    ).toEqual(['11a', '12a', '04f']);
  });

  test('finds claude.ai artifact links once each', () => {
    const text =
      'See [canvas](https://claude.ai/artifact/GDeC387KnFkpSQoLz86jLw) and <https://claude.ai/artifact/GDeC387KnFkpSQoLz86jLw>.';
    expect(designLinks(text)).toEqual(['https://claude.ai/artifact/GDeC387KnFkpSQoLz86jLw']);
  });
});

describe('rowCarriage', () => {
  test('a dated revision moves rows in and out, in order', () => {
    const body = [
      '## Acceptance criteria',
      '- [ ] 11a: built.',
      '- [ ] 12a: built.',
      '',
      '## Revision 2026-10-31 (chef, split at readiness)',
      '',
      'This issue is now rows 11a and 19b. Row 12a moved to COR-1967.',
      '',
      '## Revision 2026-11-01',
      '',
      '- Dropped 19b: owner decision.',
    ].join('\n');
    const carriage = rowCarriage(body, ['11a', '12a', '19b']);
    expect([...carriage.criteria]).toEqual(['11a']);
    expect(carriage.deferred.size).toBe(0);
  });
});

describe('sectionOf and pathsIn', () => {
  test('takes a section with its nested headings, up to the next peer heading', () => {
    const section = sectionOf(description, /execution\s+brief/i) ?? '';
    expect(section).toContain('Add the thing');
    expect(section).toContain('Nested text');
    expect(section).not.toContain('It works');
    expect(sectionOf(description, /nonexistent/)).toBeUndefined();
  });

  test('finds path-like code spans only and drops line suffixes', () => {
    expect(pathsIn(description)).toEqual(['scripts/chef/thing.ts', 'scripts/chef/thing.test.ts']);
  });
});

describe('renderBrief', () => {
  const options = { paths: [], verify: [], model: 'Sonnet' };

  test('holds the sections, the files, the default verification and every charter rule', () => {
    const text = renderBrief(issue(description), options);
    expect(text).toContain('# COR-7: Add the thing');
    expect(text).toContain('## Execution brief\n\nAdd the thing');
    expect(text).toContain('## Acceptance criteria\n\n- It works.');
    expect(text).not.toContain('Ignore me');
    expect(text).toContain('- `scripts/chef/thing.ts`');
    expect(text).toContain('- `bun scripts/chef/focused-checks.ts`');
    expect(text).not.toContain('- `bun run lint:root`');
    expect(text).toContain('Model: Sonnet');
    for (const rule of charterRules) expect(text).toContain(rule);
  });

  test('explicit paths and verification commands replace the derived ones', () => {
    const text = renderBrief(issue(description), {
      ...options,
      paths: ['a/b.ts'],
      verify: ['bun test a'],
    });
    // The issue's own Files section still travels verbatim; only the owned paths are replaced.
    const owned = sectionOf(text, /^owned paths\b/i) ?? '';
    expect(owned).toContain('- `a/b.ts`');
    expect(owned).not.toContain('thing.test.ts');
    expect(sectionOf(text, /^files\b/i)).toContain('- `scripts/chef/thing.test.ts`');
    expect(text).toContain('- `bun test a`');
    expect(text).not.toContain('- `bun run typecheck:root`');
  });

  test('the default verification is the one focused-checks command', () => {
    expect(verificationCommands([])).toEqual(['bun scripts/chef/focused-checks.ts']);
    expect(verificationCommands(['bun scripts/chef/focused-checks.ts'])).toEqual([
      'bun scripts/chef/focused-checks.ts',
    ]);
  });

  test('explicit verification commands always keep the root lint, once', () => {
    expect(verificationCommands(['bun test a'])).toEqual(['bun test a', 'bun run lint:root']);
    expect(verificationCommands(['bun run lint:root', 'bun test a'])).toEqual([
      'bun run lint:root',
      'bun test a',
    ]);
    const text = renderBrief(issue(description), { ...options, verify: ['bun test a'] });
    expect(text).toContain('- `bun test a`\n- `bun run lint:root`');
  });

  test('a description with neither heading is included whole, and an empty one says so', () => {
    expect(renderBrief(issue('Just prose about `src/x/y.ts`.'), options)).toContain(
      'Just prose about',
    );
    expect(renderBrief(issue('Just prose about `src/x/y.ts`.'), options)).toContain('`src/x/y.ts`');
    expect(renderBrief(issue(null), options)).toContain('no description');
  });

  test('a description with criteria but no execution-brief heading is included whole', () => {
    const body =
      '## Scope\n\nRemove `a/b.ts`.\n\n## Acceptance criteria\n\n- It is gone.\n\n## Verification\n\n`bun test a`';
    const text = renderBrief(issue(body), options);
    expect(text).toContain('Remove `a/b.ts`.');
    expect(text).toContain('- It is gone.');
    expect(text).toContain('`bun test a`');
    expect(text).not.toContain('no description');
  });

  test('carries the design rows even when an execution brief would hide them', () => {
    const body = [
      '## Execution brief',
      'Build the chat header.',
      '',
      '## Acceptance criteria',
      '- [ ] 11a: New chat is built around the composer (board NewChat).',
      '',
      '## Design source',
      '',
      'Prototypes: [canvas](https://claude.ai/artifact/GDeC387KnFkpSQoLz86jLw). Index rows:',
      '* **11a** (Chat): Rebuild New chat around the composer',
      '* **12a** (Chat): Composer bar shows model, effort and permission mode',
    ].join('\n');
    const text = renderBrief(issue(body), options);
    expect(text).toContain('## Design');
    expect(text).toContain('**12a** (Chat): Composer bar');
    expect(text).toContain('https://claude.ai/artifact/GDeC387KnFkpSQoLz86jLw');
    expect(text).toContain('Rows not named in the acceptance criteria: 12a.');
    expect(text).not.toContain('Rows not named in the acceptance criteria: 11a');
    expect(text).toContain('The coordinator runs `bun scripts/design-review-capture.ts`');
    expect(text).toContain('`unverified` block acceptance');
    expect(text).toContain('You run no design-review capture');
    expect(text).not.toContain('capture the screens you changed');
    expect(text).not.toContain('get an implementation review from the `design-reviewer`');
    expect(text).toContain('tmp/chef/briefs/COR-7/boards/');
  });

  test('does not repeat the rows when the whole description is already the brief', () => {
    const body =
      '## Acceptance criteria\n\n- [ ] 11a: done\n\n## Design source\n\n* **11a** (Chat): one\n* **12a** (Chat): two';
    const text = renderBrief(issue(body), options);
    expect(text.split('**12a** (Chat): two')).toHaveLength(2);
    expect(text).toContain('Rows not named in the acceptance criteria: 12a.');
  });

  test('carries a recorded deferral and does not ask the worker to build that row', () => {
    const body = [
      '## Execution brief',
      'Build the chat list.',
      '',
      '## Acceptance criteria',
      '- [ ] 11a: built.',
      '',
      '## Design source',
      '',
      '* **11a** (Chat): one',
      '* **19b** (Every list page): two',
      '',
      '## Scope notes',
      '',
      'Deferred: 19b, because the list pages are redone in COR-2001.',
    ].join('\n');
    const text = renderBrief(issue(body), options);
    expect(text).toContain('Deferred on this issue, do not build: 19b (Deferred: 19b, because');
    expect(text).not.toContain('Rows not named in the acceptance criteria');
  });

  test('tells the worker that a rows-file board is the saved file stem', () => {
    const body = '## Design source\n\n* **11a** (Chat): one';
    expect(renderBrief(issue(body), options)).toContain('the file stem you saved under `boards/`');
  });

  test('a canvas link with no design section takes its rows from the whole description', () => {
    const body =
      'Build it per https://claude.ai/artifact/GDeC387KnFkpSQoLz86jLw.\n\n## Acceptance criteria\n\n- [ ] 11a: built.\n\n## Notes\n\n- 12a: also on the board.';
    const text = renderBrief(issue(body), options);
    expect(text).toContain('Rows not named in the acceptance criteria: 12a.');
  });

  test('a row a revision moved elsewhere is reported as moved, not as a missing criterion', () => {
    const body = [
      '## Execution brief',
      'Build the chat list.',
      '',
      '## Acceptance criteria',
      '- [ ] 11b: built.',
      '',
      '## Design source',
      '',
      '* **11a** (Chat): one',
      '* **11b** (Chat): two',
      '',
      '## Revision 2026-11-01',
      '',
      'Row 11a moved to COR-8.',
    ].join('\n');
    const text = renderBrief(issue(body), options);
    expect(text).toContain(
      'Moved off this issue by a revision, do not build: 11a (Row 11a moved to COR-8.)',
    );
    expect(text).not.toContain('Rows not named in the acceptance criteria');
  });

  test('an issue with no design gets no design section', () => {
    expect(renderBrief(issue(description), options)).not.toContain('## Design');
  });

  test('cuts a very long description and says so', () => {
    const text = renderBrief(issue('x'.repeat(40_000)), options);
    expect(text).toContain('description cut at 16000');
    // The description adds at most its 16000 kept characters and the cut note; the charter
    // rules and the other sections are the same in both briefs, so their length is not bounded here.
    const withShortDescription = renderBrief(issue('x'), options);
    expect(text.length - withShortDescription.length).toBeLessThan(16_000 + 100);
  });
});

describe('charter rules', () => {
  test('leave merging to the coordinator', () => {
    const rules = charterRules.join('\n');
    expect(rules).not.toContain('merge-gate.ts --pr');
    expect(rules).toContain('you do not merge');
  });

  test('publishes one stable candidate after focused checks and a revert check', () => {
    const rule = charterRules.find((candidate) => candidate.startsWith('**Push:**')) ?? '';
    expect(rule).not.toContain('after every commit');
    expect(rule).toContain('commit each issue locally');
    expect(rule).toContain('After focused checks pass');
    expect(rule).toContain('one ordinary branch candidate per stable batch or correction round');
    expect(rule).toContain('never to `main`');
    expect(rule).toContain('final required provider verification once');
  });

  test('allows only an explicit recovery checkpoint and keeps it outside delivery', () => {
    expect(pushRule).toContain('Only an explicit owner or coordinator request');
    expect(pushRule).toContain('`steve/recovery/<first-issue>/<full-head-sha>`');
    expect(pushRule).toContain('record that exact ref and the current check status');
    expect(pushRule).toContain('open no pull request or targeted run for it');
    expect(renderBrief(issue(description), { paths: [], verify: [], model: 'Sonnet' })).toContain(
      'Ordinary interrupts preserve the existing local-worktree recovery procedure.',
    );
  });

  test('keeps both worker definitions aligned with the generated candidate policy', () => {
    const workerPolicy = (path: string) =>
      readFileSync(path, 'utf8')
        .split('\n')
        .find((line) => line.startsWith('- Commit each issue locally.'));
    const workerRule = `- ${pushRule[0]?.toUpperCase()}${pushRule.slice(1)}`;
    expect(workerPolicy('.claude/agents/chef-worker.md')).toBe(workerRule);
    expect(workerPolicy('.codex/agents/chef-worker.toml')).toBe(workerRule);
  });

  test('requires an owned-PID and worktree leftovers receipt before handoff', () => {
    expect(charterRules.join('\n')).toContain(
      'leftovers.ts --worktree <owned-worktree> --pids <owned-pid,...>',
    );
    expect(charterRules.join('\n')).toContain('a live owned PID is a reported charter defect');
  });

  const normalize = (text: string) => text.replace(/\s+/g, ' ').toLowerCase();

  test('keep browser suites off the host and send a worker to the CI workflow', () => {
    const rule = normalize(
      charterRules.find((candidate) => candidate.startsWith('**Browser suites:**')) ?? '',
    );
    for (const phrase of [
      'never run a playwright fixture suite',
      'interborough end-to-end suite',
      'design-review capture',
      '`validate` or `harden` on this host',
      'include the dry-run ci plan in the handoff for the coordinator',
      'read the failing test names',
      "download the failing shard's artifact",
    ])
      expect(rule, phrase).toContain(phrase);
  });

  test('send a worker to its scratch directory for logs and temporary files', () => {
    const rule = charterRules.find((candidate) => candidate.startsWith('**Scratch:**')) ?? '';
    expect(rule).toContain('only in the scratch directory this brief names');
  });

  test('forbid ending processes by name or pattern', () => {
    const rule = normalize(
      charterRules.find((candidate) => candidate.startsWith('**Processes:**')) ?? '',
    );
    for (const phrase of ['`pkill`', '`killall`', 'by name or pattern', 'by pid'])
      expect(rule, phrase).toContain(phrase);
  });

  test('state the revert check in the Branch rule', () => {
    const branch = normalize(
      charterRules.find((candidate) => candidate.startsWith('**Branch:**')) ?? '',
    );
    expect(branch).toContain('`bun scripts/chef/revert-check.ts`');
    expect(branch).toContain('`git diff --name-only origin/main...head`');
  });
});

describe('report rule', () => {
  const rule = charterRules.find((candidate) => candidate.startsWith('**Report:**'));

  test('makes the final message the report, after the structured report file', () => {
    expect(rule).toBeDefined();
    expect(rule).toContain('final message is the report');
    expect(rule).toContain('at most 15 lines');
    expect(rule).toContain('create no `report.md`');
    expect(rule).toContain('bun scripts/chef/report.ts write <brief stem>');
    expect(rule).toContain('tmp/chef/<package>/round-<n>/');
  });

  test('no charter rule requires a prose report file', () => {
    expect(charterRules.join('\n')).not.toMatch(/write (?:the )?(?:full )?report(?!\.ts)/i);
  });

  test('a brief carries a version that changes with the issue, and refuses a volatile image path', () => {
    const first = renderBrief(issue(description), { paths: [], verify: [], model: 'Sonnet' });
    const amended = renderBrief(issue(`${description}\n\n16. A new criterion.`), {
      paths: [],
      verify: [],
      model: 'Sonnet',
    });
    const version = (text: string) => /^Brief version: ([0-9a-f]{12})$/m.exec(text)?.[1];
    expect(version(first)).toBeDefined();
    expect(version(amended)).toBeDefined();
    expect(version(amended)).not.toBe(version(first));
    expect(
      version(renderBrief(issue(description), { paths: [], verify: [], model: 'Sonnet' })),
    ).toBe(version(first));
  });

  test('the brief a worker receives carries the report rule', () => {
    const text = renderBrief(issue(description), { paths: [], verify: [], model: 'Sonnet' });
    expect(text).toContain(rule!);
  });
});

describe('the create-task ticket template', () => {
  const template = readFileSync(
    join(import.meta.dir, '../../.agents/skills/create-task/ticket-template.md'),
    'utf8',
  );

  test('has exactly the agreed headings, in order, and no open-questions section', () => {
    expect([...template.matchAll(/^(#{2,3}) (.+)$/gm)].map((match) => match[0])).toEqual([
      '## Brief',
      '## Current behavior',
      '## Acceptance criteria',
      '## Decisions',
      '## Out of scope',
      '## Constraints',
      '## Files',
      '## Verification',
      '## Delivery boundary',
    ]);
  });

  test('every section of a filled template reaches the worker', () => {
    const filled = template.replace(
      /^(## (.+))\n\n<!--[^]*?-->/gm,
      (_match, heading: string, title: string) =>
        title === 'Files'
          ? `${heading}\n\n- \`scripts/chef/thing.ts\``
          : title === 'Verification'
            ? `${heading}\n\n- \`bun test scripts/chef/thing.test.ts\``
            : `${heading}\n\nFilled ${title.toLowerCase()}.`,
    );
    const text = renderBrief(issue(filled), { paths: [], verify: [], model: 'Sonnet' });
    for (const [title, body] of [
      ['Execution brief', 'Filled brief.'],
      ['Current behavior', 'Filled current behavior.'],
      ['Acceptance criteria', 'Filled acceptance criteria.'],
      ['Decisions', 'Filled decisions.'],
      ['Out of scope', 'Filled out of scope.'],
      ['Constraints', 'Filled constraints.'],
      ['Files', '- `scripts/chef/thing.ts`'],
      ['Verification', `${issueVerificationLead}\n\n- \`bun test scripts/chef/thing.test.ts\``],
      ['Delivery boundary', 'Filled delivery boundary.'],
      ['Checks', "The coordinator's checks for this brief; run them as the Checks rule says."],
    ])
      expect(text).toContain(`## ${title}\n\n${body}`);
    expect(text).toContain('- `bun scripts/chef/focused-checks.ts`');
  });
});

// The P-COR-128 trial (2026-11-25): every chef brief dropped the Files entries without a slash
// (`package.json`, where "chained in lint:guards" lands) and replaced the issue's Verification with
// the focused checks alone, and the Delivery rule contradicted the issue's boundary. The issue's
// own sections now travel verbatim; coordinator context sits in sections of its own.
describe('a brief is lossless for the issue sections', () => {
  const sections = new Map<string, string[]>([
    [
      'Brief',
      [
        'The geometry probe measures edges, gaps and insets, but not three defects the owner found.',
      ],
    ],
    [
      'Current behavior',
      [
        '* `measureGeometry` (`testing/testing/src/design-review-geometry-probe.ts` (line 1145)) records boxes. Verified.',
      ],
    ],
    [
      'Acceptance criteria',
      [
        '* AC1: A new rule `identifier-proportional` reports a host and port such as `127.0.0.1:7233`.',
        '* AC2: The guard is chained in `lint:guards`.',
      ],
    ],
    ['Decisions', ['* The tolerance is 1px (planner decision, owner may overturn).']],
    ['Out of scope', ['* Failing CI on these findings.']],
    ['Constraints', ['* Read all boxes in one browser evaluation (`check-separate-box-reads`).']],
    [
      'Files',
      [
        '`testing/testing/src/design-review-geometry-probe.ts`',
        '`package.json`',
        '`applications/interborough/src/application/copy/`',
      ],
    ],
    [
      'Verification',
      [
        '* `bun scripts/chef/focused-checks.ts`',
        '* `bun scripts/bun-test.ts applications/interborough/scripts/design-review-geometry.test.ts`',
        '* `bun scripts/bun-test.ts testing/testing/src/design-review-geometry-probe.integration.test.ts` (it launches a browser)',
        '* `bun run lint:guards`',
        '* The coordinator runs `applications/interborough/tests/e2e/design-review-geometry-probe.spec.ts` in CI.',
      ],
    ],
    ['Delivery boundary', ['A merged pull request.']],
  ]);
  const body = [...sections]
    .map(([title, lines]) => `## ${title}\n\n${lines.join('\n')}`)
    .join('\n\n');

  test('carries every non-empty line of every template section', () => {
    const brief = renderBrief(issue(body), { paths: [], verify: [], model: 'Sonnet' });
    const briefLines = new Set(brief.split('\n').map((line) => line.trim()));
    for (const [title, lines] of sections)
      for (const line of lines) expect(briefLines.has(line), `${title}: ${line}`).toBe(true);
  });

  test("states the issue's boundary and the route that reaches it, never overriding it", () => {
    const brief = renderBrief(issue(body), { paths: [], verify: [], model: 'Sonnet' });
    expect(brief).not.toContain('outranks any delivery wording');
    const boundary = sectionOf(brief, /^delivery\s+boundary\b/i) ?? '';
    expect(boundary).toContain('A merged pull request.');
    expect(boundary).toContain('--route pull-request');
    const branchOnly = renderBrief(
      issue(body.replace('A merged pull request.', 'The change merged into `main`.')),
      { paths: [], verify: [], model: 'Sonnet' },
    );
    expect(sectionOf(branchOnly, /^delivery\s+boundary\b/i)).toContain('deliver.ts --branch');
    // The route the brief promises is the one `--json` reports for the coordinator to take.
    expect(briefRoute(brief)).toBe('pull-request');
    expect(briefRoute(branchOnly)).toBe('branch');
  });

  // Codex on #1305: a description with no brief heading is carried whole, and its boundary must
  // still set the route and gain the route line.
  test('a headingless description takes the route its Delivery boundary names', () => {
    const headingless = [
      '## Scope',
      '',
      'Remove `a/b.ts`.',
      '',
      '## Delivery boundary',
      '',
      'A merged pull request.',
    ].join('\n');
    const brief = renderBrief(issue(headingless), { paths: [], verify: [], model: 'Sonnet' });
    expect(briefRoute(brief)).toBe('pull-request');
    expect(brief).toContain('--route pull-request');
    const branch = renderBrief(
      issue(headingless.replace('A merged pull request.', 'Merged into `main`.')),
      { paths: [], verify: [], model: 'Sonnet' },
    );
    expect(briefRoute(branch)).toBe('branch');
    expect(branch).toContain('deliver.ts --branch');
  });

  test('a boundary cut off a long headingless description still sets the route', () => {
    const long = [
      '## Scope',
      '',
      'x'.repeat(17_000),
      '',
      '## Delivery boundary',
      '',
      'A merged pull request.',
    ].join('\n');
    const brief = renderBrief(issue(long), { paths: [], verify: [], model: 'Sonnet' });
    expect(brief).toContain('[description cut at');
    expect(briefRoute(brief)).toBe('pull-request');
    expect(brief).toContain('A merged pull request.');
  });

  test("names the issue's verification as commands to run, apart from the coordinator's checks", () => {
    const brief = renderBrief(issue(body), { paths: [], verify: [], model: 'Sonnet' });
    expect(sectionOf(brief, /^verification\b/i)).toContain("The issue's verification: run these");
    expect(sectionOf(brief, /^checks\b/i)).toContain('`bun scripts/chef/focused-checks.ts`');
  });
});

describe('the issue body digest', () => {
  // A moved base is accepted when the issue body is unchanged; a claim's state move changes
  // `updatedAt`, so the digest must not include it.
  test('ends every brief, ignores updatedAt and follows the description', () => {
    const brief = renderBrief(issue(description), { paths: [], verify: [], model: 'Sonnet' });
    expect(brief).toContain(`\nIssue body digest: ${issueBodyDigestOf([issue(description)])}\n`);
    expect(issueBodyDigestOf([{ ...issue(description), updatedAt: '2026-11-25T00:00:00Z' }])).toBe(
      issueBodyDigestOf([issue(description)]),
    );
    expect(issueBodyDigestOf([issue(`${description}\n- amended`)])).not.toBe(
      issueBodyDigestOf([issue(description)]),
    );
  });
});

describe('an issue written with a Brief heading and a dated revision', () => {
  const written = [
    '## Brief',
    '',
    'Refuse the thing.',
    '',
    '## Acceptance criteria',
    '',
    '- [ ] The thing is refused (test).',
    '',
    '## Notes',
    '',
    'Not carried.',
    '',
    '## Revision 2026-11-09 (decision)',
    '',
    'Standalone callers keep the old behavior; add a test.',
  ].join('\n');

  test('carries the brief, the criteria and the revision, and leaves other sections out', () => {
    const text = renderBrief(issue(written), { paths: [], verify: [], model: 'Sonnet' });
    expect(text).toContain('## Execution brief\n\nRefuse the thing.');
    expect(text).toContain('## Acceptance criteria\n\n- [ ] The thing is refused (test).');
    expect(text).toContain(
      '## Revision 2026-11-09 (decision)\n\nStandalone callers keep the old behavior; add a test.',
    );
    expect(text).not.toContain('Not carried.');
  });
});

describe('open blockers', () => {
  const blocker = (identifier: string, state: string, stateType: string) => ({
    identifier,
    title: `Title of ${identifier}`,
    state,
    stateType,
  });

  test('lists each open blocker and tells the worker not to start', () => {
    const text = blockerLines({ open: [blocker('COR-3', 'In Progress', 'started')] }).join('\n');
    expect(text).toContain('## Open blockers\n\n- COR-3 [In Progress] Title of COR-3');
    expect(text).toContain('return blocked');
  });

  test('says None only when the relations were read and none is open', () => {
    expect(blockerLines({ open: [] })).toEqual(['## Open blockers', '', 'None', '']);
    expect(blockerLines(undefined).join('\n')).toContain('not read');
    expect(blockerLines({ unreadable: 'more than 100 relations' }).join('\n')).toContain(
      'could not be read: more than 100 relations',
    );
    expect(blockerLines(undefined).join('\n')).not.toContain('None');
  });

  test('a rendered brief carries the section', () => {
    const text = renderBrief(issue(description), {
      paths: [],
      verify: [],
      model: 'Sonnet',
      blockers: { open: [] },
    });
    expect(text).toContain('## Open blockers\n\nNone');
  });
});

describe('run', () => {
  const relations = (open: boolean) => ({
    issue: {
      id: 'uuid-7',
      identifier: 'COR-7',
      relations: { nodes: [], pageInfo: { hasNextPage: false } },
      inverseRelations: {
        nodes: open
          ? [
              {
                type: 'blocks',
                issue: {
                  identifier: 'COR-5',
                  title: 'Earlier',
                  state: { name: 'Ready', type: 'unstarted' },
                },
              },
            ]
          : [],
        pageInfo: { hasNextPage: false },
      },
    },
  });
  const answer =
    (open: boolean, comments: { id: string; body: string; createdAt: string }[] = []): FetchLike =>
    async (_url, init) => {
      const { query } = JSON.parse(init.body as string) as { query: string };
      const data = query.includes('IssueRelations')
        ? relations(open)
        : query.includes('IssueComments')
          ? {
              issue: {
                comments: { nodes: comments, pageInfo: { hasNextPage: false, endCursor: null } },
              },
            }
          : { issue: issue(description) };
      return new Response(JSON.stringify({ data }), { status: 200 });
    };
  const claimComment = (run: string, checkpoint: string, status = 'held') => [
    {
      id: 'c-1',
      createdAt: checkpoint,
      body: `Claim: run ${run}, branch cor-7-x, since 2026-11-10T09:00:00Z, checkpoint ${checkpoint}, head abc1234, status ${status}\n\nWritten by scripts/chef/linear.ts claim.`,
    },
  ];
  const justNow = () => new Date('2026-11-10T12:00:00Z');
  const fetchIssue = answer(false);
  const dependencies = { fetch: fetchIssue, environment: { LINEAR_API_KEY: 'lin_api_test_value' } };
  const pinnedRunner =
    (repository = 'stevekinney/corvidae', base = pinnedBase): Runner =>
    (command) => {
      if (command.join(' ') === 'git rev-parse --show-toplevel')
        return { code: 0, stdout: '/checkout\n', stderr: '' };
      if (command.join(' ') === 'git config --get remote.origin.url')
        return { code: 0, stdout: `git@github.com:${repository}.git\n`, stderr: '' };
      if (command.join(' ') === `git rev-parse --verify ${base}^{commit}`)
        return { code: 0, stdout: `${base}\n`, stderr: '' };
      return { code: 1, stdout: '', stderr: 'unknown git command' };
    };

  test('writes <ID>.md in the output directory and reports it', async () => {
    const result = await run(
      [
        'COR-7',
        '--out-dir',
        sandbox,
        '--repository',
        'stevekinney/corvidae',
        '--base',
        pinnedBase,
        '--json',
      ],
      dependencies,
      pinnedRunner(),
    );
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.output) as { path: string };
    expect(parsed.path).toBe(join(sandbox, 'COR-7.md'));
    expect(readFileSync(parsed.path, 'utf8')).toContain(`Starting base: \`${pinnedBase}\``);
    expect(readFileSync(parsed.path, 'utf8')).toContain('## Charter rules');
    expect(readFileSync(parsed.path, 'utf8')).toContain('## Open blockers\n\nNone');
  });

  test('gives each brief of one issue its own created scratch directory, named in the brief', async () => {
    const scratches: string[] = [];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await run(
        [
          'COR-7',
          '--out-dir',
          sandbox,
          '--repository',
          'stevekinney/corvidae',
          '--base',
          pinnedBase,
          '--json',
        ],
        dependencies,
        pinnedRunner(),
      );
      const parsed = JSON.parse(result.output) as { path: string; scratch: string };
      expect(parsed.scratch).toMatch(/\/scratch\/COR-7-[0-9a-f]{8}$/);
      expect(statSync(parsed.scratch).isDirectory()).toBe(true);
      const text = readFileSync(parsed.path, 'utf8');
      expect(text).toContain(`## Scratch directory\n\n\`${parsed.scratch}\``);
      scratches.push(parsed.scratch);
    }
    expect(scratches[0]).not.toBe(scratches[1]);
  });

  const batchFetchWith =
    (secondBlockers: string[], secondDescription = description): FetchLike =>
    async (_url, init) => {
      const { query, variables } = JSON.parse(init.body as string) as {
        query: string;
        variables: { id: string };
      };
      const second = variables.id === 'COR-8';
      const blocks = (identifier: string) => ({
        type: 'blocks',
        issue: {
          identifier,
          title: `Blocker ${identifier}`,
          state: { name: 'Ready', type: 'unstarted' },
        },
      });
      const data = query.includes('IssueRelations')
        ? {
            issue: {
              id: `uuid-${variables.id}`,
              identifier: variables.id,
              relations: { nodes: [], pageInfo: { hasNextPage: false } },
              inverseRelations: {
                nodes: second ? secondBlockers.map(blocks) : [],
                pageInfo: { hasNextPage: false },
              },
            },
          }
        : query.includes('IssueComments')
          ? {
              issue: { comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } },
            }
          : {
              issue: {
                ...issue(second ? secondDescription : description),
                identifier: variables.id,
                title: second ? 'Second thing' : 'Add the thing',
              },
            };
      return new Response(JSON.stringify({ data }), { status: 200 });
    };
  // A function, because `sandbox` is assigned per test.
  const batchArguments = () => [
    'COR-7',
    'COR-8',
    '--out-dir',
    sandbox,
    '--repository',
    'stevekinney/corvidae',
    '--base',
    pinnedBase,
  ];

  describe("owner's standing rules", () => {
    const heading = "## Owner's standing rules";
    const uiDescription = description.replace(
      'scripts/chef/thing.ts:12',
      'components/core/src/button.tsx:12',
    );
    const nonUiOverride = ['--path', 'scripts/chef/thing.ts'];
    const guardedSource = 'documentation/repository/owner-rules.json';
    const reviewSource = '.agents/skills/design-review/SKILL.md';
    const guardedFixture = JSON.stringify({
      rules: [{ rule: 'Shared instruction.' }, { rule: 'Second guarded instruction.' }],
    });
    const reviewFixture = [
      "## The owner's standing rules",
      '',
      'Context for reviewers.',
      '',
      '- First review instruction.',
      '- Shared instruction.',
      '',
      '## Next section',
      '',
      '- An unrelated bullet.',
    ].join('\n');
    const expected = [
      `Starting base: \`${pinnedBase}\``,
      '',
      heading,
      '',
      '### Guarded rules',
      '',
      '- Shared instruction.',
      '- Second guarded instruction.',
      '',
      '### Review rules',
      '',
      '- First review instruction.',
      '- Shared instruction.',
    ].join('\n');
    const mcpHeading = '## Cinder MCP';
    const mcpUrl = 'https://cinder.website/mcp';
    const mcpTools = [
      'search_components',
      'get_component',
      'compare_components',
      'get_guidance',
      'find_tokens',
      'get_rule_guidance',
    ];

    function writeSources(guarded = guardedFixture, review = reviewFixture): void {
      mkdirSync(join(sandbox, 'documentation/repository'), { recursive: true });
      mkdirSync(join(sandbox, '.agents/skills/design-review'), { recursive: true });
      writeFileSync(join(sandbox, guardedSource), guarded);
      writeFileSync(join(sandbox, reviewSource), review);
    }

    function runWithRules(identifiers: string[], fetch: FetchLike, paths = nonUiOverride) {
      const pinned = pinnedRunner();
      const runner: Runner = (command, options) =>
        command.join(' ') === 'git rev-parse --path-format=absolute --git-common-dir'
          ? { code: 0, stdout: join(sandbox, '.git'), stderr: '' }
          : pinned(command, options);
      return run(
        [...identifiers, '--repository', 'stevekinney/corvidae', '--base', pinnedBase, ...paths],
        { ...dependencies, fetch },
        runner,
      );
    }

    function writtenBrief(stem: string): string {
      return readFileSync(join(sandbox, 'tmp', 'chef', 'briefs', `${stem}.md`), 'utf8');
    }

    const uiIssue = batchFetchWith([], uiDescription);

    test('carries both current sources in order when Files names UI and the override does not', async () => {
      writeSources();
      const result = await runWithRules(['COR-8'], uiIssue);
      expect(result.code, result.output).toBe(0);
      const text = writtenBrief('COR-8');
      expect(text).toContain(`${expected}\n\n${mcpHeading}`);
      expect(text).toContain('\n\n## Files\n\n- `components/core/src/button.tsx:12`');
      expect(text.split(heading)).toHaveLength(2);
      expect(text.split('- Shared instruction.')).toHaveLength(3);
      expect(text).not.toContain('An unrelated bullet.');

      writeSources(guardedFixture.replace('Second guarded instruction.', 'Updated instruction.'));
      const updated = await runWithRules(['COR-8'], uiIssue);
      expect(updated.code, updated.output).toBe(0);
      expect(writtenBrief('COR-8')).toContain('- Updated instruction.');
    });

    test('carries the section once before Files when only one issue in a batch names UI', async () => {
      writeSources();
      const result = await runWithRules(['COR-7', 'COR-8'], uiIssue);
      expect(result.code, result.output).toBe(0);
      const text = writtenBrief('COR-7_COR-8');
      expect(text).toContain(expected);
      expect(text.split(heading)).toHaveLength(2);
    });

    test('does not read the sources when neither path list names UI', async () => {
      const result = await runWithRules(['COR-7'], uiIssue, [
        '--path',
        'components/core/src-other/button.tsx',
      ]);
      expect(result.code, result.output).toBe(0);
      expect(writtenBrief('COR-7')).not.toContain(heading);
    });

    test('carries the rules when only the override names UI', async () => {
      writeSources();
      const result = await runWithRules(['COR-7'], uiIssue, [
        '--path',
        'components/examples/browser/fixture-support/src/example.ts',
      ]);
      expect(result.code, result.output).toBe(0);
      expect(writtenBrief('COR-7')).toContain(expected);
    });

    describe('Cinder MCP', () => {
      const nonUiIssue = batchFetchWith([], description);

      test('a UI brief names the server, its address and each tool, once', async () => {
        writeSources();
        const result = await runWithRules(['COR-8'], uiIssue);
        expect(result.code, result.output).toBe(0);
        const text = writtenBrief('COR-8');
        expect(text.split(mcpHeading)).toHaveLength(2);
        expect(text).toContain(mcpUrl);
        for (const tool of mcpTools) expect(text).toContain(`\`${tool}\``);
      });

      test.each(['editor', 'terminal'])(
        'a brief for %s component sources is a UI brief and names the server',
        async (component) => {
          writeSources();
          const result = await runWithRules(['COR-7'], nonUiIssue, [
            '--path',
            `components/${component}/src/example.ts`,
          ]);
          expect(result.code, result.output).toBe(0);
          const text = writtenBrief('COR-7');
          expect(text).toContain(heading);
          expect(text.split(mcpHeading)).toHaveLength(2);
          expect(text).toContain(mcpUrl);
        },
      );

      test('a brief with no interface files does not name the server', async () => {
        const result = await runWithRules(['COR-7'], nonUiIssue);
        expect(result.code, result.output).toBe(0);
        const text = writtenBrief('COR-7');
        expect(text).not.toContain(mcpHeading);
        expect(text).not.toContain(mcpUrl);
      });

      test('a batch brief names the server once when an issue names interface files', async () => {
        writeSources();
        const result = await runWithRules(['COR-7', 'COR-8'], uiIssue);
        expect(result.code, result.output).toBe(0);
        const text = writtenBrief('COR-7_COR-8');
        expect(text.split(mcpHeading)).toHaveLength(2);
        expect(text).toContain(mcpUrl);
      });

      test('a batch brief with no interface files does not name the server', async () => {
        const result = await runWithRules(['COR-7', 'COR-8'], nonUiIssue);
        expect(result.code, result.output).toBe(0);
        const text = writtenBrief('COR-7_COR-8');
        expect(text).not.toContain(mcpHeading);
        expect(text).not.toContain(mcpUrl);
      });
    });

    test.each([
      ['missing rules array', guardedSource, '{}', reviewFixture],
      ['missing heading', reviewSource, guardedFixture, '## Other rules\n\n- Another rule.'],
    ])(
      'refuses a UI brief with a %s and names the source',
      async (_label, source, guarded, review) => {
        writeSources(guarded, review);
        const result = await runWithRules(['COR-8'], uiIssue);
        expect(result.code).toBe(1);
        expect(result.output).toContain(source);
        expect(existsSync(join(sandbox, 'tmp', 'chef', 'briefs', 'COR-8.md'))).toBe(false);
      },
    );
  });

  test('a batch issue blocked only by an earlier issue of the same batch is dispatchable', async () => {
    const result = await run(
      batchArguments(),
      { ...dependencies, fetch: batchFetchWith(['COR-7']) },
      pinnedRunner(),
    );
    expect(result.code).toBe(0);
    expect(readdirSync(sandbox)).toContain('COR-7_COR-8.md');
  });

  test('a refusal names each blocked issue and its outside blocker, without --json', async () => {
    const result = await run(
      batchArguments(),
      { ...dependencies, fetch: batchFetchWith(['COR-7', 'COR-5']) },
      pinnedRunner(),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain('- COR-8: blocked by COR-5');
    expect(result.output).not.toContain('COR-7,');
  });

  test('several IDs write one batch brief: each issue under its own heading, in order, charter once', async () => {
    const blocker = (identifier: string) => ({
      type: 'blocks',
      issue: {
        identifier,
        title: `Blocker ${identifier}`,
        state: { name: 'Ready', type: 'unstarted' },
      },
    });
    const batchFetch: FetchLike = async (_url, init) => {
      const { query, variables } = JSON.parse(init.body as string) as {
        query: string;
        variables: { id: string };
      };
      const second = variables.id === 'COR-8';
      const data = query.includes('IssueRelations')
        ? {
            issue: {
              id: `uuid-${variables.id}`,
              identifier: variables.id,
              relations: { nodes: [], pageInfo: { hasNextPage: false } },
              inverseRelations: {
                nodes: second ? [blocker('COR-7'), blocker('COR-5')] : [],
                pageInfo: { hasNextPage: false },
              },
            },
          }
        : query.includes('IssueComments')
          ? {
              issue: { comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } },
            }
          : {
              issue: {
                ...issue(description),
                identifier: variables.id,
                title: second ? 'Second thing' : 'Add the thing',
              },
            };
      return new Response(JSON.stringify({ data }), { status: 200 });
    };
    const result = await run(
      [
        'COR-7',
        'COR-8',
        '--out-dir',
        sandbox,
        '--repository',
        'stevekinney/corvidae',
        '--base',
        pinnedBase,
        '--json',
      ],
      {
        ...dependencies,
        fetch: batchFetch,
      },
      pinnedRunner(),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain('not dispatchable');
    expect(readdirSync(sandbox)).toEqual([]);
  });

  test('a batch of repeated or malformed IDs is a UsageError', async () => {
    expect(await rejectionOf(run(['COR-7', 'COR-7'], dependencies))).toBeInstanceOf(UsageError);
    expect(await rejectionOf(run(['COR-7', 'nope'], dependencies))).toBeInstanceOf(UsageError);
  });

  test('refuses a brief that points at an image in a temporary folder', async () => {
    const volatile: FetchLike = async (url, init) => {
      const { query } = JSON.parse(init.body as string) as { query: string };
      if (query.includes('IssueRelations') || query.includes('IssueComments'))
        return fetchIssue(url, init);
      return new Response(
        JSON.stringify({
          data: {
            issue: issue(
              description.replace(
                '- It works.',
                '- It works, as /private/tmp/claude/images/shot.png shows.',
              ),
            ),
          },
        }),
        { status: 200 },
      );
    };
    const result = await run(['COR-7', '--stdout'], { ...dependencies, fetch: volatile });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain('report.ts attach');
    expect(result.output).toContain('/private/tmp/claude/images/shot.png');
  });

  test('a read-only --stdout brief creates and names no scratch directory', async () => {
    const result = await run(['COR-7', '--stdout'], dependencies);
    expect(result.output).not.toContain('\n## Scratch directory\n');
  });

  test('writes the open blockers it reads from Linear', async () => {
    const result = await run(
      [
        'COR-7',
        '--out-dir',
        sandbox,
        '--repository',
        'stevekinney/corvidae',
        '--base',
        pinnedBase,
        '--json',
      ],
      {
        ...dependencies,
        fetch: answer(true),
      },
      pinnedRunner(),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain('not dispatchable');
  });

  test('returns the validated assignment, verification plan, and blocked dispatch gate in JSON', async () => {
    const result = await run(
      ['COR-7', '--stdout', '--json', '--repository', 'stevekinney/corvidae', '--base', pinnedBase],
      {
        ...dependencies,
        fetch: answer(true),
      },
      pinnedRunner(),
    );
    const parsed = JSON.parse(result.output) as {
      assignment: {
        criteria: { id: string; text: string }[];
        allowedConsequentialActions: string[];
        sourceReferences: unknown[];
      };
      verificationPlan: { obligations: unknown[]; risks: Record<string, string> };
      gate: { status: string; dispatchable: boolean; blockers: { identifier: string }[] };
    };
    expect(parsed.assignment.criteria.map((criterion) => criterion.id)).toEqual([
      'AC-b22550984ae4',
      'AC-9d2aef7a79fa',
    ]);
    expect(parsed.assignment.allowedConsequentialActions).not.toContain('deploy');
    expect(parsed.assignment.sourceReferences).toHaveLength(1);
    expect(parsed.verificationPlan.obligations.length).toBeGreaterThan(0);
    expect(Object.keys(parsed.verificationPlan.risks)).toHaveLength(9);
    expect(parsed.gate).toMatchObject({
      status: 'blocked',
      dispatchable: false,
      blockers: [{ identifier: 'COR-5' }],
    });
  });

  test('uses injected Git primitives to accept only the checkout repository and an immutable revision', async () => {
    const command = [
      'COR-7',
      '--out-dir',
      sandbox,
      '--repository',
      'stevekinney/corvidae',
      '--base',
      pinnedBase,
      '--json',
    ];
    const accepted = await run(command, dependencies, pinnedRunner());
    expect(accepted.code).toBe(0);
    const invalidDirectory = join(sandbox, 'rejected');
    for (const runner of [
      pinnedRunner('someone-else/corvidae'),
      pinnedRunner('stevekinney/corvidae', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
    ]) {
      const result = await run(
        command.map((part) => (part === sandbox ? invalidDirectory : part)),
        dependencies,
        runner,
      );
      const parsed = JSON.parse(result.output) as {
        assignment: {
          identity: {
            identifier: string;
            revision: string;
            repository: string;
            base: string;
            digest: string;
          };
        };
        gate: {
          identityErrors: string[];
          blockers: unknown[];
          unreadableDependencies: unknown[];
          claimStatus: string;
        };
        scratch: string;
      };
      expect(result.code).toBe(1);
      expect(parsed.assignment.identity).toEqual({
        identifier: 'COR-7',
        revision: '2026-10-23T00:00:00Z',
        repository: 'stevekinney/corvidae',
        base: pinnedBase,
        digest: expect.any(String),
      });
      expect(parsed.gate.identityErrors.length).toBeGreaterThan(0);
      expect(parsed.gate.blockers).toEqual([]);
      expect(parsed.gate.unreadableDependencies).toEqual([]);
      expect(parsed.gate.claimStatus).toBe('none');
      expect(parsed.scratch).toContain('/scratch/COR-7-');
    }
    expect(existsSync(invalidDirectory)).toBe(false);
    expect(readdirSync(sandbox).toSorted()).toEqual(['COR-7.md', 'scratch']);
  });

  test('accepts verified design content through the CLI context path and rejects missing or changed content', async () => {
    const locator = 'https://claude.ai/artifact/GDeC387KnFkpSQoLz86jLw';
    const duplicateLocator = 'https://claude.ai/artifact/HDeC387KnFkpSQoLz86jLw';
    const designDescription = `${description}\n\n## Design source\n${locator}\n${duplicateLocator}`;
    const designFetch: FetchLike = async (_url, init) => {
      const { query } = JSON.parse(init.body as string) as { query: string };
      const data = query.includes('IssueRelations')
        ? relations(false)
        : query.includes('IssueComments')
          ? {
              issue: { comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } },
            }
          : { issue: issue(designDescription) };
      return new Response(JSON.stringify({ data }), { status: 200 });
    };
    const context = join(sandbox, 'design-context.json');
    writeFileSync(
      context,
      JSON.stringify([
        { locator, content: 'verified design v1' },
        { locator: duplicateLocator, content: 'verified design v1' },
      ]),
    );
    const command = [
      'COR-7',
      '--out-dir',
      sandbox,
      '--repository',
      'stevekinney/corvidae',
      '--base',
      pinnedBase,
      '--context',
      context,
      '--json',
    ];
    const valid = await run(command, { ...dependencies, fetch: designFetch }, pinnedRunner());
    expect(valid.code).toBe(0);
    const first = JSON.parse(valid.output) as {
      assignments: { identity: { digest: string } }[];
      scratch: string;
      path: string;
    };
    const firstSnapshot = join(first.scratch, `context-${digest('verified design v1')}.txt`);
    const firstText = readFileSync(first.path, 'utf8');
    expect(firstText).toContain('Use these pinned bytes; do not refetch live sources.');
    expect(readFileSync(firstSnapshot, 'utf8')).toBe('verified design v1');
    for (const reference of [locator, duplicateLocator])
      expect(firstText).toContain(
        `- ${reference} → ${digest('verified design v1')} → \`${firstSnapshot}\``,
      );
    expect(readdirSync(first.scratch)).toEqual([`context-${digest('verified design v1')}.txt`]);
    const missingOutDirectory = join(sandbox, 'missing-context');
    const missing = await run(
      command
        .filter((part) => part !== '--context' && part !== context)
        .map((part) => (part === sandbox ? missingOutDirectory : part)),
      { ...dependencies, fetch: designFetch },
      pinnedRunner(),
    );
    expect(missing.code).toBe(1);
    expect(JSON.parse(missing.output).gate.missingContext).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ locator, access: 'unreadable' }),
        expect.objectContaining({ locator: duplicateLocator, access: 'unreadable' }),
      ]),
    );
    expect(existsSync(missingOutDirectory)).toBe(false);
    writeFileSync(
      context,
      JSON.stringify([
        { locator, content: 'verified design v2' },
        { locator: duplicateLocator, content: 'verified design v1' },
      ]),
    );
    const changed = await run(command, { ...dependencies, fetch: designFetch }, pinnedRunner());
    expect(changed.code).toBe(0);
    expect(JSON.parse(changed.output).assignments[0].identity.digest).not.toBe(
      first.assignments[0]?.identity.digest,
    );
    expect(
      readFileSync(join(first.scratch, `context-${digest('verified design v1')}.txt`), 'utf8'),
    ).toBe('verified design v1');
    const changedParsed = JSON.parse(changed.output) as { scratch: string; path: string };
    const changedSnapshot = join(
      changedParsed.scratch,
      `context-${digest('verified design v2')}.txt`,
    );
    expect(readFileSync(changedSnapshot, 'utf8')).toBe('verified design v2');
    expect(readFileSync(changedParsed.path, 'utf8')).toContain(
      `- ${locator} → ${digest('verified design v2')} → \`${changedSnapshot}\``,
    );
    const batchOutDirectory = join(sandbox, 'batch');
    const batchFetch: FetchLike = async (_url, init) => {
      const { query, variables } = JSON.parse(init.body as string) as {
        query: string;
        variables: { id: string };
      };
      const data = query.includes('IssueRelations')
        ? relations(false)
        : query.includes('IssueComments')
          ? {
              issue: { comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } },
            }
          : { issue: { ...issue(designDescription), identifier: variables.id } };
      return new Response(JSON.stringify({ data }), { status: 200 });
    };
    const batch = await run(
      [
        'COR-7',
        'COR-8',
        '--out-dir',
        batchOutDirectory,
        '--repository',
        'stevekinney/corvidae',
        '--base',
        pinnedBase,
        '--context',
        context,
        '--json',
      ],
      { ...dependencies, fetch: batchFetch },
      pinnedRunner(),
    );
    expect(batch.code).toBe(0);
    const batchParsed = JSON.parse(batch.output) as { scratch: string; path: string };
    const batchSnapshot = join(batchParsed.scratch, `context-${digest('verified design v2')}.txt`);
    expect(readFileSync(batchSnapshot, 'utf8')).toBe('verified design v2');
    expect(readFileSync(batchParsed.path, 'utf8')).toContain(`\`${batchSnapshot}\``);
    const previewBefore = readdirSync(sandbox).toSorted();
    const preview = await run(
      ['COR-7', '--stdout', '--json', '--context', context],
      { ...dependencies, fetch: designFetch },
      pinnedRunner(),
    );
    expect(preview.code).toBe(0);
    expect(JSON.parse(preview.output).text).not.toContain('## Verified context snapshots');
    expect(readdirSync(sandbox).toSorted()).toEqual(previewBefore);
    writeFileSync(
      context,
      JSON.stringify([{ locator, content: 'verified design v2', digest: 'wrong' }]),
    );
    const rejected = await rejectionOf(
      run(command, { ...dependencies, fetch: designFetch }, pinnedRunner()),
    );
    expect(rejected).toBeInstanceOf(UsageError);
    if (!(rejected instanceof UsageError)) throw rejected;
    expect(rejected.message).toBe('--context digest does not match its content.');
  });

  test('reports a missing issue as exit 1 and bad usage as a UsageError', async () => {
    const missing: FetchLike = async () =>
      new Response(JSON.stringify({ data: { issue: null } }), { status: 200 });
    const result = await run(['COR-9', '--out-dir', sandbox], { ...dependencies, fetch: missing });
    expect(result.code).toBe(1);
    expect(result.output).toContain('No issue COR-9');
    expect(await rejectionOf(run([], dependencies))).toBeInstanceOf(UsageError);
    expect(await rejectionOf(run(['not an id'], dependencies))).toBeInstanceOf(UsageError);
  });

  test('prints the live claim in the brief when it is this run\'s, and "None" without one', async () => {
    const none = await run(['COR-7', '--stdout'], dependencies);
    expect(none.output).toContain('## Claim\n\nnone');
    const mine = await run(
      [
        'COR-7',
        '--out-dir',
        sandbox,
        '--repository',
        'stevekinney/corvidae',
        '--base',
        pinnedBase,
        '--run',
        'run-a',
        '--json',
      ],
      {
        ...dependencies,
        fetch: answer(false, claimComment('run-a', '2026-11-10T11:00:00Z')),
        now: justNow,
      },
      pinnedRunner(),
    );
    expect(mine.code).toBe(0);
    const text = readFileSync(join(sandbox, 'COR-7.md'), 'utf8');
    expect(text).toContain(
      '## Claim\n\nheld by run run-a on branch cor-7-x since 2026-11-10T09:00:00Z, last checkpoint 2026-11-10T11:00:00Z, head abc1234',
    );
    expect(text).toContain(
      'Checkpoint after every push, with the pushed head: `bun scripts/chef/linear.ts claim COR-7 --run run-a --branch cor-7-x --head <sha>`.',
    );
  });

  test("another run's live claim is exit 1 and no brief is written, with or without --run", async () => {
    const held = {
      ...dependencies,
      fetch: answer(false, claimComment('run-a', '2026-11-10T11:00:00Z')),
      now: justNow,
    };
    for (const extra of [['--run', 'run-b'], []]) {
      const result = await run(
        [
          'COR-7',
          '--out-dir',
          sandbox,
          '--repository',
          'stevekinney/corvidae',
          '--base',
          pinnedBase,
          ...extra,
        ],
        held,
        pinnedRunner(),
      );
      expect(result.code).toBe(1);
      expect(result.output).toContain('held by run run-a on branch cor-7-x');
      expect(result.output).toContain('no brief was written');
    }
    expect(readdirSync(sandbox)).toEqual([]);
  });

  test('a released or expired claim does not refuse the brief; --stdout prints a foreign one', async () => {
    for (const comments of [
      claimComment('run-a', '2026-11-10T11:00:00Z', 'released'),
      claimComment('run-a', '2026-11-09T11:59:00Z'),
    ]) {
      const result = await run(
        [
          'COR-7',
          '--out-dir',
          sandbox,
          '--repository',
          'stevekinney/corvidae',
          '--base',
          pinnedBase,
          '--run',
          'run-b',
        ],
        {
          ...dependencies,
          fetch: answer(false, comments),
          now: justNow,
        },
        pinnedRunner(),
      );
      expect(result.code).toBe(0);
    }
    const scout = await run(['COR-7', '--stdout', '--run', 'run-b'], {
      ...dependencies,
      fetch: answer(false, claimComment('run-a', '2026-11-10T11:00:00Z')),
      now: justNow,
    });
    expect(scout.code).toBe(0);
    expect(scout.output).toContain('held by run run-a');
  });

  const explode = () => {
    throw new Error('the read-only mode must not run git or touch a checkout');
  };

  test('--stdout prints the brief and writes nothing, with no checkout lookup', async () => {
    const before = readdirSync(sandbox);
    const result = await run(['COR-7', '--stdout'], dependencies, explode);
    expect(result.code).toBe(0);
    expect(result.output).toStartWith('# COR-7: Add the thing');
    expect(result.output).toContain('## Charter rules');
    expect(readdirSync(sandbox)).toEqual(before);
  });

  test('--stdout --json carries the text and its size; --out-dir is refused with it', async () => {
    const result = await run(['COR-7', '--stdout', '--json'], dependencies, explode);
    const parsed = JSON.parse(result.output) as { text: string; bytes: number };
    expect(parsed.bytes).toBe(Buffer.byteLength(parsed.text));
    expect(
      await rejectionOf(run(['COR-7', '--stdout', '--out-dir', sandbox], dependencies)),
    ).toBeInstanceOf(UsageError);
  });
});

describe('shared programme text', () => {
  const preamble = 'The programme preamble line.\n'.repeat(400);
  const sharedBody = `Source of truth: https://linear.app/team/document/chat-board-programme-abc123\n\n${preamble}`;
  const text = [
    '## Execution brief',
    'Do the part.',
    '',
    '## Shared programme text',
    '',
    sharedBody,
    '## Acceptance criteria',
    '- Done.',
  ].join('\n');

  test('a section that says it is shared and links its document is replaced by the link', () => {
    const stripped = stripShared(text);
    expect(stripped.omitted).toEqual([
      {
        heading: 'Shared programme text',
        link: 'https://linear.app/team/document/chat-board-programme-abc123',
        bytes: Buffer.byteLength(sharedBody.trim()),
      },
    ]);
    expect(stripped.text).not.toContain('The programme preamble line.');
    expect(stripped.text).toContain('Shared programme text, not repeated here: https://linear.app');
    expect(stripped.text).toContain('## Acceptance criteria');
  });

  test('a repository Markdown path counts as the link; a shared section with no link stays', () => {
    const byPath = stripShared(
      '## Programme preamble\n\nSee `documentation/repository/chat.md`.\nBody.\n',
    );
    expect(byPath.omitted[0]?.link).toBe('documentation/repository/chat.md');
    const unlinked = stripShared('## Shared context\n\nNo link here.\nBody.\n');
    expect(unlinked.omitted).toEqual([]);
    expect(unlinked.text).toContain('Body.');
  });

  test('an ordinary section is never stripped', () => {
    const plain = '## Notes\n\nhttps://example.com/x\nstays\n';
    expect(stripShared(plain)).toEqual({ text: plain, omitted: [] });
  });

  test('a brief carries the link, not the preamble, and ends with its exact size', () => {
    const brief = renderBrief(issue(text), { paths: [], verify: [], model: 'Sonnet' });
    expect(brief).not.toContain('The programme preamble line.');
    expect(brief).toContain('chat-board-programme-abc123');
    const match = /\nSize: (\d+) bytes\.\n$/.exec(brief);
    expect(match).not.toBeNull();
    expect(Number(match?.[1])).toBe(Buffer.byteLength(brief));
  });
});

describe('the delivery rule', () => {
  test('every brief carries it once, as the one Delivery rule', () => {
    const brief = renderBrief(issue(description), { paths: [], verify: [], model: 'Sonnet' });
    expect(brief.split(deliveryRule).length - 1).toBe(1);
    expect(charterRules.filter((rule) => rule.startsWith('**Delivery:**'))).toHaveLength(1);
    expect(deliveryRule.split('. ')).toHaveLength(1);
  });
});

describe('design rows need rows.resolved.json', () => {
  const designDescription = [
    '## Execution brief',
    'Build the Runs list.',
    '',
    '## Acceptance criteria',
    '- [ ] 11a: Runs reads as cards below 700px (board Runs).',
    '',
    '## Design source',
    'Prototypes: [canvas](https://claude.ai/artifact/GDeC387KnFkpSQoLz86jLw). Index rows:',
    '* **11a** (Runs): Runs list as cards',
  ].join('\n');
  const fetcher =
    (text: string): FetchLike =>
    async (_url, init) => {
      const { query } = JSON.parse(init.body as string) as { query: string };
      const data = query.includes('IssueRelations')
        ? {
            issue: {
              id: 'uuid-7',
              identifier: 'COR-7',
              relations: { nodes: [], pageInfo: { hasNextPage: false } },
              inverseRelations: { nodes: [], pageInfo: { hasNextPage: false } },
            },
          }
        : query.includes('IssueComments')
          ? {
              issue: { comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } },
            }
          : { issue: issue(text) };
      return new Response(JSON.stringify({ data }), { status: 200 });
    };
  const runner: Runner = (command) => {
    if (command.join(' ') === 'git rev-parse --show-toplevel')
      return { code: 0, stdout: '/checkout\n', stderr: '' };
    if (command.join(' ') === 'git config --get remote.origin.url')
      return { code: 0, stdout: 'git@github.com:stevekinney/corvidae.git\n', stderr: '' };
    if (command.join(' ') === `git rev-parse --verify ${pinnedBase}^{commit}`)
      return { code: 0, stdout: `${pinnedBase}\n`, stderr: '' };
    return { code: 1, stdout: '', stderr: 'unknown git command' };
  };
  const command = (text: string) => ({
    argv: [
      'COR-7',
      '--out-dir',
      sandbox,
      '--repository',
      'stevekinney/corvidae',
      '--base',
      pinnedBase,
      '--context',
      (() => {
        const context = join(sandbox, 'design-context.json');
        writeFileSync(
          context,
          JSON.stringify([
            {
              locator: 'https://claude.ai/artifact/GDeC387KnFkpSQoLz86jLw',
              content: 'verified design',
            },
          ]),
        );
        return context;
      })(),
      '--json',
    ],
    dependencies: {
      fetch: fetcher(text),
      environment: { LINEAR_API_KEY: 'lin_api_test_value' },
    },
  });
  const resolvedFile = (overrides: Record<string, unknown> = {}) =>
    JSON.stringify({
      version: 2,
      issue: 'COR-7',
      rows: [
        {
          id: '11a',
          board: 'Runs',
          text: 'Runs as cards',
          states: [
            { route: '/runs', state: '100 runs', kind: 'many' },
            {
              route: '/runs',
              state: 'ready',
              kind: 'ready',
              witness: {
                specification: 'applications/interborough/tests/e2e/runs-states.spec.ts',
                title: '/runs ready at 375 pixels',
                world: 'sample-world',
                profiles: [
                  {
                    name: 'phone-light',
                    width: 375,
                    theme: 'light',
                    targets: ['runs-list'],
                    visible: 'Runs are visible.',
                    scrolling: 'none',
                  },
                ],
              },
            },
            {
              route: '/runs',
              state: 'empty',
              kind: 'empty',
              witness: {
                specification: 'applications/interborough/tests/e2e/runs-states.spec.ts',
                title: '/runs empty at 375 pixels',
                world: 'sample-world',
                profiles: [
                  {
                    name: 'phone-light',
                    width: 375,
                    theme: 'light',
                    targets: ['runs-list'],
                    visible: 'Runs are visible.',
                    scrolling: 'none',
                  },
                ],
              },
            },
          ],
        },
      ],
      checked: [{ literal: '700px', result: 'conflict' }],
      waivers: [
        { route: '/runs', kind: 'loading', reason: 'Rendering waits for the data.' },
        { route: '/runs', kind: 'error', reason: 'The parent route renders the error.' },
      ],
      conflicts: [
        {
          criterion: 'Runs reads as cards below 700px',
          rows: ['11a'],
          resolution: 'decision',
          reason: 'the board draws cards at 640px; the issue threshold of 700px wins',
        },
      ],
      ...overrides,
    });

  test('an issue with rows and no resolved file exits 1 and writes no brief', async () => {
    const { argv, dependencies } = command(designDescription);
    const result = await run(argv, dependencies, runner);
    expect(result.code).toBe(1);
    const parsed = JSON.parse(result.output) as {
      ok: boolean;
      error: string;
      needsResolvedRows: boolean;
    };
    expect(parsed.ok).toBe(false);
    expect(parsed.needsResolvedRows).toBe(true);
    expect(parsed.error).toContain('design rows are not resolved');
    expect(parsed.error).toContain('rows.resolved.json');
    expect(existsSync(join(sandbox, 'COR-7.md'))).toBe(false);
  });

  test('refuses a resolved file that leaves a literal criterion unchecked', async () => {
    mkdirSync(join(sandbox, 'COR-7'), { recursive: true });
    writeFileSync(join(sandbox, 'COR-7', 'rows.resolved.json'), resolvedFile({ checked: [] }));
    const { argv, dependencies } = command(designDescription);
    const result = await run(argv, dependencies, runner);
    expect(result.code).toBe(1);
    expect(result.output).toContain('literal criterion 700px was not checked');
  });

  test('writes the brief, and renders the decisions and declared states, once the file is valid', async () => {
    mkdirSync(join(sandbox, 'COR-7'), { recursive: true });
    writeFileSync(join(sandbox, 'COR-7', 'rows.resolved.json'), resolvedFile());
    const { argv, dependencies } = command(designDescription);
    const result = await run(argv, dependencies, runner);
    expect(result.code).toBe(0);
    const text = readFileSync(join(sandbox, 'COR-7.md'), 'utf8');
    expect(text).toContain('Decision (rows 11a): Runs reads as cards below 700px.');
    expect(text).toContain(
      'Row 11a declares: /runs "100 runs" (many); /runs "ready" (ready); /runs "empty" (empty)',
    );
    expect(text).not.toContain('Physical witness for /runs "100 runs"');
  });

  test('an issue without design rows needs no resolved file', async () => {
    const { argv, dependencies } = command(description);
    const result = await run(argv, dependencies, runner);
    expect(result.code).toBe(0);
  });
});
