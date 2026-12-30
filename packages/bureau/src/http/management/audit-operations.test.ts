import {
  openWorkspacePrivacyBureau,
  workspacePrivacyCall,
  WORKSPACE_PRIVACY_ACTORS,
  type WorkspacePrivacyActor,
  workspaceAdministratorDirectory,
} from '../workspace-privacy-fixtures.test-support.ts';
import { principalFromApiKey } from '@lostgradient/backchannel';
import { BUREAU_SCOPES } from '../bureau-scopes.ts';
/**
 * COR-1482 — `bureau.audit.query` over a real Bureau and its handler: what an owner and an
 * operator see, that no record carries a secret, a transcript, a tool argument, or memory
 * content, and that a cursor pages across an owner filter that drops rows.
 */
import type { GenerateContext } from '@lostgradient/operative';
import { createTool, createToolbox, type Toolbox } from 'armorer';
import { afterEach, describe, expect, it } from 'bun:test';
import { workspaceConformanceLedger } from '../workspace-conformance-ledger.test-support.ts';
import { z } from 'zod';

import { waitForCondition } from '../../test';
import { createBureau } from '../../create-bureau.ts';
import { ANONYMOUS_LOCAL_OWNER } from '../../owner-of-record.ts';
import { BUREAU_HANDLER_OPERATIONS } from '../create-bureau-handler.ts';
import { auditQueryOperation } from './audit-operations.ts';
import {
  as,
  answering,
  openBureau,
  type OpenedBureau,
  OWNER,
  rpc,
  type RpcBody,
} from './management-fixtures.test-support.ts';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

const ARGUMENT = 'TOOL-ARGUMENT-SENTINEL-41ff';
const TRANSCRIPT = 'TRANSCRIPT-SENTINEL-7a90';
const ANSWER = 'ANSWER-SENTINEL-c2d1';
const SECRET = 'SECRET-SENTINEL-be37';
const MEMORY = 'MEMORY-SENTINEL-0d58';

type Seeded = {
  readonly opened: OpenedBureau;
  readonly aliceRun: string;
  readonly bobRun: string;
};

async function seed(): Promise<Seeded> {
  const opened = await openBureau({
    generate: async (context: GenerateContext) =>
      context.step === 0
        ? {
            content: '',
            toolCalls: [{ id: 'call-1', name: 'record-note', arguments: { note: ARGUMENT } }],
          }
        : { content: ANSWER, toolCalls: [] },
    toolbox: createToolbox([
      createTool({
        name: 'record-note',
        version: '1.0.0',
        description: 'Record a note',
        input: z.object({ note: z.string() }),
        async execute() {
          return { recorded: true };
        },
      }),
    ]) as unknown as Toolbox,
  });
  cleanups.push(() => opened.dispose());
  const alice = await opened.bureau.tasks.start('default', `${TRANSCRIPT} from alice`, {
    principal: OWNER.alice,
  });
  const bob = await opened.bureau.tasks.start('default', `${TRANSCRIPT} from bob`, {
    principal: OWNER.bob,
  });
  for (const run of [alice, bob]) {
    await waitForCondition(async () => {
      const completed = await opened.bureau.internals.auditTrail?.query({
        runId: run.id,
        type: 'run.completed',
      });
      return completed?.length === 1;
    }, `run ${run.id} never reached its terminal audit record`);
  }
  // Out-of-band records that carry exactly what must never be served.
  await opened.bureau.internals.auditTrail?.record({
    runId: alice.id,
    type: 'credential.rotated',
    detail: { apiKey: SECRET, authorization: `Bearer ${SECRET}` },
    principal: 'system:test',
  });
  await opened.bureau.internals.auditTrail?.record({
    runId: alice.id,
    type: 'memory.write',
    detail: { content: MEMORY },
  });
  return { opened, aliceRun: alice.id, bobRun: bob.id };
}

type View = {
  sequence: number | null;
  timestamp: string;
  type: string;
  resource: string;
  principal: string | null;
  detail: Record<string, unknown> | null;
};

const recordsOf = (body: RpcBody) => (body.result!['records'] as View[]) ?? [];

/**
 * A page read in process as the wire answers it on a Bureau with no workspace: beside a record of
 * the host's own, who that actor is. No other actor of these trails is described there.
 */
const asAnswered = (page: { records: readonly View[] }) =>
  JSON.parse(
    JSON.stringify({
      ...page,
      records: page.records.map((record) =>
        record.principal?.startsWith('system:') ? { ...record, actedBy: { kind: 'host' } } : record,
      ),
    }),
  ) as Record<string, unknown>;

describe('the operation', () => {
  it('is served, registered, and listed in OpenRPC', async () => {
    expect(BUREAU_HANDLER_OPERATIONS).toContain(auditQueryOperation);
    const opened = await openBureau();
    cleanups.push(() => opened.dispose());
    const response = await opened.handler(
      new Request('http://localhost/openrpc.json', { headers: as('operator-key') }),
    );
    const document = (await response.json()) as { methods: Array<{ name: string }> };
    expect(document.methods.map((method) => method.name)).toContain('bureau.audit.query');
  });
});

