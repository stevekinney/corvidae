import { describe, expect, test } from 'bun:test';

import { ComponentKnowledge } from './component-knowledge.ts';
import { DecisionKnowledge } from './decision-knowledge.ts';
import { createKnowledgeHandler, toolNames } from './mcp-endpoint.ts';
import type { KnowledgeHost } from './operations.ts';
import { TokenKnowledge } from './token-knowledge.ts';

const component = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name: id,
  exportName: id,
  import: '@example/one',
  category: 'action',
  status: 'stable',
  purpose: `The ${id}.`,
  tags: [],
  useWhen: ['Anything.'],
  avoidWhen: [],
  related: [],
  hasExamples: true,
  hasConstraints: true,
  ...overrides,
});

/** Two packages that both have a `Card`, so the name names neither. */
const knowledge = new ComponentKnowledge([
  {
    name: '@example/one',
    manifest: {
      overlapFamilies: { surface: ['first-card', 'tile'] },
      rules: [
        {
          subject: 'formatThing',
          id: 'UI-206',
          handling: 'default',
          note: 'Joined.',
          test: 'a.test.ts',
        },
      ],
      components: [
        component('first-card', {
          name: 'Card',
          exportName: 'FirstCard',
          rules: [
            {
              id: 'UI-125',
              handling: 'default',
              note: 'Floors the text at 16px.',
              test: 'c.test.ts',
              conditions: ['pointer: coarse'],
            },
            {
              id: 'UI-264',
              handling: 'departs',
              note: 'A quiet edge.',
              decision: 'dark-control-edges-3to1-structural-quiet',
            },
          ],
        }),
        component('data-list', {
          name: 'DataList',
          exportName: 'DataList',
          settableVariables: [
            {
              name: '--cinder-data-list-inline-inset',
              description: 'How far rows keep their content from the list edges.',
            },
          ],
        }),
        component('tile', {
          name: 'Tile',
          exportName: 'Tile',
          rules: [
            { id: 'UI-206', handling: 'option', option: 'wrap', note: 'Wraps.', test: 'b.test.ts' },
            { id: 'UI-002', handling: 'caller', note: 'The page must.' },
          ],
        }),
      ],
    },
  },
  {
    name: '@example/two',
    manifest: {
      overlapFamilies: {},
      components: [
        component('second-card', {
          name: 'Card',
          exportName: 'SecondCard',
          import: '@example/two',
        }),
      ],
    },
  },
]);

const guidanceTopics = [
  {
    topic: 'composition',
    summary: 'How a page is laid out.',
    sections: ['Composing a page'],
    text: '## Composing a page\n\nUse a `Tile`.',
    components: ['tile', 'not-in-the-manifest'],
  },
  {
    topic: 'page-archetypes',
    summary: 'The kinds of page.',
    sections: ['Page archetypes'],
    text: '## Page archetypes\n\nA page is one of these.',
    components: ['first-card'],
    archetypes: [
      {
        name: 'Browse',
        purpose: 'Find records.',
        focalElement: 'The record.',
        components: ['tile'],
      },
    ],
  },
];

const tokenDocument = {
  namespaces: ['accent', 'space', 'surface'],
  tokens: [
    {
      name: '--cinder-accent-text',
      namespace: 'accent',
      category: 'color',
      component: null,
      description: 'Accent used as text.',
      light: 'oklch(45% 0.22 270)',
      dark: 'oklch(72% 0.14 270)',
      resolved: { light: 'oklch(45% 0.22 270)', dark: 'oklch(72% 0.14 270)' },
      readBy: ['first-card', 'tile'],
    },
    {
      name: '--cinder-space-4',
      namespace: 'space',
      category: 'spacing',
      component: null,
      description: 'Spacing scale step (16px).',
      light: '1rem',
      dark: '1rem',
      resolved: { light: '16px', dark: '16px' },
      readBy: [],
    },
    {
      name: '--cinder-surface-raised',
      namespace: 'surface',
      category: 'color',
      component: null,
      description: 'A lifted surface.',
      light: 'white',
      dark: null,
      resolved: { light: 'white', dark: null },
      readBy: ['tile'],
    },
  ],
};

