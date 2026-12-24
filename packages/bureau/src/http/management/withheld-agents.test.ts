/**
 * COR-3235: to a caller from whom a model is withheld, an agent that runs on it answers every
 * operation as an agent that names a model the deployment does not have. The operations come from
 * the registry, so one added later is asked about too.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { z } from 'zod';

import { agentFileText, KNOWN_MODEL } from '../../testing/agent-file-fixtures.test-support.ts';
import { startFileBureau } from '../../testing/agent-file-bureau.test-support.ts';
import { createVendorCatalog } from '../../testing/vendor-catalog.test-support.ts';
import { composeBureauOperations, createBureauHandler } from '../create-bureau-handler.ts';

const rows = createVendorCatalog().descriptors;
const openai = rows.find((row) => row.provider === 'openai')!;
const hides = (row: { readonly provider: string }) => row.provider === 'openai';
const PLAN = `openai/${openai.model}`;
const UNKNOWN = 'openai/no-such-model';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** Each agent on the withheld model, beside the one on a model nothing has. */
const PAIRS = [
  ['filed', 'control'],
  ['lead', 'trail'],
] as const;

async function serving() {
  const harness = await startFileBureau({
    overrides: {
      models: { catalog: rows },
      id: 'withheld-agents',
      hiddenModelsOfOwner: async () => hides,
    },
  });
  cleanups.push(() => harness.dispose());
  await harness.put('filed.md', agentFileText({ name: 'Same', model: PLAN, a2a: 'true' }));
  await harness.put('control.md', agentFileText({ name: 'Same', model: UNKNOWN, a2a: 'true' }));
  await harness.bureau.agents.refresh();
  for (const [parent, child] of [
    ['lead', 'filed'],
    ['trail', 'control'],
  ]) {
    await harness.put(
      `${parent}.md`,
      agentFileText({ name: 'Parent', model: KNOWN_MODEL, children: `[${child}]` }),
    );
  }
  await harness.bureau.agents.refresh();
  const handler = createBureauHandler(harness.bureau, {
    unauthenticatedAccess: 'allow',
    publicUrl: 'http://127.0.0.1',
    hiddenModels: async () => hides,
  });
  const call = async (method: string, params: object) => {
    const response = await handler(
      new Request('http://127.0.0.1/jsonrpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }),
    );
    const body = (await response.json()) as { result?: unknown; error?: unknown };
    return JSON.stringify(body.result ?? body.error);
  };
  return Object.assign(call, { handler, harness });
}

type Schema = {
  readonly type?: string | readonly string[];
  readonly properties?: Readonly<Record<string, Schema>>;
  readonly required?: readonly string[];
  readonly items?: Schema;
  readonly enum?: readonly unknown[];
  readonly const?: unknown;
  readonly anyOf?: readonly Schema[];
  readonly oneOf?: readonly Schema[];
  readonly minimum?: number;
};

const AGENT_KEY = /^(?:agentName|agentId|agent|children)$/u;

/** Whether an operation's input can name an agent, so that it is asked about here. */
function namesAnAgent(operation: string, schema: Schema): boolean {
  const properties = schema.properties ?? {};
  if (operation.startsWith('bureau.agents.') && 'id' in properties) return true;
  return Object.entries(properties).some(
    ([key, value]) => AGENT_KEY.test(key) || namesAnAgent('', value),
  );
}

/** The smallest input the schema takes, with `agent` wherever an agent is named. */
function inputOf(schema: Schema, agent: string, key: string): unknown {
  if (schema.const !== undefined) return schema.const;
  if (schema.enum !== undefined) return schema.enum[0];
  const branch = (schema.anyOf ?? schema.oneOf)?.find((option) => option.type !== 'null');
  if (branch !== undefined) return inputOf(branch, agent, key);
  if (AGENT_KEY.test(key)) return schema.type === 'array' ? [agent] : agent;
  if (schema.type === 'object' || schema.properties !== undefined) {
    const wanted = Object.entries(schema.properties ?? {}).filter(
      ([name, value]) =>
        (schema.required ?? []).includes(name) || AGENT_KEY.test(name) || namesAnAgent('', value),
    );
    return Object.fromEntries(wanted.map(([name, value]) => [name, inputOf(value, agent, name)]));
  }
  if (schema.type === 'array') return [];
  if (schema.type === 'integer' || schema.type === 'number') return schema.minimum ?? 1;
  if (schema.type === 'boolean') return false;
  return key === 'id' ? agent : 'x';
}

/** Inputs the schema alone does not say how to fill. */
const INPUTS: Readonly<Record<string, (agent: string) => object>> = {
  'bureau.schedules.create': (agentName) => ({ agentName, spec: '1d', input: 'Go.' }),
};

/** Refuses every agent file by its shape, before any agent is looked up. */
const REFUSED_BEFORE_LOOKUP: ReadonlySet<string> = new Set(['bureau.agents.definitions.duplicate']);

const registry = composeBureauOperations().flatMap((operation) => {
  const schema = z.toJSONSchema(operation.inputSchema, {
    unrepresentable: 'any',
    io: 'input',
  }) as Schema;
  return namesAnAgent(operation.name, schema) ? [{ name: operation.name, schema }] : [];
});

/** An answer with what differs between any two agents taken out. */
function comparable(answer: string): string {
  return answer
    .replaceAll(PLAN, 'MODEL')
    .replaceAll(UNKNOWN, 'MODEL')
    .replaceAll(/\b(?:filed|control)\b/gu, 'AGENT')
    .replaceAll(/\b(?:lead|trail)\b/gu, 'PARENT')
    .replaceAll(/[0-9a-f]{64}/gu, 'HASH')
    .replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/gu, 'TIME')
    .replaceAll(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gu, 'ID');
}