describe('bureau.audit.query without bureau.audit:read', () => {
  it('keeps a workspace administrator’s legacy audit scope owner-scoped', async () => {
    const opened = await openBureau({
      generate: answering('done'),
      handlerOptions: {
        workspace: workspaceAdministratorDirectory(),
      },
    });
    cleanups.push(() => opened.dispose());
    const own = await opened.bureau.tasks.start('default', 'own', {
      principal: 'api-key:operator',
    });
    const foreign = await opened.bureau.tasks.start('default', 'foreign', { principal: OWNER.bob });
    for (const run of [own, foreign]) {
      await waitForCondition(async () => {
        const records = await opened.bureau.internals.auditTrail?.query({
          runId: run.id,
          type: 'run.completed',
        });
        return records?.length === 1;
      }, `run ${run.id} never completed`);
    }
    const listed = await rpc(opened.handler, 'bureau.audit.query', {}, 'operator-key');
    const records = listed.result!['records'] as Array<{ resource: string }>;
    expect(records.some((record) => record.resource === foreign.id)).toBe(false);
  });

  it('returns only the records about the caller’s own resources', async () => {
    const { opened, aliceRun, bobRun } = await seed();

    const alice = await rpc(opened.handler, 'bureau.audit.query', {}, 'alice-key');
    const bob = await rpc(opened.handler, 'bureau.audit.query', {}, 'bob-key');

    expect(recordsOf(alice).length).toBeGreaterThan(0);
    expect(new Set(recordsOf(alice).map((record) => record.resource))).toEqual(new Set([aliceRun]));
    expect(new Set(recordsOf(bob).map((record) => record.resource))).toEqual(new Set([bobRun]));
    expect(recordsOf(alice).map((record) => record.type)).toEqual(
      expect.arrayContaining(['run.completed', 'tool.started', 'tool.settled']),
    );
    const byRun = await rpc(opened.handler, 'bureau.audit.query', { runId: bobRun }, 'alice-key');
    expect(recordsOf(byRun)).toEqual([]);
  });

  it('lets bureau.audit:read see every owner’s records, and no other scope does', async () => {
    const { opened, aliceRun, bobRun } = await seed();

    for (const key of ['audit-reader-key', 'operator-key']) {
      const all = await rpc(opened.handler, 'bureau.audit.query', {}, key);
      const resources = new Set(recordsOf(all).map((record) => record.resource));
      expect([key, resources.has(aliceRun), resources.has(bobRun)]).toEqual([key, true, true]);
    }
    for (const key of ['tasks-operator-key', 'schedules-reader-key', 'workflows-reader-key']) {
      const none = await rpc(opened.handler, 'bureau.audit.query', {}, key);
      expect([key, recordsOf(none)]).toEqual([key, []]);
    }
  });
});

describe('what a record carries', () => {
  it('has no secret, transcript, tool argument, or memory content, for the owner or the operator', async () => {
    const { opened } = await seed();
    // The sentinels reach the audit trail itself; the operation is what keeps them out.
    const stored = JSON.stringify(
      await opened.bureau.internals.auditTrail?.query({ limit: 10_000 }),
    );
    for (const sentinel of [ARGUMENT, ANSWER, SECRET, MEMORY]) {
      expect(stored, sentinel).toContain(sentinel);
    }

    for (const key of ['alice-key', 'audit-reader-key', 'operator-key']) {
      const body = JSON.stringify(
        await rpc(opened.handler, 'bureau.audit.query', { limit: 100 }, key),
      );
      for (const sentinel of [ARGUMENT, TRANSCRIPT, ANSWER, SECRET, MEMORY]) {
        expect([key, sentinel, body.includes(sentinel)]).toEqual([key, sentinel, false]);
      }
    }
    const operator = await rpc(
      opened.handler,
      'bureau.audit.query',
      { limit: 100 },
      'operator-key',
    );
    expect(recordsOf(operator).map((record) => record.type)).toEqual(
      expect.arrayContaining(['credential.rotated', 'memory.write', 'tool.started']),
    );
  });

  it('is metadata: when, what kind, about which resource, by which actor, and a few scalar fields', async () => {
    const { opened } = await seed();

    const operator = await rpc(
      opened.handler,
      'bureau.audit.query',
      { limit: 100 },
      'operator-key',
    );

    for (const record of recordsOf(operator)) {
      const host = record.principal?.startsWith('system:') === true;
      expect(Object.keys(record).toSorted()).toEqual(
        [
          ...(host ? ['actedBy'] : []),
          'detail',
          'principal',
          'resource',
          'sequence',
          'timestamp',
          'type',
        ].toSorted(),
      );
      for (const value of Object.values(record.detail ?? {})) {
        expect(['string', 'number', 'boolean']).toContain(typeof value);
      }
    }
    const rotated = recordsOf(operator).find((record) => record.type === 'credential.rotated');
    expect(rotated).toMatchObject({ principal: 'system:test', detail: null });
  });
});