/** No entry of the real ledger carries `rules` yet, so the rule lookup is tested on a fixture. */
const decisions = new DecisionKnowledge(
  {
    version: 1,
    decisions: [
      {
        id: 'text-floor-on-touch',
        decision: 'Fields floor their text at 16px on a touch screen.',
        kind: 'owner',
        source: 'COR-2559',
        decidedAt: '2026-12-01',
        subject: 'field text',
        rules: ['UI-125'],
        conditions: ['pointer: coarse'],
        meta: { rows: [4] },
      },
      {
        id: 'quiet-card-edge',
        decision: 'A card edge is quiet.',
        kind: 'design',
        source: 'COR-1',
        decidedAt: '2026-11-01',
        subject: 'Card',
      },
    ],
  },
  { 'text-floor-on-touch': ['first-card'], 'quiet-card-edge': [] },
);

const host: KnowledgeHost = {
  knowledge,
  decisions,
  readAsset: async () => ({
    props: {},
    variables: [],
    tokensRead: ['--cinder-accent-text', '--cinder-space-4'],
  }),
  guidanceIndex: async () => guidanceTopics.map(({ topic, summary }) => ({ topic, summary })),
  guidanceTopic: async (topic) => guidanceTopics.find((entry) => entry.topic === topic)!,
  tokens: async () => new TokenKnowledge(tokenDocument),
  publishedVersions: async () =>
    new Map<string, string | null>([
      ['@example/one', '4.5.6'],
      ['@example/two', null],
      ['@lostgradient/cinder', '9.8.7'],
    ]),
};

const handler = createKnowledgeHandler(host);

/** A JSON-RPC call to the stateless legacy lane, answered as JSON. */
async function rpc(method: string, params: Record<string, unknown>): Promise<any> {
  const response = await handler(
    new Request('https://cinder.test/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-11-25',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
  );
  const body = await response.text();
  const data = body.split('\n').find((line) => line.startsWith('data: '));
  return JSON.parse(data === undefined ? body : data.slice('data: '.length)).result;
}

const call = (name: string, args: Record<string, unknown>) =>
  rpc('tools/call', { name, arguments: args });

describe('get_component', () => {
  test('is a tool error listing the candidates when a name names two components', async () => {
    const result = await call('get_component', { id: 'Card' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent.code).toBe('Unprocessable');
    for (const text of [result.structuredContent.message, result.structuredContent.remediation]) {
      expect(text).toContain('first-card (@example/one)');
      expect(text).toContain('second-card (@example/two)');
    }
  });

  test('lists the tokens the component reads, beside the variables it declares', async () => {
    const result = await call('get_component', { id: 'tile' });
    expect(result.structuredContent.tokensRead).toEqual([
      '--cinder-accent-text',
      '--cinder-space-4',
    ]);
    expect(result.structuredContent.variables).toEqual([]);
  });

  test('lists the variables a page is meant to set, each with what it does, beside the declared ones', async () => {
    const result = await call('get_component', { id: 'data-list' });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.settableVariables).toEqual([
      {
        name: '--cinder-data-list-inline-inset',
        description: 'How far rows keep their content from the list edges.',
      },
    ]);
    // `variables` is the unchanged artifact of what a stylesheet declares.
    expect(result.structuredContent.variables).toEqual([]);
  });

  test('answers an empty list of settable variables for a component that lists none', async () => {
    const result = await call('get_component', { id: 'tile' });
    expect(result.structuredContent.settableVariables).toEqual([]);
  });

  test('answers an id, and a name or export name that only one component has', async () => {
    for (const id of ['first-card', 'FirstCard', 'tile', 'Tile']) {
      const result = await call('get_component', { id });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent.id).toBe(
        id.toLowerCase() === 'firstcard' ? 'first-card' : id.toLowerCase(),
      );
    }
  });
});

