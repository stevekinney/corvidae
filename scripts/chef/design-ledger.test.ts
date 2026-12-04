import { describe, expect, test } from 'bun:test';
import { throwingRejectionOf } from '../../testing/testing/src/helpers/promise-outcome.ts';
import {
  buildLedger,
  parseBoardMap,
  parseCanvasRows,
  readRecordedSource,
  renderLedger,
  renderRowsFile,
  run,
  searchIssues,
} from './design-ledger.ts';
import { createClient, type FetchLike } from './linear.ts';

const canvasIndex = `class Component extends DCLogic {
renderVals() {
var rows = [
['00a', 'Ticketing rule', 'Cinder first: it’s the rule', 'Decided'],
['11a', 'Chat', 'Rebuild New chat around the composer'],
['12a', 'Chat', 'Composer bar shows model, effort and permission mode'],
['19b', 'Every list page', 'Adopt ListDetail'],
['24c', 'Status', 'Status is a dot and a word', 'Decided']
];`;

const issue = (identifier: string, description: string, state = 'Done') => ({
  identifier,
  title: `Issue ${identifier}`,
  description,
  state: { name: state },
});

describe('parseCanvasRows', () => {
  test('reads the rows array of a canvas index board', () => {
    expect(parseCanvasRows(canvasIndex)).toEqual([
      { id: '00a', area: 'Ticketing rule', text: 'Cinder first: it’s the rule', status: 'Decided' },
      { id: '11a', area: 'Chat', text: 'Rebuild New chat around the composer', status: '' },
      {
        id: '12a',
        area: 'Chat',
        text: 'Composer bar shows model, effort and permission mode',
        status: '',
      },
      { id: '19b', area: 'Every list page', text: 'Adopt ListDetail', status: '' },
      { id: '24c', area: 'Status', text: 'Status is a dot and a word', status: 'Decided' },
    ]);
  });

  test('reads the Markdown index form, one row per bullet', () => {
    expect(
      parseCanvasRows(
        '- 11a | Chat | Rebuild New chat | \n- 24c | Status | Dot and word | Decided',
      ),
    ).toEqual([
      { id: '11a', area: 'Chat', text: 'Rebuild New chat', status: '' },
      { id: '24c', area: 'Status', text: 'Dot and word', status: 'Decided' },
    ]);
  });
});

describe('buildLedger', () => {
  const rows = parseCanvasRows(canvasIndex);

  test('classifies each row by where the issues carry it', () => {
    const ledger = buildLedger(rows, [
      issue(
        'COR-1',
        '## Acceptance criteria\n\n- [ ] 11a: New chat is built around the composer.\n\n## Design source\n\n* **11a** (Chat): x\n* **12a** (Chat): y',
      ),
      issue(
        'COR-2',
        '## Acceptance criteria\n\n- [ ] It works.\n\nDeferred: 19b, because the list pages are redone later.',
      ),
    ]);
    const byId = new Map(ledger.rows.map((row) => [row.id, row]));
    expect(byId.get('11a')).toMatchObject({ coverage: 'criterion', criterionIssues: ['COR-1'] });
    expect(byId.get('12a')).toMatchObject({ coverage: 'context-only', contextIssues: ['COR-1'] });
    expect(byId.get('19b')).toMatchObject({ coverage: 'deferred', deferredIssues: ['COR-2'] });
    expect(byId.get('24c')).toMatchObject({ coverage: 'unassigned' });
    expect(byId.get('00a')).toMatchObject({ coverage: 'rule' });
    expect(ledger.gaps.map((row) => row.id)).toEqual(['12a', '24c']);
  });

  test('a row in an open issue counts, so a split that drops a row shows as a gap', () => {
    const ledger = buildLedger(rows, [
      issue('COR-3', '## Acceptance criteria\n\n- [ ] 12a: composer bar.', 'Todo'),
    ]);
    expect(ledger.rows.find((row) => row.id === '12a')?.coverage).toBe('criterion');
    expect(ledger.gaps.map((row) => row.id)).toEqual(['11a', '19b', '24c']);
  });
});