describe('a record about a resource with no owner', () => {
  it('is read only through bureau.audit:read, and is hidden from every other caller', async () => {
    const { opened } = await seed();
    // The run it names is not one this Bureau holds, so the record has no owner to belong to.
    await opened.bureau.internals.auditTrail?.record({
      runId: 'run-that-is-gone',
      type: 'run.completed',
      detail: { finishReason: 'stop' },
    });

    for (const key of ['alice-key', 'bob-key', 'tasks-operator-key']) {
      const body = await rpc(opened.handler, 'bureau.audit.query', { limit: 100 }, key);
      const resources = recordsOf(body).map((record) => record.resource);
      expect([key, resources.includes('run-that-is-gone')]).toEqual([key, false]);
    }
    for (const key of ['audit-reader-key', 'operator-key']) {
      const body = await rpc(opened.handler, 'bureau.audit.query', { limit: 100 }, key);
      const resources = recordsOf(body).map((record) => record.resource);
      expect([key, resources.includes('run-that-is-gone')]).toEqual([key, true]);
    }
  });
});

describe('filters and paging', () => {
  it('narrows by type, by run, and by time', async () => {
    const { opened, aliceRun } = await seed();

    const typed = await rpc(
      opened.handler,
      'bureau.audit.query',
      { type: 'tool.started' },
      'alice-key',
    );
    expect(recordsOf(typed).map((record) => record.type)).toEqual(['tool.started']);
    const byRun = await rpc(opened.handler, 'bureau.audit.query', { runId: aliceRun }, 'alice-key');
    expect(new Set(recordsOf(byRun).map((record) => record.resource))).toEqual(new Set([aliceRun]));
    const future = await rpc(
      opened.handler,
      'bureau.audit.query',
      { since: Date.now() + 3_600_000 },
      'alice-key',
    );
    expect(recordsOf(future)).toEqual([]);
  });

  it('pages in order across an owner filter that drops rows, losing and repeating none', async () => {
    const opened = await openBureau();
    cleanups.push(() => opened.dispose());
    const trail = opened.bureau.internals.auditTrail!;
    const alice = await opened.bureau.schedules.create({
      agentName: 'default',
      spec: '1h',
      input: 'tick',
      principal: OWNER.alice,
    });
    const bob = await opened.bureau.schedules.create({
      agentName: 'default',
      spec: '1h',
      input: 'tick',
      principal: OWNER.bob,
    });
    // Interleaved, with Bob's rows between and after Alice's, so each page of Alice's must
    // skip rows it is not shown.
    const order = ['a', 'b', 'b', 'a', 'b', 'a', 'a', 'b', 'b', 'b', 'a', 'a', 'b', 'a'];
    for (const [index, who] of order.entries()) {
      await trail.record({
        runId: `schedule:${who === 'a' ? alice!.id : bob!.id}`,
        type: 'schedule.note',
        detail: { index },
      });
    }

    const seen: number[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await rpc(
        opened.handler,
        'bureau.audit.query',
        { type: 'schedule.note', limit: 3, ...(cursor === undefined ? {} : { cursor }) },
        'alice-key',
      );
      expect(page.error).toBeUndefined();
      expect(recordsOf(page).length).toBeLessThanOrEqual(3);
      for (const record of recordsOf(page)) {
        expect(record.resource).toBe(`schedule:${alice!.id}`);
        seen.push(record.sequence!);
      }
      cursor = (page.result!['nextCursor'] as string | null) ?? undefined;
      pages += 1;
    } while (cursor !== undefined && pages < 20);

    expect(seen).toHaveLength(order.filter((who) => who === 'a').length);
    expect(seen).toEqual(seen.toSorted((left, right) => left - right));
    expect(new Set(seen).size).toBe(seen.length);
    expect(pages).toBe(Math.ceil(seen.length / 3));
  });

  it('answers a cursor that is not one as InvalidParams', async () => {
    const opened = await openBureau();
    cleanups.push(() => opened.dispose());

    const bad = await rpc(
      opened.handler,
      'bureau.audit.query',
      { cursor: 'nonsense' },
      'alice-key',
    );

    expect(bad.error?.data?.httpStatus).toBe(400);
  });
});