describe('an agent on a withheld model', () => {
  test('the registry has operations that name an agent', () => {
    expect(registry.map(({ name }) => name)).toContain('bureau.schedules.create');
    expect(registry.length).toBeGreaterThan(20);
  });

  test.each(registry)('answers $name as an agent on an unknown model does', async (operation) => {
    const call = await serving();
    for (const [withheld, unknown] of PAIRS) {
      const answers: string[] = [];
      for (const agent of [withheld, unknown]) {
        const input =
          INPUTS[operation.name]?.(agent) ??
          (inputOf(operation.schema, agent, '') as Record<string, unknown>);
        answers.push(comparable(await call(operation.name, input)));
      }
      if (!REFUSED_BEFORE_LOOKUP.has(operation.name)) {
        expect(answers[0], `${operation.name} ${withheld}`).not.toContain('-32602');
      }
      expect(answers[0], `${operation.name} ${withheld}`).toBe(answers[1]);
    }
  });

  test('an agent whose compaction summarizer alone is withheld stays ready', async () => {
    const harness = await startFileBureau({
      overrides: { models: { catalog: rows }, id: 'withheld-summarizer' },
    });
    cleanups.push(() => harness.dispose());
    const { revision } = await harness.bureau.settings.get();
    await harness.bureau.settings.update(
      { 'context.summarizerModel': PLAN },
      { expectedRevision: revision },
    );
    await harness.put(
      'compactor.md',
      agentFileText({ name: 'Compactor', model: KNOWN_MODEL, compaction: '{enabled: true}' }),
    );
    await harness.bureau.agents.refresh();
    await waitUntil(() =>
      harness.bureau.agents
        .list()
        .some((listing) => listing.id === 'compactor' && listing.state === 'ready'),
    );
    expect([...harness.bureau.agents.withheld(hides).keys()]).toEqual([]);
  });

  // A mount is not in the operation registry, so A2A's paths are asked about by name.
  test.each([
    ['GET', '/a2a/:agent'],
    ['GET', '/a2a/:agent/.well-known/agent-card.json'],
    ['POST', '/a2a/:agent'],
  ])('%s %s answers as for an agent on an unknown model', async (method, path) => {
    const { handler } = await serving();
    for (const [withheld, unknown] of PAIRS) {
      const answers: string[] = [];
      for (const agent of [withheld, unknown]) {
        const response = await handler(
          new Request(`http://127.0.0.1${path.replace(':agent', agent)}`, {
            method,
            ...(method === 'POST'
              ? { headers: { 'content-type': 'application/json' }, body: '{}' }
              : {}),
          }),
        );
        answers.push(comparable(`${response.status} ${await response.text()}`));
      }
      // The parents run on a model everyone has: only a withheld child takes their card away.
      expect(answers[0], withheld).toBe(answers[1]);
    }
  });

  test('gives no sizes for its reference documents, as a file that is not ready has none', async () => {
    const call = await serving();
    await call.harness.put('notes.txt', 'Notes.\n');
    for (const [agent, model] of [
      ['filed', PLAN],
      ['control', UNKNOWN],
    ] as const) {
      await call.harness.put(
        `${agent}.md`,
        agentFileText({ name: 'Same', model, a2a: 'true', references: '[notes.txt]' }),
      );
    }
    await call.harness.bureau.agents.refresh();
    // To a caller refused nothing the plan's agent is ready, and its document has a size.
    const open = createBureauHandler(call.harness.bureau, { unauthenticatedAccess: 'allow' });
    const unrefused = await open(
      new Request('http://127.0.0.1/jsonrpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'bureau.agents.definitions.get',
          params: { id: 'filed' },
        }),
      }),
    );
    expect(await unrefused.text()).toContain('"referenceSizes":[{"path":"notes.txt"');

    const read = async (id: string) =>
      comparable(await call('bureau.agents.definitions.get', { id }));
    const withheld = await read('filed');

    expect(withheld).toBe(await read('control'));
    expect(withheld).toContain('"referenceSizes":null');
  });

  test('the A2A directory names none of them', async () => {
    const { handler } = await serving();
    const response = await handler(new Request('http://127.0.0.1/a2a/.well-known/agent-card.json'));
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain('/a2a/filed');
  });

  test.each(['bureau.agents.list', 'bureau.agents.definitions.list', 'bureau.agents.catalog'])(
    '%s shows the two alike',
    async (method) => {
      const call = await serving();
      const answer = JSON.parse(await call(method, {})) as Record<string, unknown>;
      const entries = Object.values(answer).filter(Array.isArray).flat() as Record<
        string,
        unknown
      >[];
      for (const [withheld, unknown] of PAIRS) {
        const of = (agent: string) =>
          comparable(
            JSON.stringify(entries.filter((entry) => (entry['id'] ?? entry['name']) === agent)),
          );
        expect(of(withheld), method).toBe(of(unknown));
      }
    },
  );
});
