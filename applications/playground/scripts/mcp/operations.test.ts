import { describe, expect, test } from 'bun:test';

import { ComponentKnowledge } from './component-knowledge.ts';
import { createKnowledgeHandler } from './mcp-endpoint.ts';
import type { KnowledgeHost } from './operations.ts';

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
      components: [
        component('first-card', { name: 'Card', exportName: 'FirstCard' }),
        component('tile', { name: 'Tile', exportName: 'Tile' }),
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

const host: KnowledgeHost = {
  knowledge,
  readAsset: async () => ({ props: {}, variables: [] }),
  publishedVersions: async () =>
    new Map<string, string | null>([
      ['@example/one', '4.5.6'],
      ['@example/two', null],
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
    expect(tools).toHaveLength(3);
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