describe('bureau.audit.query in process (COR-1705)', () => {
  it('returns the records the operator reads over the wire, for the same filter', async () => {
    const { opened } = await seed();

    for (const filter of [{}, { type: 'tool.started' }, { limit: 3 }]) {
      const wire = await rpc(opened.handler, 'bureau.audit.query', filter, 'operator-key');
      const inProcess = await opened.bureau.audit.query(filter);

      expect(wire.error).toBeUndefined();
      expect(inProcess.records.length).toBeGreaterThan(0);
      expect(wire.result).toEqual(asAnswered(inProcess));
    }
  });

  it('returns the records an owner reads over the wire when it is given that owner', async () => {
    const { opened, aliceRun } = await seed();

    const wire = await rpc(opened.handler, 'bureau.audit.query', { limit: 2 }, 'alice-key');
    const inProcess = await opened.bureau.audit.query({ limit: 2 }, { owner: OWNER.alice });

    expect(inProcess.records.length).toBe(2);
    expect(new Set(inProcess.records.map((record) => record.resource))).toEqual(
      new Set([aliceRun]),
    );
    expect(wire.result).toEqual(asAnswered(inProcess));
  });

  it('applies the same redaction as the wire, so no secret or content leaves it either', async () => {
    const { opened } = await seed();

    const page = await opened.bureau.audit.query({ limit: 100 });

    const serialized = JSON.stringify(page);
    for (const sentinel of [ARGUMENT, TRANSCRIPT, ANSWER, SECRET, MEMORY]) {
      expect([sentinel, serialized.includes(sentinel)]).toEqual([sentinel, false]);
    }
    expect(page.records.map((record) => record.type)).toEqual(
      expect.arrayContaining(['credential.rotated', 'memory.write']),
    );
  });

  it('hides a record with no owner from an owner, and shows it to the host', async () => {
    const { opened } = await seed();
    await opened.bureau.internals.auditTrail?.record({
      runId: 'run-that-is-gone',
      type: 'run.completed',
      detail: { finishReason: 'stop' },
    });

    const owned = await opened.bureau.audit.query({ limit: 100 }, { owner: OWNER.alice });
    const host = await opened.bureau.audit.query({ limit: 100 });

    expect(owned.records.map((record) => record.resource)).not.toContain('run-that-is-gone');
    expect(host.records.map((record) => record.resource)).toContain('run-that-is-gone');
  });

  it('lists the host’s own start to the local caller over the wire, and to no other owner (COR-2009)', async () => {
    // The shipped host's workspace: one local owner who may use and manage it.
    const localOwner = {
      version: 1 as const,
      workspaceId: 'local-workspace',
      actorId: 'local-owner',
      actorKind: 'local' as const,
      owner: ANONYMOUS_LOCAL_OWNER,
      membershipRevision: 'local-owner-v1',
      capabilities: ['workspace:use' as const, 'workspace:manage' as const],
    };
    const workspace = {
      workspaceId: 'local-workspace',
      resolveMembership: async ({ method }: { method: string }) =>
        method === 'unauthenticated-local' ? localOwner : null,
      resolveOwnerMembership: async (owner: string) =>
        owner === ANONYMOUS_LOCAL_OWNER ? localOwner : null,
    };
    const opened = await openBureau({
      localAccess: true,
      bureauOptions: { workspace },
      handlerOptions: { workspace },
    });
    cleanups.push(() => opened.dispose());
    await opened.bureau.internals.auditTrail?.record({
      runId: 'host',
      type: 'host.started',
      principal: 'system:host',
      detail: { version: '2.4.1', environment: SECRET },
    });

    // A request with no credential is the local caller, as the browser's is on a single-user host.
    const response = await opened.handler(
      new Request('http://localhost/jsonrpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'bureau.audit.query',
          params: { types: ['host.started'] },
        }),
      }),
    );
    const local = (await response.json()) as RpcBody;
    expect(local.result?.['records']).toMatchObject([
      { type: 'host.started', resource: 'host', detail: { version: '2.4.1' } },
    ]);
    expect(JSON.stringify(local)).not.toContain(SECRET);

    const other = await opened.bureau.audit.query(
      { types: ['host.started'] },
      { owner: OWNER.alice },
    );
    expect(other.records).toEqual([]);
  });

  it('refuses a cursor it did not issue and a filter outside the operation’s bounds as BAD_REQUEST', async () => {
    const opened = await openBureau();
    cleanups.push(() => opened.dispose());

    for (const filter of [
      { cursor: 'nonsense' },
      { limit: 0 },
      { limit: 101 },
      { since: -1 },
      { until: -1 },
      { principal: '' },
      { runId: '' },
      { type: '' },
    ]) {
      const refusal = await opened.bureau.audit.query(filter).catch((error: unknown) => error);
      expect([filter, (refusal as { code?: string }).code]).toEqual([filter, 'BAD_REQUEST']);
    }
  });
});