describe('get_rule_guidance', () => {
  test('lists the component claims, then the package claims, and never the test that shows one', async () => {
    const result = await call('get_rule_guidance', { id: 'ui-206' });
    expect(result.isError).toBeFalsy();
    const answer = result.structuredContent;
    expect(answer).toMatchObject({ id: 'UI-206', claimed: true });
    expect(answer.claims).toEqual([
      expect.objectContaining({
        kind: 'component',
        component: expect.objectContaining({ id: 'tile', package: '@example/one' }),
        package: '@example/one',
        publishedVersion: '4.5.6',
        handling: 'option',
        option: 'wrap',
        note: 'Wraps.',
      }),
      expect.objectContaining({
        kind: 'package',
        subject: 'formatThing',
        package: '@example/one',
        handling: 'default',
        note: 'Joined.',
      }),
    ]);
    expect(JSON.stringify(answer)).not.toContain('.test.ts');
  });

  test('says Cinder makes no claim on a rule in the index that nothing claims', async () => {
    const result = await call('get_rule_guidance', { id: 'UI-001' });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ claimed: false, claims: [] });
    expect(result.structuredContent.message).toContain('Cinder makes no claim');
  });

  test('is a not-found tool error for a rule the pinned index lacks, keeping the identifier', async () => {
    const result = await call('get_rule_guidance', { id: 'UI-999' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent.code).toBe('NotFound');
    expect(result.structuredContent.data).toMatchObject({
      identifier: 'UI-999',
      identifiers: ['UI-999'],
    });
  });

  test('serves a claim with its conditions, and a departure with its decision, and never their test', async () => {
    const result = await call('get_rule_guidance', { id: 'UI-125' });
    expect(result.structuredContent.claims).toEqual([
      expect.objectContaining({
        kind: 'component',
        handling: 'default',
        conditions: ['pointer: coarse'],
      }),
    ]);
    const departure = await call('get_rule_guidance', { id: 'UI-264' });
    expect(departure.structuredContent.claims).toEqual([
      expect.objectContaining({
        handling: 'departs',
        decision: 'dark-control-edges-3to1-structural-quiet',
      }),
    ]);
    expect(JSON.stringify([result.structuredContent, departure.structuredContent])).not.toContain(
      '.test.ts',
    );
    // A claim with no condition holds always, so it carries no `conditions` field at all.
    const unconditional = await call('get_rule_guidance', { id: 'UI-002' });
    expect(unconditional.structuredContent.claims[0]).not.toHaveProperty('conditions');
    const component = await call('get_component', { id: 'first-card' });
    expect(component.structuredContent.rules).toEqual([
      expect.objectContaining({ id: 'UI-125', conditions: ['pointer: coarse'] }),
      expect.objectContaining({ id: 'UI-264', decision: expect.any(String) }),
    ]);
  });

  test('returns the decisions whose rules include the rule, beside its claims, and none for another rule', async () => {
    const result = await call('get_rule_guidance', { id: 'ui-125' });
    expect(result.structuredContent.claims).toHaveLength(1);
    expect(result.structuredContent.decisions).toEqual([
      {
        id: 'text-floor-on-touch',
        decision: 'Fields floor their text at 16px on a touch screen.',
        kind: 'owner',
        source: 'COR-2559',
        decidedAt: '2026-12-01',
        subject: 'field text',
        rules: ['UI-125'],
        conditions: ['pointer: coarse'],
        meta: { rows: [4] },
      },
    ]);
    const other = await call('get_rule_guidance', { id: 'UI-002' });
    expect(other.structuredContent.decisions).toEqual([]);
  });

  test('get_component carries the same claims, without their test', async () => {
    const result = await call('get_component', { id: 'tile' });
    expect(result.structuredContent.rules.map((claim: { id: string }) => claim.id)).toEqual([
      'UI-206',
      'UI-002',
    ]);
    expect(JSON.stringify(result.structuredContent.rules)).not.toContain('.test.ts');
  });
});

describe('compare_components', () => {
  test('lists every unknown identifier in its fault, not the first alone', async () => {
    const result = await call('compare_components', { ids: ['tile', 'nope', 'missing'] });
    expect(result.isError).toBe(true);
    expect(result.structuredContent.code).toBe('NotFound');
    expect(result.structuredContent.data).toEqual({
      resource: 'component',
      identifier: 'nope',
      identifiers: ['nope', 'missing'],
    });
    expect(result.structuredContent.message).toContain('"nope", "missing"');
    expect(result.structuredContent.remediation).toContain('"nope"');
    expect(result.structuredContent.remediation).toContain('"missing"');
  });

  test('is a tool error listing the candidates when an identifier is ambiguous', async () => {
    const result = await call('compare_components', { ids: ['tile', 'Card'] });
    expect(result.isError).toBe(true);
    expect(result.structuredContent.code).toBe('Unprocessable');
    expect(result.structuredContent.remediation).toContain('first-card (@example/one)');
    expect(result.structuredContent.remediation).toContain('second-card (@example/two)');
  });

  test('answers the components and the families they share, with no constant guidance', async () => {
    const result = await call('compare_components', { ids: ['first-card', 'tile'] });
    expect(Object.keys(result.structuredContent).toSorted()).toEqual([
      'components',
      'sharedOverlapFamilies',
    ]);
    expect(result.structuredContent.sharedOverlapFamilies).toEqual({
      surface: ['first-card', 'tile'],
    });
  });
});