describe('revisions, board maps and the rows file', () => {
  const rows = parseCanvasRows(canvasIndex);

  test('a revision that replaces a criterion moves the row it names', () => {
    const ledger = buildLedger(rows, [
      issue(
        'COR-4',
        '## Acceptance criteria\n\n- [ ] 11a: built.\n\n## Revision 2026-11-01\n\nRow 11a moved to COR-5; this issue now carries 12a.',
      ),
    ]);
    const byId = new Map(ledger.rows.map((row) => [row.id, row.coverage]));
    expect(byId.get('11a')).toBe('context-only');
    expect(byId.get('12a')).toBe('criterion');
  });

  test('reads a board map from pairs or drift headings, and writes every row in order', () => {
    const boards = parseBoardMap(
      '11a | NewChat.dc.html\n## ChatSession (index rows: 12a, 11a)\n## SidebarBefore (index rows: 19b)\n## ListPagePattern (index rows: 19b)',
    );
    expect(boards.get('11a')).toBe('NewChat');
    expect(boards.get('12a')).toBe('ChatSession');
    expect(renderRowsFile(rows, boards)).toBe(
      [
        '00a | Main | Cinder first: it’s the rule [Decided]',
        '11a | NewChat | Rebuild New chat around the composer [Prototyped]',
        '12a | ChatSession | Composer bar shows model, effort and permission mode [Prototyped]',
        '19b | ListPagePattern | Adopt ListDetail [Prototyped]',
        '24c | Main | Status is a dot and a word [Decided]',
        '',
      ].join('\n'),
    );
  });

  test('replaces a literal pipe in the text', () => {
    expect(renderRowsFile([{ id: '01a', area: 'A', text: 'a | b', status: '' }], new Map())).toBe(
      '01a | Main | a / b [Prototyped]\n',
    );
  });
});

describe('renderLedger', () => {
  test('prints one line per row and a summary', () => {
    const text = renderLedger(
      buildLedger(parseCanvasRows(canvasIndex), [
        issue('COR-1', '## Acceptance criteria\n\n- [ ] 11a: done'),
      ]),
    );
    expect(text).toContain('11a | criterion | COR-1');
    expect(text).toContain('12a | unassigned |');
    expect(text).toContain('3 gaps');
  });
});