describe('until, principal, and the JSON Lines export (COR-1810)', () => {
  const BASE = 1_700_000_000_000;

  async function seedTimeline() {
    const opened = await openBureau();
    cleanups.push(() => opened.dispose());
    const trail = opened.bureau.internals.auditTrail!;
    const schedule = await opened.bureau.schedules.create({
      agentName: 'default',
      spec: '1h',
      input: 'tick',
      principal: OWNER.alice,
    });
    const resource = `schedule:${schedule!.id}`;
    // Five notes, a minute apart, alternating between two actors; the third carries what must not leave.
    for (let index = 0; index < 5; index += 1) {
      await trail.record({
        runId: resource,
        type: 'schedule.note',
        timestampMs: BASE + index * 60_000,
        principal: index % 2 === 0 ? 'api-key:ada' : 'api-key:grace',
        detail:
          index === 2
            ? { kind: 'k'.repeat(500), apiKey: SECRET, content: MEMORY, status: 'ok', index }
            : { status: 'ok', index },
      });
    }
    return { opened, resource };
  }

  const timesOf = (body: RpcBody) =>
    recordsOf(body).map((record) => (record.detail as { status?: string } | null)?.status);

  it('narrows to a time range with both ends inclusive', async () => {
    const { opened } = await seedTimeline();

    const range = await rpc(
      opened.handler,
      'bureau.audit.query',
      { type: 'schedule.note', since: BASE + 60_000, until: BASE + 3 * 60_000 },
      'operator-key',
    );
    const until = await rpc(
      opened.handler,
      'bureau.audit.query',
      { type: 'schedule.note', until: BASE },
      'operator-key',
    );

    expect(recordsOf(range).map((record) => Date.parse(record.timestamp))).toEqual([
      BASE + 60_000,
      BASE + 2 * 60_000,
      BASE + 3 * 60_000,
    ]);
    expect(recordsOf(until)).toHaveLength(1);
    expect(range.result!['nextCursor']).toBeNull();
  });

  it('narrows to one actor, paging past the records it drops', async () => {
    const { opened } = await seedTimeline();

    const seen: Array<string | null> = [];
    let cursor: string | undefined;
    do {
      const page = await rpc(
        opened.handler,
        'bureau.audit.query',
        {
          type: 'schedule.note',
          principal: 'api-key:ada',
          limit: 1,
          ...(cursor === undefined ? {} : { cursor }),
        },
        'operator-key',
      );
      seen.push(...recordsOf(page).map((record) => record.principal));
      cursor = (page.result!['nextCursor'] as string | null) ?? undefined;
    } while (cursor !== undefined);

    expect(seen).toEqual(['api-key:ada', 'api-key:ada', 'api-key:ada']);
  });

  it('returns the page as JSON Lines with the same redaction as the JSON read', async () => {
    const { opened } = await seedTimeline();
    const filter = { type: 'schedule.note', since: BASE, until: BASE + 4 * 60_000 };

    const json = await rpc(opened.handler, 'bureau.audit.query', filter, 'operator-key');
    const jsonl = await rpc(
      opened.handler,
      'bureau.audit.query',
      { ...filter, format: 'jsonl' },
      'operator-key',
    );

    expect(jsonl.error).toBeUndefined();
    expect(jsonl.result!['format']).toBe('jsonl');
    const body = jsonl.result!['body'] as string;
    expect(body.endsWith('\n')).toBe(true);
    const lines = body.split('\n').slice(0, -1);
    expect(lines).toHaveLength(5);
    // Parity: every line is the JSON read's record, key for key.
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual(recordsOf(json));
    expect(Object.keys(JSON.parse(lines[0]!) as object)).toEqual([
      'sequence',
      'timestamp',
      'type',
      'resource',
      'principal',
      'detail',
    ]);
    // The record that stored a secret, memory content, and a long scalar leaves redacted in both.
    for (const text of [JSON.stringify(json.result), body]) {
      expect(text.includes(SECRET)).toBe(false);
      expect(text.includes(MEMORY)).toBe(false);
      expect(text.includes('k'.repeat(201))).toBe(false);
      expect(text.includes('k'.repeat(200))).toBe(true);
    }
    expect(jsonl.result!['nextCursor']).toBe(json.result!['nextCursor']);
  });

  it('exports every page of a filtered trail through the cursor, as the owner sees it', async () => {
    const { opened } = await seedTimeline();
    const lines: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await rpc(
        opened.handler,
        'bureau.audit.query',
        {
          type: 'schedule.note',
          format: 'jsonl',
          limit: 2,
          ...(cursor === undefined ? {} : { cursor }),
        },
        'alice-key',
      );
      lines.push(...(page.result!['body'] as string).split('\n').filter((line) => line !== ''));
      cursor = (page.result!['nextCursor'] as string | null) ?? undefined;
    } while (cursor !== undefined);
    const bob = await rpc(
      opened.handler,
      'bureau.audit.query',
      { type: 'schedule.note', format: 'jsonl' },
      'bob-key',
    );

    expect(lines).toHaveLength(5);
    expect(bob.result!['body']).toBe('');
  });

  it('keeps the JSON output as it was when no format is asked for', async () => {
    const { opened } = await seedTimeline();

    const json = await rpc(
      opened.handler,
      'bureau.audit.query',
      { type: 'schedule.note' },
      'operator-key',
    );

    expect(Object.keys(json.result!).toSorted()).toEqual(['nextCursor', 'records']);
    expect(timesOf(json)).toHaveLength(5);
  });
});

describe('a Bureau that keeps no audit trail', () => {
  it('refuses bureau.audit.query as UNSUPPORTED_CAPABILITY', async () => {
    const bare = await createBureau({ agents: {} });
    cleanups.push(() => bare.dispose());
    expect(bare.internals.auditTrail).toBeUndefined();

    const refusal = await bare.audit.query().catch((error: unknown) => error);

    expect((refusal as { code?: string }).code).toBe('UNSUPPORTED_CAPABILITY');
  });
});