describe('search_components', () => {
  test('names the published version of each result’s own package, null when it has none', async () => {
    const result = await call('search_components', { query: 'card' });
    const byId = new Map<string, any>(
      result.structuredContent.results.map((hit: { id: string }) => [hit.id, hit]),
    );
    expect(byId.get('first-card').publishedVersion).toBe('4.5.6');
    expect(byId.get('second-card').publishedVersion).toBeNull();
  });

  test('publishes the fields of its schema and none of the ranking’s or the manifest’s', async () => {
    const result = await call('search_components', { query: 'tile' });
    const [hit] = result.structuredContent.results;
    expect(Object.keys(hit).toSorted()).toEqual(
      [
        'avoidWhen',
        'category',
        'exportName',
        'id',
        'importSpecifier',
        'name',
        'overlapFamilies',
        'package',
        'publishedVersion',
        'purpose',
        'related',
        'status',
        'tags',
        'useWhen',
      ].toSorted(),
    );
  });
});

describe('get_guidance', () => {
  test('lists the topics, each with its summary, and the version of the package that ships them', async () => {
    const result = await call('get_guidance', {});
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.topics).toEqual([
      { topic: 'composition', summary: 'How a page is laid out.' },
      { topic: 'page-archetypes', summary: 'The kinds of page.' },
    ]);
    expect(result.structuredContent.package).toBe('@lostgradient/cinder');
    expect(result.structuredContent.publishedVersion).toBe('9.8.7');
  });

  test('names the components a topic mentions by identifier, and skips one the manifests lack', async () => {
    const result = await call('get_guidance', { topic: 'Composition' });
    expect(result.structuredContent.text).toContain('Use a `Tile`.');
    expect(result.structuredContent.components).toEqual([
      {
        id: 'tile',
        name: 'Tile',
        exportName: 'Tile',
        package: '@example/one',
        importSpecifier: '@example/one',
      },
    ]);
  });

  test('gives each archetype its purpose, its focal element and the components it composes', async () => {
    const result = await call('get_guidance', { topic: 'page-archetypes' });
    expect(result.structuredContent.archetypes).toEqual([
      {
        name: 'Browse',
        purpose: 'Find records.',
        focalElement: 'The record.',
        components: [
          {
            id: 'tile',
            name: 'Tile',
            exportName: 'Tile',
            package: '@example/one',
            importSpecifier: '@example/one',
          },
        ],
      },
    ]);
  });

  test('is a tool error naming the valid topics when the topic is unknown', async () => {
    const result = await call('get_guidance', { topic: 'colour' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent.code).toBe('NotFound');
    expect(result.structuredContent.message).toContain('"composition", "page-archetypes"');
    expect(result.structuredContent.data).toEqual({
      resource: 'guidance topic',
      identifier: 'colour',
      identifiers: ['colour'],
      validTopics: ['composition', 'page-archetypes'],
    });
  });
});