/** An in-memory Linear holding the programme's issues and the comments posted on them. */
function programme(issues: ReturnType<typeof issue>[]) {
  const comments: { id: string; issue: string; body: string; createdAt: string }[] = [];
  const reply = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
  const fetch: FetchLike = async (_url, init) => {
    const { query, variables } = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as {
      query: string;
      variables: Record<string, string>;
    };
    const of = (identifier: string | undefined) =>
      comments.filter((comment) => comment.issue === identifier);
    if (query.includes('query DesignLedger'))
      return reply({
        issues: {
          nodes: issues.filter((entry) => entry.description.includes(variables['term'] ?? '')),
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      });
    if (query.includes('query IssueRead'))
      return reply({ issue: { id: variables['id'], identifier: variables['id'] } });
    if (query.includes('query IssueComments'))
      return reply({
        issue: {
          comments: {
            nodes: of(variables['id']),
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      });
    if (query.includes('mutation CommentPost')) {
      const id = `comment-${comments.length + 1}`;
      comments.push({
        id,
        issue: variables['issueId'] ?? '',
        body: variables['body'] ?? '',
        createdAt: `2026-12-02T00:00:${String(comments.length).padStart(2, '0')}Z`,
      });
      return reply({ commentCreate: { success: true, comment: { id } } });
    }
    const found = comments.find((comment) => comment.id === variables['id']);
    return reply({
      comment:
        found === undefined
          ? null
          : { id: found.id, body: found.body, issue: { identifier: found.issue } },
    });
  };
  return {
    comments,
    issues,
    dependencies: { fetch, environment: { LINEAR_API_KEY: 'key' } },
  };
}

// COR-2912: the closeout reads the approved index from the programme's issue, not from a file
// someone kept. Every retrieval below starts from Linear alone, as a clean checkout does.
describe('recorded design sources', () => {
  const canvas = 'GDeC387KnFkpSQoLz86jLw';
  const link = `https://claude.ai/artifact/${canvas}`;
  const issues = () => [
    issue(
      'COR-2',
      `${link}\n\n## Acceptance criteria\n\n- [ ] 12a: the composer bar shows the model.\n\nDeferred: 19b, because list pages are redone later.`,
      'Todo',
    ),
    issue(
      'COR-1',
      `${link}\n\n## Acceptance criteria\n\n- [ ] 11a: New chat is built around the composer.\n\n## Design source\n\n* **24c** (Status): a dot and a word`,
    ),
  ];
  const record = ['--canvas', canvas, '--record', 'COR-9', '--approved', 'owner, 2026-11-30'];

  async function withIndex(body: (path: string) => Promise<void>): Promise<void> {
    const path = `${import.meta.dir}/.design-ledger-test-record.txt`;
    await Bun.write(path, canvasIndex);
    try {
      await body(path);
    } finally {
      await Bun.file(path).delete();
    }
  }

  test('an archived index round-trips with its revision, checksum and issue', async () => {
    const linear = programme(issues());
    let recorded = '';
    await withIndex(async (path) => {
      const result = await run(
        [...record, '--index', path, '--revision', '11'],
        linear.dependencies,
      );
      expect(result.code).toBe(0);
      recorded = result.output;
    });
    const checksum = /sha256 ([0-9a-f]{64})/.exec(recorded)?.[1] ?? 'none';
    expect(recorded).toContain('on COR-9');
    expect(recorded).toContain('revision 11');
    const source = await readRecordedSource(createClient(linear.dependencies), 'COR-9', canvas);
    expect(source).toMatchObject({ mode: 'archive', revision: '11', sha256: checksum });
    expect(source.rows).toEqual(parseCanvasRows(canvasIndex));

    const ledger = await run(['--canvas', canvas, '--source', 'COR-9'], linear.dependencies);
    expect(ledger.code).toBe(1);
    expect(ledger.output).toBe(
      [
        `source: archived index recorded on COR-9, revision 11, sha256 ${checksum}, approved owner, 2026-11-30`,
        '00a | rule | ',
        '11a | criterion | COR-1',
        '12a | criterion | COR-2',
        '19b | deferred | COR-2',
        '24c | context-only | COR-1',
        '',
        '5 rows across 2 issues: 1 rule, 2 criterion, 1 deferred, 1 context-only. 1 gaps: 24c.',
      ].join('\n'),
    );
  });

  test('without an export the issues are the index, and the audit says so and what it cannot show', async () => {
    const linear = programme(issues());
    const result = await run([...record, '--from-issues', '--revision', '11'], linear.dependencies);
    expect(result.code).toBe(0);
    const source = await readRecordedSource(createClient(linear.dependencies), 'COR-9', canvas);
    expect(source.mode).toBe('issues');
    expect(source.owners).toEqual({
      '11a': [
        {
          issue: 'COR-1',
          coverage: 'criterion',
          text: ['- [ ] 11a: New chat is built around the composer.'],
        },
      ],
      '12a': [
        {
          issue: 'COR-2',
          coverage: 'criterion',
          text: ['- [ ] 12a: the composer bar shows the model.'],
        },
      ],
      '19b': [
        {
          issue: 'COR-2',
          coverage: 'deferred',
          text: ['Deferred: 19b, because list pages are redone later.'],
        },
      ],
      '24c': [{ issue: 'COR-1', coverage: 'context', text: [] }],
    });
    const ledger = await run(['--canvas', canvas, '--source', 'COR-9'], linear.dependencies);
    expect(ledger.output).toBe(
      [
        `source: issue-derived index (the canvas export was unavailable) recorded on COR-9, revision 11, sha256 ${source.sha256}, approved owner, 2026-11-30`,
        'limit: only rows an issue names are listed, so a row no issue carries cannot show as unassigned',
        'limit: no board text, area or status is recorded; each row keeps the issues’ own criteria and deferral lines',
        '11a | criterion | COR-1',
        '12a | criterion | COR-2',
        '19b | deferred | COR-2',
        '24c | context-only | COR-1',
        '',
        '4 rows across 2 issues: 2 criterion, 1 deferred, 1 context-only. 1 gaps: 24c.',
      ].join('\n'),
    );
  });

  test('a revision is written once: the same content is kept, other content is refused', async () => {
    const linear = programme(issues());
    const arguments_ = [...record, '--from-issues', '--revision', '11'];
    await run(arguments_, linear.dependencies);
    const repeated = await run(arguments_, linear.dependencies);
    expect(repeated.code).toBe(0);
    expect(linear.comments).toHaveLength(1);
    linear.issues.push(issue('COR-3', `${link}\n\n## Acceptance criteria\n\n- [ ] 31a: new.`));
    const changed = await run(arguments_, linear.dependencies);
    expect(changed.code).toBe(1);
    expect(changed.output).toContain('revision 11 is already recorded with other content');
    expect(linear.comments).toHaveLength(1);
  });

  test('a long index is split across comments and a missing or altered part refuses', async () => {
    const rows = Array.from(
      { length: 900 },
      (_value, index) =>
        `- ${String(10 + Math.floor(index / 26))}${String.fromCodePoint(97 + (index % 26))} | Area | ${'a long requirement '.repeat(6)}|`,
    ).join('\n');
    const linear = programme(issues());
    const path = `${import.meta.dir}/.design-ledger-test-long.md`;
    await Bun.write(path, rows);
    try {
      await run([...record, '--index', path, '--revision', '2'], linear.dependencies);
    } finally {
      await Bun.file(path).delete();
    }
    expect(linear.comments.length).toBeGreaterThan(1);
    const read = () => readRecordedSource(createClient(linear.dependencies), 'COR-9', canvas);
    const whole = await read();
    expect(whole.rows).toHaveLength(900);
    const [first, ...rest] = linear.comments.splice(0);
    linear.comments.push(...rest);
    expect(await throwingRejectionOf(read())).toThrow('is missing part');
    linear.comments.unshift({ ...first!, body: first!.body.replace('requirement', 'altered') });
    expect(await throwingRejectionOf(read())).toThrow('does not match its checksum');
  });

  test('a named revision that was never recorded, and an unrecorded canvas, refuse', async () => {
    const linear = programme(issues());
    await run([...record, '--from-issues', '--revision', '11'], linear.dependencies);
    for (const arguments_ of [
      ['--canvas', canvas, '--source', 'COR-9', '--revision', '12'],
      ['--canvas', 'another', '--source', 'COR-9'],
      ['--canvas', canvas, '--source', 'COR-8'],
    ]) {
      const result = await run(arguments_, linear.dependencies);
      expect(result.code).toBe(1);
      expect(result.output).toContain('no design source');
    }
  });
});

describe('searchIssues and run', () => {
  const pages = [
    {
      issues: {
        nodes: [
          issue(
            'COR-1',
            '## Acceptance criteria\n\n- [ ] 11a: done\n- [ ] 12a: done\n- [ ] 19b: done\n- [ ] 24c: done',
          ),
        ],
        pageInfo: { hasNextPage: true, endCursor: 'c1' },
      },
    },
    {
      issues: {
        nodes: [issue('COR-2', 'Nothing here.')],
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    },
  ];
  const fetchPages = (): { fetch: FetchLike; bodies: unknown[] } => {
    const bodies: unknown[] = [];
    let index = 0;
    return {
      bodies,
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(typeof init.body === 'string' ? init.body : '{}'));
        const page = pages[index];
        index += 1;
        return new Response(JSON.stringify({ data: page }), { status: 200 });
      },
    };
  };
  const dependencies = (fetch: FetchLike) => ({ fetch, environment: { LINEAR_API_KEY: 'key' } });

  test('pages through every issue whose description names the canvas', async () => {
    const { fetch, bodies } = fetchPages();
    const found = await searchIssues(createClient(dependencies(fetch)), 'GDeC387KnFkpSQoLz86jLw');
    expect(found.map((entry) => entry.identifier)).toEqual(['COR-1', 'COR-2']);
    expect(JSON.stringify(bodies[0])).toContain('GDeC387KnFkpSQoLz86jLw');
    expect(JSON.stringify(bodies[1])).toContain('"after":"c1"');
  });

  test('exits 0 when every design row is a criterion or deferred, 1 with gaps, 2 on bad usage', async () => {
    const indexPath = `${import.meta.dir}/.design-ledger-test-index.txt`;
    await Bun.write(indexPath, canvasIndex);
    try {
      const full = await run(
        ['--index', indexPath, '--canvas', 'GDeC387KnFkpSQoLz86jLw'],
        dependencies(fetchPages().fetch),
      );
      expect(full.code).toBe(0);
      const gaps = await run(
        ['--index', indexPath, '--canvas', 'GDeC387KnFkpSQoLz86jLw'],
        dependencies(async () => new Response(JSON.stringify({ data: pages[1] }), { status: 200 })),
      );
      expect(gaps.code).toBe(1);
      expect(gaps.output).toContain('11a | unassigned');
      expect(
        await throwingRejectionOf(run(['--canvas', 'x'], dependencies(fetchPages().fetch))),
      ).toThrow('Usage');
    } finally {
      await Bun.file(indexPath).delete();
    }
  });
});