const witnesses = workspaceConformanceLedger('management/audit-operations.test.ts');
it('workspace audit keeps execution records private and shares only redacted configuration metadata', async () => {
  const opened = await openWorkspacePrivacyBureau({
    generate: answering('PRIVATE-AUDIT-ANSWER-b2ed'),
  });
  cleanups.push(() => opened.dispose());
  const task = await opened.bureau.tasks.start('default', 'PRIVATE-AUDIT-INPUT-b2ed', {
    principal: WORKSPACE_PRIVACY_ACTORS.owner.owner,
  });
  const ownerContext = await workspacePrivacyCall(opened, 'owner', 'bureau.contexts.get', {
    contextId: task.contextId,
  });
  expect(ownerContext.text).toContain('PRIVATE-AUDIT-INPUT-b2ed');
  await waitForCondition(async () => {
    const records = await opened.bureau.internals.auditTrail?.query({
      runId: task.id,
      type: 'run.completed',
    });
    return records?.length === 1;
  }, 'private run audit settles');
  await opened.bureau.internals.auditTrail!.record({
    runId: 'agent:shared',
    type: 'agent.updated',
    principal: WORKSPACE_PRIVACY_ACTORS.owner.owner,
    detail: {
      hash: 'configuration-revision',
      input: 'PRIVATE-CONFIG-INPUT-b2ed',
      secret: 'PRIVATE-CONFIG-SECRET-b2ed',
    },
  });
  for (const actor of Object.keys(WORKSPACE_PRIVACY_ACTORS) as WorkspacePrivacyActor[]) {
    const result = await workspacePrivacyCall(opened, actor, 'bureau.audit.query', {});
    const jsonl = await workspacePrivacyCall(opened, actor, 'bureau.audit.query', {
      format: 'jsonl',
    });
    if (actor === 'owner') expect(jsonl.text).toContain(task.id);
    else {
      expect(jsonl.text).not.toContain(task.id);
      if (actor === 'foreign' || actor === 'removed') expect(jsonl.status).toBe(403);
      else if (actor === 'administrator') expect(jsonl.text).toContain('agent.updated');
    }
    expect(jsonl.text).not.toContain('PRIVATE-');
    witnesses.observeAudit('bureau.audit.query', actor, result, task.id);
    if (actor === 'foreign' || actor === 'removed') {
      expect(result.status).toBe(403);
      continue;
    }
    expect(result.body?.error).toBeUndefined();
    const records = result.body?.result?.['records'] as View[];
    if (actor === 'owner') expect(records.some((record) => record.resource === task.id)).toBe(true);
    else {
      expect(result.text).not.toContain(task.id);
      if (actor === 'administrator') {
        expect(records).toHaveLength(1);
        expect(records[0]).toMatchObject({
          resource: 'agent:shared',
          type: 'agent.updated',
          detail: { hash: 'configuration-revision' },
        });
      } else expect(records).toEqual([]);
    }
    expect(result.text).not.toContain('PRIVATE-');
  }
});

it('the workspace operation inventory has six executed actor witnesses', () => {
  witnesses.verify();
});