describe('find_tokens', () => {
  test('answers a token with its variable, both values and its description', async () => {
    const result = await call('find_tokens', { query: 'accent text' });
    expect(result.structuredContent.tokens).toEqual([tokenDocument.tokens[0]!]);
    expect(result.structuredContent.total).toBe(1);
    expect(result.structuredContent.publishedVersion).toBe('9.8.7');
  });

  test('answers a plain-language question by its words, though no token holds every one', async () => {
    const result = await call('find_tokens', {
      query: 'spacing between page sections',
      namespace: 'space',
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.tokens.map((token: { name: string }) => token.name)).toEqual([
      '--cinder-space-4',
    ]);
    expect(result.structuredContent.total).toBe(1);
  });

  test('answers a one-word query, and an exact token name, as before', async () => {
    const word = await call('find_tokens', { query: 'spacing' });
    expect(word.structuredContent.tokens.map((token: { name: string }) => token.name)).toEqual([
      '--cinder-space-4',
    ]);
    const exact = await call('find_tokens', { query: '--cinder-space-4' });
    expect(exact.structuredContent.tokens.map((token: { name: string }) => token.name)).toEqual([
      '--cinder-space-4',
    ]);
    expect(exact.structuredContent.total).toBe(1);
  });

  test('finds a token by the custom property it names, and keeps a value a theme lacks null', async () => {
    const result = await call('find_tokens', { query: '--cinder-surface-raised' });
    expect(result.structuredContent.tokens[0]).toMatchObject({
      name: '--cinder-surface-raised',
      light: 'white',
      dark: null,
    });
  });

  test('adds the components that read a token and its resolved values, beside every field it had', async () => {
    const result = await call('find_tokens', { query: '--cinder-space-4' });
    expect(result.structuredContent.tokens[0]).toEqual({
      ...tokenDocument.tokens[1]!,
      resolved: { light: '16px', dark: '16px' },
      readBy: [],
    });
    const read = await call('find_tokens', { query: '--cinder-accent-text' });
    expect(read.structuredContent.tokens[0]).toMatchObject({ readBy: ['first-card', 'tile'] });
  });

  test('is an empty, successful result when nothing matches', async () => {
    const result = await call('find_tokens', { query: 'zebra' });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.tokens).toEqual([]);
    expect(result.structuredContent.total).toBe(0);
  });

  test('keeps to the namespace asked for, and counts every match before the limit', async () => {
    const result = await call('find_tokens', { query: 'color', namespace: 'surface', limit: 1 });
    expect(result.structuredContent.tokens.map((token: { name: string }) => token.name)).toEqual([
      '--cinder-surface-raised',
    ]);
    expect(result.structuredContent.total).toBe(1);
  });

  test('is a tool error naming the valid namespaces when the namespace is unknown', async () => {
    const result = await call('find_tokens', { query: 'text', namespace: 'colour' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent.code).toBe('NotFound');
    expect(result.structuredContent.message).toContain('"accent", "space", "surface"');
    expect(result.structuredContent.data.validNamespaces).toEqual(['accent', 'space', 'surface']);
  });

  test('is a tool error when the query holds no word', async () => {
    const result = await call('find_tokens', { query: '--' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent.code).toBe('Unprocessable');
  });
});

test('the setup page describes exactly the tools the server lists', async () => {
  const page = await Bun.file(new URL('../../src/mcp-server.md', import.meta.url)).text();
  const described = [...page.matchAll(/^\| `(\w+)` +\|/gmu)].map((match) => match[1]!);
  expect(described.toSorted()).toEqual(toolNames().toSorted());
});

describe('the output schemas the server lists', () => {
  /** Every `additionalProperties` value in a JSON Schema document, wherever it sits. */
  function additionalPropertiesIn(node: unknown): unknown[] {
    if (Array.isArray(node)) return node.flatMap(additionalPropertiesIn);
    if (node === null || typeof node !== 'object') return [];
    return Object.entries(node).flatMap(([key, value]) => [
      ...(key === 'additionalProperties' ? [value] : []),
      ...additionalPropertiesIn(value),
    ]);
  }

  test('close no object, so a field can be added later', async () => {
    const { tools } = await rpc('tools/list', {});
    expect(tools).toHaveLength(7);
    for (const tool of tools) {
      expect(additionalPropertiesIn(tool.outputSchema)).not.toContain(false);
      expect(tool.outputSchema.type).toBe('object');
    }
  });

  test('declare what an authored constraints file holds, with severity and kind left open', async () => {
    const { tools } = await rpc('tools/list', {});
    const get = tools.find((tool: { name: string }) => tool.name === 'get_component');
    const { constraints } = get.outputSchema.properties;
    const rule = constraints.properties.rules.items.properties;
    // A new severity or kind must not break a client that validates the result.
    for (const field of [rule.severity, rule.kind]) {
      expect(field.type).toBe('string');
      expect(field).not.toHaveProperty('enum');
    }
    expect(rule.severity.description).toContain('"error", "warning" or "info"');
    expect(rule.kind.description).toContain('"exactlyOne", "anyOf", "allOf" or "requires"');
    expect(Object.keys(rule.examples.properties).toSorted()).toEqual(['invalid', 'valid']);
    const topLevel = constraints.properties.examples.properties;
    expect(Object.keys(topLevel.invalid.items.properties)).toContain('violates');
  });

  test('give constraints an explicit schema, and examples no featured flag', async () => {
    const { tools } = await rpc('tools/list', {});
    const get = tools.find((tool: { name: string }) => tool.name === 'get_component');
    const { constraints, examples } = get.outputSchema.properties;
    // The tests a rule combines are one shared definition, which the whole schema carries.
    const wire = JSON.stringify(get.outputSchema);
    for (const field of ['rules', 'severity', 'allOf', 'anyOf', 'nonEmpty']) {
      expect(wire).toContain(`"${field}"`);
    }
    expect(constraints.properties.rules.type).toBe('array');
    expect(JSON.stringify(examples)).not.toContain('featured');
    expect(Object.keys(examples.items.properties).toSorted()).toEqual([
      'code',
      'description',
      'id',
      'title',
    ]);
    const compare = tools.find((tool: { name: string }) => tool.name === 'compare_components');
    expect(Object.keys(compare.outputSchema.properties).toSorted()).toEqual([
      'components',
      'sharedOverlapFamilies',
    ]);
  });
});