describe('who acted, on a host with several people (COR-3681)', () => {
  type ActedBy = { kind: string; name?: string };

  /** The directory: two named administrators, a member, two services and someone without a name. */
  const PEOPLE = {
    ada: { owner: 'team:ada', actorKind: 'user', displayName: 'Ada Lovelace', manages: true },
    grace: { owner: 'team:grace', actorKind: 'user', displayName: 'Grace Hopper', manages: true },
    bob: { owner: 'team:bob', actorKind: 'user', displayName: 'Bob Kahn', manages: false },
    quiet: { owner: 'team:quiet', actorKind: 'user', displayName: undefined, manages: true },
    ci: { owner: 'api-key:ci', actorKind: 'service', displayName: 'Release bot', manages: false },
    a2a: { owner: 'api-key:a2a', actorKind: 'service', displayName: undefined, manages: false },
  } as const;
  type Person = keyof typeof PEOPLE;

  const isPerson = (subject: string): subject is Person => Object.hasOwn(PEOPLE, subject);

  async function openShared() {
    /** Each owner the directory was asked about. */
    const lookups: string[] = [];
    const membership = (subject: Person) => ({
      version: 1 as const,
      workspaceId: 'shared',
      actorId: subject,
      actorKind: PEOPLE[subject].actorKind,
      owner: PEOPLE[subject].owner,
      ...(PEOPLE[subject].displayName === undefined
        ? {}
        : { displayName: PEOPLE[subject].displayName }),
      membershipRevision: 'revision-1',
      capabilities: PEOPLE[subject].manages
        ? ['workspace:use' as const, 'workspace:manage' as const]
        : ['workspace:use' as const],
    });
    // `ada-key` is Ada's own key: another credential of the same owner.
    const subjectOf = (credential: string | undefined) =>
      credential === 'ada-key' ? 'ada' : (credential ?? '');
    const workspace = {
      workspaceId: 'shared',
      resolveMembership: async ({ subject }: { subject?: string | undefined }) => {
        const name = subjectOf(subject);
        return isPerson(name) ? membership(name) : null;
      },
      resolveOwnerMembership: async (owner: string) => {
        lookups.push(owner);
        if (owner === 'team:broken') throw new Error(`no answer about ${owner}`);
        const name = Object.keys(PEOPLE)
          .filter(isPerson)
          .find((candidate) => PEOPLE[candidate].owner === owner);
        return name === undefined ? null : membership(name);
      },
    };
    const opened = await openBureau({
      authentication: {
        resolveApiKeyPrincipal: async (key) =>
          principalFromApiKey({ subject: key, scopes: [...BUREAU_SCOPES] }),
      },
      handlerOptions: { workspace },
      // A run ends at once, so a test can name one as an actor.
      generate: async () => ({ content: 'done', toolCalls: [] }),
    });
    cleanups.push(() => opened.dispose());

    /** A change to shared configuration, which every administrator of the workspace reads. */
    const changedBy = async (principal: string) => {
      await opened.bureau.internals.auditTrail!.record({
        runId: `provider:${principal}`,
        type: 'provider.disconnected',
        principal,
        detail: { provider: 'anthropic' },
      });
    };
    /** The answer to `reader`, as who acted by the record's principal. */
    const read = async (reader: string, params: object = {}) => {
      lookups.splice(0);
      const answered = await rpc(
        opened.handler,
        'bureau.audit.query',
        { types: ['provider.disconnected'], ...params },
        reader,
      );
      expect(answered.error).toBeUndefined();
      const records = answered.result!['records'] as Array<View & { actedBy?: ActedBy }>;
      return {
        records,
        text: JSON.stringify(answered),
        who: Object.fromEntries(records.map((record) => [record.principal, record.actedBy])),
        lookups: [...lookups].toSorted(),
      };
    };
    return { opened, changedBy, read };
  }

  it('lets each of two administrators read who made both changes', async () => {
    const { changedBy, read } = await openShared();
    await changedBy('team:ada');
    await changedBy('team:grace');

    const asAda = await read('ada');
    const asGrace = await read('grace');

    expect(asAda.who).toEqual({
      'team:ada': { kind: 'self' },
      'team:grace': { kind: 'person', name: 'Grace Hopper' },
    });
    expect(asGrace.who).toEqual({
      'team:ada': { kind: 'person', name: 'Ada Lovelace' },
      'team:grace': { kind: 'self' },
    });
  });

  it('asks the directory once for each other actor of a page, never for the reader or the host', async () => {
    const { changedBy, read } = await openShared();
    for (const actor of ['team:ada', 'team:grace', 'team:grace', 'system:host', 'team:ada']) {
      await changedBy(actor);
    }

    const page = await read('ada');
    expect(page.records).toHaveLength(5);
    expect(page.lookups).toEqual(['team:grace']);
    expect(page.who['system:host']).toEqual({ kind: 'host' });
  });

  it('says who every kind of actor a record can name is, asking the directory only for owners', async () => {
    const { opened, changedBy, read } = await openShared();
    const run = await opened.bureau.tasks.start('default', 'go', { principal: 'team:grace' });
    await run.result();

    const agent = { kind: 'agent', name: 'default' };
    const host = { kind: 'host' };
    const expected: Record<string, ActedBy> = {
      // An agent's tool, and what a run remembered.
      [`agent-run:${run.id}`]: agent,
      [`run:${run.id}`]: agent,
      // A run that can no longer be read.
      'agent-run:pruned': { kind: 'agent' },
      // Bureau's own, its host's and a plugin's.
      'system:host': host,
      'system:scheduler': host,
      'system:recovery': host,
      'system:expiry': host,
      'system:replay': host,
      'system:run-abort': host,
      'system:run-deletion': host,
      'system:session-deletion': host,
      'system:child-run': host,
      'system:supersession': host,
      'plugin:notes': host,
      'governance:bureau.memory': host,
      // Owners, which the directory knows or does not.
      'team:ada': { kind: 'self' },
      'team:grace': { kind: 'person', name: 'Grace Hopper' },
      'team:gone': { kind: 'former' },
      'api-key:ci': { kind: 'service', name: 'Release bot' },
      'api-key:a2a': { kind: 'service' },
      // The one person of a home, on a host where others sign in.
      [ANONYMOUS_LOCAL_OWNER]: { kind: 'unknown' },
    };
    for (const actor of Object.keys(expected)) await changedBy(actor);

    const page = await read('ada');

    expect(page.who).toEqual(expected);
    expect(page.lookups).toEqual(['api-key:a2a', 'api-key:ci', 'team:gone', 'team:grace']);
  });

  it('names an agent only to a reader who may name that agent', async () => {
    const { opened, read } = await openShared();
    const run = await opened.bureau.tasks.start('default', 'go', { principal: 'team:grace' });
    await run.result();
    // `default` is not offered over A2A, so the A2A key may not name it.
    for (const owner of ['team:bob', 'api-key:a2a']) {
      const schedule = await opened.bureau.schedules.create({
        agentName: 'default',
        spec: '1h',
        input: 'tick',
        principal: owner,
      });
      await opened.bureau.internals.auditTrail!.record({
        runId: `schedule:${schedule!.id}`,
        type: 'schedule.note',
        principal: `agent-run:${run.id}`,
        detail: null,
      });
    }

    const asMember = await read('bob', { types: ['schedule.note'] });
    const asKey = await read('a2a', { types: ['schedule.note'] });

    expect(asMember.who[`agent-run:${run.id}`]).toEqual({ kind: 'agent', name: 'default' });
    expect(asKey.who[`agent-run:${run.id}`]).toEqual({ kind: 'agent' });
    expect(asKey.text).not.toContain('"name":"default"');
  });

  it('tells someone the directory no longer has from a lookup that failed, and a person without a name', async () => {
    const { changedBy, read } = await openShared();
    for (const actor of ['team:gone', 'team:broken', 'team:quiet']) await changedBy(actor);

    const page = await read('ada');

    expect(page.who).toEqual({
      'team:gone': { kind: 'former' },
      'team:broken': { kind: 'unknown' },
      'team:quiet': { kind: 'person' },
    });
  });

  it('names a service from the directory, and a person’s own key as that person', async () => {
    const { changedBy, read } = await openShared();
    for (const actor of ['api-key:ci', 'api-key:a2a', 'team:ada']) await changedBy(actor);

    const asGrace = await read('grace');
    // Ada reading with her own key is Ada.
    const asAdaKey = await read('ada-key');

    expect(asGrace.who).toEqual({
      'api-key:ci': { kind: 'service', name: 'Release bot' },
      'api-key:a2a': { kind: 'service' },
      'team:ada': { kind: 'person', name: 'Ada Lovelace' },
    });
    expect(asAdaKey.who['team:ada']).toEqual({ kind: 'self' });
  });

  it('gives a member, a service and an A2A key their own records and no other person’s name', async () => {
    const { opened, read } = await openShared();
    const readers = [
      ['bob', 'team:bob'],
      ['ci', 'api-key:ci'],
      ['a2a', 'api-key:a2a'],
    ] as const;
    for (const [, owner] of readers) {
      const schedule = await opened.bureau.schedules.create({
        agentName: 'default',
        spec: '1h',
        input: 'tick',
        principal: owner,
      });
      // Someone else acted on what the reader owns.
      for (const actor of ['team:ada', 'team:gone', owner]) {
        await opened.bureau.internals.auditTrail!.record({
          runId: `schedule:${schedule!.id}`,
          type: 'schedule.note',
          principal: actor,
          detail: null,
        });
      }
    }

    for (const [reader, owner] of readers) {
      const page = await read(reader, { types: ['schedule.note'] });
      const before = await opened.bureau.audit.query({ types: ['schedule.note'] }, { owner });
      expect(page.records.map(({ actedBy: _actedBy, ...record }) => record)).toEqual(
        before.records.map((record) => ({ ...record })),
      );
      expect(page.who).toEqual({
        'team:ada': { kind: 'unknown' },
        'team:gone': { kind: 'unknown' },
        [owner]: { kind: 'self' },
      });
      expect(page.lookups).toEqual([]);
      for (const name of ['Ada Lovelace', 'Grace Hopper', 'Bob Kahn']) {
        expect(page.text).not.toContain(name);
      }
    }
  });

  it('answers the JSON Lines export without who acted', async () => {
    const { opened, changedBy } = await openShared();
    await changedBy('team:grace');

    const answered = await rpc(opened.handler, 'bureau.audit.query', { format: 'jsonl' }, 'ada');

    expect(answered.result!['body']).not.toContain('actedBy');
    expect(JSON.stringify(answered)).not.toContain('Grace Hopper');
  });

  it('asks nobody on a host with one person, and says nothing of that person’s own records', async () => {
    const localOwner = {
      version: 1 as const,
      workspaceId: 'local-workspace',
      actorId: 'local-owner',
      actorKind: 'local' as const,
      owner: ANONYMOUS_LOCAL_OWNER,
      membershipRevision: 'local-owner-v1',
      capabilities: ['workspace:use' as const, 'workspace:manage' as const],
    };
    const lookups: string[] = [];
    const workspace = {
      workspaceId: 'local-workspace',
      resolveMembership: async () => localOwner,
      resolveOwnerMembership: async (owner: string) => {
        lookups.push(owner);
        return null;
      },
    };
    const opened = await openBureau({ localAccess: true, handlerOptions: { workspace } });
    cleanups.push(() => opened.dispose());
    const actors = [ANONYMOUS_LOCAL_OWNER, 'api-key:a2a', 'agent-run:pruned', 'system:host'];
    for (const actor of actors) {
      await opened.bureau.internals.auditTrail!.record({
        runId: 'provider:anthropic',
        type: 'provider.disconnected',
        principal: actor,
        detail: null,
      });
    }
    lookups.splice(0);

    const response = await opened.handler(
      new Request('http://localhost/jsonrpc', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'bureau.audit.query',
          params: { types: ['provider.disconnected'] },
        }),
      }),
    );
    const answered = (await response.json()) as RpcBody;

    const records = recordsOf(answered) as Array<View & { actedBy?: ActedBy }>;
    expect(Object.fromEntries(records.map((record) => [record.principal, record.actedBy]))).toEqual(
      {
        [ANONYMOUS_LOCAL_OWNER]: undefined,
        'api-key:a2a': { kind: 'service' },
        'agent-run:pruned': { kind: 'agent' },
        'system:host': { kind: 'host' },
      },
    );
    expect(lookups).toEqual([]);
  });
});
