/**
 * The outcome matrix of the local Activity authorization (COR-3252), over the real shared
 * eligibility and admission. Two installations, whose connections share a display name, hold
 * different canary secrets. Every pause is a barrier the test releases.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';

import type {
  WorkerAdapterContext,
  WorkerAuthorityCheck,
} from '@lostgradient/backchannel/worker-contracts';
import {
  CHATGPT_PLAN_CAPABILITY,
  createCredentialEligibilityStore,
  createHostEligibility,
  type HostEligibility,
} from '@lostgradient/host-eligibility';
import {
  ProviderFailure,
  type ModelConnection,
  type ProviderCapability,
  type ProviderFailureCode,
} from '@lostgradient/model-connections';
import type { RegisteredConnection } from '@lostgradient/model-connections/sign-in-store';
import { MemoryStorage } from '@lostgradient/storage';
import { z } from 'zod';

import type { WorkerPairingIdentity } from './pairing-identity.ts';
import { createWorkerBinding } from './worker-binding.ts';
import {
  createWorkerConnectionActivities,
  type LocalConnectionGrant,
  type WorkerConnectionEnrollment,
  type WorkerConnectionRequest,
  type WorkerModelActivity,
  type WorkerProviderCall,
} from './worker-connection.ts';
import {
  acceptingEveryPosition,
  admit,
  approving,
  barrier,
  createControlPlane,
  createInstallation,
  ORIGIN,
  OTHER_ORIGIN,
  OWNER,
  SCOPE,
} from './worker-host.test-support.ts';

/** Both principals name their connection this way: a name alone must select nothing. */
const DISPLAY_NAME = 'work';

const apiKeyCapability: ProviderCapability = {
  provider: 'openai',
  provenance: 'worker-connection.test.ts',
  deployments: ['user-installation'],
  workloads: ['interactive', 'unattended'],
  grants: [],
  billing: ['api-key'],
  modes: ['api-key'],
};

/** Parks the chosen call of one operation until released. */
function gates() {
  const counts = new Map<string, number>();
  const armed = new Map<string, () => Promise<void>>();
  return {
    counts,
    at(operation: string, call: number) {
      const gate = barrier();
      armed.set(`${operation}:${call}`, gate.pause);
      return gate;
    },
    async pass(operation: string): Promise<void> {
      const count = (counts.get(operation) ?? 0) + 1;
      counts.set(operation, count);
      await armed.get(`${operation}:${count}`)?.();
    },
  };
}

function memoryCredentialStore() {
  const entries = new Map<string, { value: unknown; revision: string }>();
  let revisions = 0;
  return {
    entries,
    async read(key: string) {
      return structuredClone(entries.get(key));
    },
    async write(key: string, value: unknown, revision: string | undefined) {
      if (entries.get(key)?.revision !== revision) {
        return { ok: false as const, reason: 'conflict' as const };
      }
      revisions += 1;
      const next = String(revisions);
      entries.set(key, { value: structuredClone(value), revision: next });
      return { ok: true as const, revision: next };
    },
  };
}

/** Model-call records in memory, an identity for every operation and a sink that keeps nothing. */
function modelCalls() {
  const storage = new MemoryStorage();
  return {
    storage,
    record: acceptingEveryPosition(storage),
    identity: (operationId: string) => ({
      run: { kind: 'agent-run' as const, scope: 'scope', id: operationId },
    }),
    publish: () => {},
  };
}

/** One enrolled machine with a selected plan connection and a selected API-key connection. */
async function installation(person: 'alpha' | 'bravo') {
  const digit = person === 'alpha' ? 'a' : 'b';
  const principal = `${digit.repeat(8)}-0000-4000-8000-000000000001`;
  const workspace = `workspace-${person}`;
  const scope = `${digit.repeat(8)}-0000-4000-8000-000000000002`;
  const planId = `connection-plan-${person}`;
  const keyId = `connection-key-${person}`;
  const secrets = new Map([
    // The runs of ??? and >>> make base64 and base64url differ at every alignment.
    [`${planId}-reference`, `fake-canary/plan "${person}" 7f3a+=? ???????>>>>>>>`],
    [`${keyId}-reference`, `fake-canary/key "${person}" 9c1d+=? ???????>>>>>>>`],
  ]);
  const gate = gates();
  const describeConnection = (id: string, kind: 'plan' | 'api-key'): ModelConnection => ({
    version: 1,
    id,
    workspace,
    owner: 'user',
    ownerId: principal,
    audience: principal,
    runtime: 'local',
    auth: kind,
    billing: kind,
    purpose: 'model-inference',
    reference: `${id}-reference`,
    revision: 1,
  });
  const records = new Map([
    [
      planId,
      { connection: describeConnection(planId, 'plan'), capability: CHATGPT_PLAN_CAPABILITY },
    ],
    [keyId, { connection: describeConnection(keyId, 'api-key'), capability: apiKeyCapability }],
  ]);
  const store = memoryCredentialStore();
  const credentialReads: string[] = [];
  const policy: HostEligibility = createHostEligibility({
    environment: 'user-installation',
    localCredentialStorage: true,
    principal,
    workspace,
    deployment: principal,
    state: createCredentialEligibilityStore(store),
    connection: async (id) => {
      // A held read answers with what the host holds when it is served.
      await gate.pass('connection');
      const record = records.get(id);
      return record && { ...record, accountId: `account-${person}` };
    },
    grants: async () => [],
    async readCredential(reference) {
      credentialReads.push(reference);
      const secret = secrets.get(reference) ?? null;
      await gate.pass('credential');
      return secret;
    },
  });
  await policy.select(planId);
  await policy.select(keyId);

  const approval = (id: string, reference: string, billing: 'plan' | 'api-key') => ({
    reference: { scope: DISPLAY_NAME, id: `${reference}-${person}` },
    connectionId: id,
    origin: ORIGIN,
    principal,
    scope,
    revision: 1,
    billing,
    activities: ['model.generate'],
    models: ['model-one'],
    tools: ['search'],
  });
  const planGrant: LocalConnectionGrant = approval(planId, 'plan', 'plan');
  const keyGrant: LocalConnectionGrant = approval(keyId, 'key', 'api-key');

  const state = {
    grants: [planGrant, keyGrant] as LocalConnectionGrant[],
    enrollment: { origin: ORIGIN, principal, scope, generation: 4 } as
      WorkerConnectionEnrollment | undefined,
    authority: { ok: true } as WorkerAuthorityCheck,
    available: true,
    respond: (async (call: WorkerProviderCall) => ({
      text: `answer for ${call.model}`,
    })) as (call: WorkerProviderCall) => Promise<unknown>,
  };
  const calls: WorkerProviderCall[] = [];
  const registered: RegisteredConnection[] = [
    { id: planId, provider: 'chatgpt', kind: 'plan', reference: `${planId}-reference` },
    { id: keyId, provider: 'openai', kind: 'api-key', reference: `${keyId}-reference` },
  ];
  const activity: WorkerModelActivity = {
    name: 'model.generate',
    purpose: 'model-inference',
    output: z.object({ text: z.string() }),
    available: () => state.available,
    async send(call) {
      calls.push(call);
      await gate.pass('provider');
      return state.respond(call);
    },
  };
  const module = createWorkerConnectionActivities({
    activities: [activity],
    enrollment: () => state.enrollment,
    grants: () => state.grants,
    connections: async () => registered,
    eligibility: () => policy,
    calls: modelCalls(),
  });
  let operations = 0;
  const abort = new AbortController();
  const context: WorkerAdapterContext = {
    signal: abort.signal,
    currentAuthority: () => state.authority,
  };
  const request = (overrides: Partial<WorkerConnectionRequest> = {}): WorkerConnectionRequest => ({
    version: 1,
    activity: 'model.generate',
    owner: { principal, scope },
    enrollmentGeneration: 4,
    connection: { ...planGrant.reference },
    billing: 'plan',
    model: 'model-one',
    tools: ['search'],
    // Each request is its own operation, so that none is answered from another's record.
    operationId: `operation-${(operations += 1)}`,
    installationId: `installation-${person}`,
    ...overrides,
  });

  return {
    ...state,
    state,
    planId,
    keyId,
    secrets,
    records,
    store,
    credentialReads,
    calls,
    gate,
    policy,
    module,
    activity,
    abort,
    context,
    request,
    planGrant,
    keyGrant,
    run: (overrides?: Partial<WorkerConnectionRequest>, input: unknown = { prompt: 'hello' }) =>
      module.run(request(overrides), input, context),
  };
}

type Installation = Awaited<ReturnType<typeof installation>>;

/** A call that ends without reaching its barrier fails the test instead of hanging it. */
async function reached(held: { entered: Promise<void> }, result: Promise<unknown>): Promise<void> {
  await Promise.race([held.entered, result]);
}

/** Everything a canary could be written as. */
function forms(secret: string): string[] {
  const bytes = Buffer.from(secret, 'utf8');
  return [
    secret,
    JSON.stringify(secret).slice(1, -1),
    encodeURIComponent(secret),
    bytes.toString('base64').replace(/=+$/, ''),
    bytes.toString('base64url'),
    bytes.toString('hex'),
    bytes.toString('hex').toUpperCase(),
  ];
}

/** Every message, error and cause chain reachable from `value`. */
function written(value: unknown, seen = new Set<unknown>()): string {
  if (typeof value === 'string') return value;
  if (typeof value !== 'object' || value === null) return String(value);
  if (seen.has(value)) return '';
  seen.add(value);
  return Object.getOwnPropertyNames(value)
    .map((key) => `${key}=${written((value as Record<string, unknown>)[key], seen)}`)
    .join('\n');
}

function expectNoSecret(machines: readonly Installation[], outward: unknown): void {
  const text = `${written(outward)}\n${JSON.stringify(outward) ?? ''}`;
  for (const machine of machines) {
    for (const secret of machine.secrets.values()) {
      for (const form of forms(secret)) expect(text).not.toContain(form);
    }
  }
}

const logs: unknown[] = [];
const spies: { mockRestore(): void }[] = [];
beforeEach(() => {
  logs.length = 0;
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    spies.push(spyOn(console, method).mockImplementation((...args) => void logs.push(args)));
  }
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

describe('a permitted Activity', () => {
  test('uses the selected local connection and puts its credential nowhere else', async () => {
    const alpha = await installation('alpha');
    const bravo = await installation('bravo');
    const input = { prompt: 'hello' };
    const request = alpha.request();

    const result = await alpha.module.run(request, input, alpha.context);

    expect(result).toEqual({
      status: 'completed',
      dispatched: true,
      output: { text: 'answer for model-one' },
    });
    expect(alpha.calls).toHaveLength(1);
    expect(alpha.calls[0]!.credential).toBe(alpha.secrets.get(`${alpha.planId}-reference`));
    expect(alpha.calls[0]!.connection.id).toBe(alpha.planId);
    expect(bravo.calls).toHaveLength(0);
    const { credential: _credential, signal: _signal, ...arguments_ } = alpha.calls[0]!;
    expectNoSecret(
      [alpha, bravo],
      [result, request, input, arguments_, [...alpha.store.entries], logs],
    );
  });

  test('keeps the two principals apart, each on its own secret', async () => {
    const alpha = await installation('alpha');
    const bravo = await installation('bravo');
    await alpha.run();
    await bravo.run();
    expect(alpha.calls.map((call) => call.credential)).toEqual([
      alpha.secrets.get(`${alpha.planId}-reference`)!,
    ]);
    expect(bravo.calls.map((call) => call.credential)).toEqual([
      bravo.secrets.get(`${bravo.planId}-reference`)!,
    ]);
  });

  test('uses the request and arguments as they were when run was called', async () => {
    const alpha = await installation('alpha');
    const held = alpha.gate.at('credential', 1);
    const tools = ['search'];
    const request = { ...alpha.request(), tools };
    const input = { prompt: 'hello' };
    const result = alpha.module.run(request, input, alpha.context);
    await reached(held, result);
    request.model = 'model-two';
    tools.push('shell');
    input.prompt = 'changed';
    held.release();

    expect(await result).toMatchObject({ status: 'completed' });
    expect(alpha.calls[0]).toMatchObject({
      model: 'model-one',
      tools: ['search'],
      input: { prompt: 'hello' },
    });
  });
});

describe('a request this machine does not permit', () => {
  test.each([
    ['another owner', (_: Installation, other: Installation) => ({ owner: other.request().owner })],
    [
      "another owner's reference",
      (_: Installation, other: Installation) => ({ connection: other.request().connection }),
    ],
    [
      'another principal in this scope',
      (own: Installation, other: Installation) => ({
        owner: { ...own.request().owner, principal: other.request().owner.principal },
      }),
    ],
    ['another scope', (own: Installation) => ({ owner: { ...own.request().owner, scope: 'x' } })],
    ['an old generation', () => ({ enrollmentGeneration: 3 })],
    ['a swapped model', () => ({ model: 'model-two' })],
    ['a disabled tool', () => ({ tools: ['search', 'shell'] })],
    ['a changed billing source', () => ({ billing: 'api-key' as const })],
    ['an unhosted Activity', () => ({ activity: 'model.other' })],
    ['a shell path as an Activity', () => ({ activity: '/bin/sh' })],
    ['a script as an Activity', () => ({ activity: './deploy.sh' })],
    ['a remote module as an Activity', () => ({ activity: 'https://example.test/activity.ts' })],
    ['an inherited name as an Activity', () => ({ activity: 'constructor' })],
    ['an unknown version', () => ({ version: 2 as 1 })],
    ['an undeclared field', () => ({ command: 'rm' }) as object],
  ])('is denied before anything is read: %s', async (_name, overrides) => {
    const alpha = await installation('alpha');
    const bravo = await installation('bravo');

    const result = await alpha.run(overrides(alpha, bravo));

    expect(result).toEqual({ status: 'denied', dispatched: false });
    expect(alpha.credentialReads).toHaveLength(0);
    expect(alpha.calls).toHaveLength(0);
    expect(bravo.calls).toHaveLength(0);
    expectNoSecret([alpha, bravo], [result, logs]);
  });

  test('is denied when the grant was made for an earlier owner', async () => {
    const alpha = await installation('alpha');
    alpha.state.grants = [{ ...alpha.planGrant, principal: 'principal-before' }];
    expect(await alpha.run()).toEqual({ status: 'denied', dispatched: false });
    expect(alpha.credentialReads).toHaveLength(0);
  });

  test('is denied when the Activity may not use that kind of connection', async () => {
    const alpha = await installation('alpha');
    const harness = createWorkerConnectionActivities({
      activities: [{ ...alpha.activity, purpose: 'agent-harness' }],
      enrollment: () => alpha.state.enrollment,
      grants: () => alpha.state.grants,
      connections: async () => [],
      eligibility: () => alpha.policy,
      calls: modelCalls(),
    });
    const result = await harness.run(alpha.request(), {}, alpha.context);
    expect(result).toEqual({ status: 'denied', dispatched: false });
    expect(alpha.calls).toHaveLength(0);
  });

  test('reads no credential for an approval withdrawn before the admission', async () => {
    const alpha = await installation('alpha');
    const held = alpha.gate.at('connection', alpha.gate.counts.get('connection')! + 2);
    const result = alpha.run();
    await reached(held, result);
    alpha.state.grants = [];
    held.release();
    expect(await result).toEqual({ status: 'denied', dispatched: false });
    expect(alpha.credentialReads).toHaveLength(0);
  });

  test.each([
    [
      'the approval does not list the Activity',
      (machine: Installation) => [{ ...machine.planGrant, activities: ['model.other'] }],
    ],
    [
      'two approvals share the reference',
      (machine: Installation) => [machine.planGrant, machine.planGrant],
    ],
  ])('is denied when %s', async (_name, grants) => {
    const alpha = await installation('alpha');
    alpha.state.grants = grants(alpha);
    expect(await alpha.run()).toEqual({ status: 'denied', dispatched: false });
    expect(alpha.credentialReads).toHaveLength(0);
  });

  test('sends nothing for an attempt that was already aborted', async () => {
    const alpha = await installation('alpha');
    alpha.abort.abort();
    expect(await alpha.run()).toEqual({ status: 'disconnected', dispatched: false });
    expect(alpha.credentialReads).toHaveLength(0);
  });

  test('keeps the Activity list it was made with', async () => {
    const alpha = await installation('alpha');
    const list = [alpha.activity];
    const module = createWorkerConnectionActivities({
      activities: list,
      enrollment: () => alpha.state.enrollment,
      grants: () => [{ ...alpha.planGrant, activities: ['model.generate', '/bin/sh'] }],
      connections: async () => [],
      eligibility: () => alpha.policy,
      calls: modelCalls(),
    });
    list.push({ ...alpha.activity, name: '/bin/sh' });

    expect(module.activities).toEqual(['model.generate']);
    const result = await module.run(alpha.request({ activity: '/bin/sh' }), {}, alpha.context);
    expect(result).toEqual({ status: 'denied', dispatched: false });
    expect(alpha.calls).toHaveLength(0);
  });

  test('is denied when its arguments cannot be copied', async () => {
    const alpha = await installation('alpha');
    expect(await alpha.run({}, { load: () => 'code' })).toEqual({
      status: 'denied',
      dispatched: false,
    });
    expect(alpha.credentialReads).toHaveLength(0);
  });

  test('reports reauthentication when the machine holds no credential', async () => {
    const alpha = await installation('alpha');
    alpha.secrets.clear();
    expect(await alpha.run()).toEqual({ status: 'reauthentication', dispatched: false });
    expect(alpha.calls).toHaveLength(0);
  });

  test('reports disconnected when the host cannot read its own state', async () => {
    const alpha = await installation('alpha');
    alpha.store.read = async () => {
      throw new Error(alpha.secrets.get(`${alpha.planId}-reference`));
    };
    const result = await alpha.run();
    expect(result).toEqual({ status: 'disconnected', dispatched: false });
    expectNoSecret([alpha], [result, logs]);
  });
});

type Change = readonly [
  name: string,
  apply: (machine: Installation) => void | Promise<void>,
  before: 'denied' | 'disconnected',
];

const regrant = (machine: Installation, change: Partial<LocalConnectionGrant>): void => {
  machine.state.grants = [{ ...machine.planGrant, ...change }, machine.keyGrant];
};
const reconnect = (machine: Installation, change: Partial<ModelConnection>): void => {
  const record = machine.records.get(machine.planId)!;
  machine.records.set(machine.planId, {
    ...record,
    connection: { ...record.connection, ...change },
  });
};

const changes: readonly Change[] = [
  ['the grant is removed', (machine) => void (machine.state.grants = []), 'denied'],
  ['the connection revision moves', (machine) => reconnect(machine, { revision: 2 }), 'denied'],
  [
    'the connection bills another source',
    // A host raises the revision with every change to a connection: the descriptor's own rule.
    (machine) => reconnect(machine, { auth: 'api-key', billing: 'api-key', revision: 2 }),
    'denied',
  ],
  [
    'the grant bills another source',
    (machine) => regrant(machine, { billing: 'api-key' }),
    'denied',
  ],
  ['the model is no longer approved', (machine) => regrant(machine, { models: [] }), 'denied'],
  ['the tool is disabled', (machine) => regrant(machine, { tools: [] }), 'denied'],
  [
    'the enrollment generation moves',
    (machine) => void (machine.state.enrollment = { ...machine.enrollment!, generation: 5 }),
    'denied',
  ],
  [
    'the grant is repointed',
    (machine) => regrant(machine, { connectionId: machine.keyId }),
    'denied',
  ],
  [
    'the Worker is revoked',
    (machine) =>
      void (machine.state.authority = { ok: false, outcome: 'revoked', reason: 'grant_revoked' }),
    'denied',
  ],
  [
    'the controller is not heard from',
    (machine) =>
      void (machine.state.authority = { ok: false, outcome: 'offline', reason: 'heartbeat_stale' }),
    'disconnected',
  ],
  [
    'the provider becomes unavailable',
    (machine) => void (machine.state.available = false),
    'disconnected',
  ],
];

/** How many host connection reads a permitted call makes: the last one is just before the send. */
async function connectionReadsBeforeSend(): Promise<number> {
  const machine = await installation('alpha');
  const before = machine.gate.counts.get('connection') ?? 0;
  let atSend = 0;
  machine.state.respond = async () => ({ text: 'counted' });
  const send = machine.gate.at('provider', 1);
  const result = machine.run();
  await reached(send, result);
  atSend = machine.gate.counts.get('connection')!;
  send.release();
  await result;
  expect(atSend).toBeGreaterThan(before);
  return atSend;
}

describe.each(changes)('when %s', (_name, apply, status) => {
  const refusal = { status, dispatched: false } as const;

  test('before the call, nothing is sent', async () => {
    const alpha = await installation('alpha');
    await apply(alpha);
    expect(await alpha.run()).toEqual(refusal);
    expect(alpha.calls).toHaveLength(0);
  });

  test.each([1, 2])('while credential read %i waits, nothing is sent', async (read) => {
    const alpha = await installation('alpha');
    const held = alpha.gate.at('credential', read);
    const result = alpha.run();
    await reached(held, result);
    await apply(alpha);
    held.release();
    expect(await result).toEqual(refusal);
    expect(alpha.calls).toHaveLength(0);
  });

  test('while the last read before the send waits, nothing is sent', async () => {
    const last = await connectionReadsBeforeSend();
    const alpha = await installation('alpha');
    const held = alpha.gate.at('connection', last);
    const result = alpha.run();
    await reached(held, result);
    await apply(alpha);
    held.release();
    expect(await result).toEqual(refusal);
    expect(alpha.calls).toHaveLength(0);
  });

  test('after the send, a provider answer is the true outcome', async () => {
    const alpha = await installation('alpha');
    const held = alpha.gate.at('provider', 1);
    const result = alpha.run();
    await reached(held, result);
    await apply(alpha);
    held.release();
    expect(await result).toMatchObject({ status: 'completed', dispatched: true });
    expect(alpha.calls).toHaveLength(1);
  });

  test('after the send, a lost answer is ambiguous and never denied', async () => {
    const alpha = await installation('alpha');
    alpha.state.respond = async () => {
      throw new Error(`socket closed after ${alpha.secrets.get(`${alpha.planId}-reference`)}`);
    };
    const held = alpha.gate.at('provider', 1);
    const result = alpha.run();
    await reached(held, result);
    await apply(alpha);
    held.release();
    const outcome = await result;
    expect(outcome).toEqual({ status: 'ambiguous', dispatched: true });
    expect(alpha.calls).toHaveLength(1);
    expectNoSecret([alpha], [outcome, [...alpha.store.entries], logs]);
  });
});

describe('a sent request that fails', () => {
  test.each([
    ['reauthorize', 'reauthentication'],
    ['account-changed', 'reauthentication'],
    ['quota-exhausted', 'quota'],
    ['operation-denied', 'ambiguous'],
    ['transient', 'ambiguous'],
    ['runtime-unavailable', 'ambiguous'],
    ['uncertain-completion', 'ambiguous'],
  ] satisfies [ProviderFailureCode, string][])(
    'with %s reports %s, falls back to nothing and needs a new selection',
    async (code, status) => {
      const alpha = await installation('alpha');
      alpha.state.respond = async () => {
        const failure = new ProviderFailure(code);
        failure.cause = new Error(alpha.secrets.get(`${alpha.planId}-reference`));
        throw failure;
      };

      const first = await alpha.run();
      expect(first).toEqual({ status, dispatched: true } as typeof first);
      const second = await alpha.run();

      expect(second).toEqual({ status: 'denied', dispatched: false });
      expect(alpha.calls).toHaveLength(1);
      // The API key was approved and selected, and was never read or sent.
      expect(alpha.credentialReads).not.toContain(`${alpha.keyId}-reference`);
      expectNoSecret([alpha], [first, second, [...alpha.store.entries], logs]);

      // Only the person's new explicit selection re-arms the connection.
      await alpha.policy.select(alpha.planId);
      alpha.state.respond = async () => ({ text: 'again' });
      expect(await alpha.run()).toMatchObject({ status: 'completed' });
    },
  );

  test.each([
    ['plain', (secret: string) => secret],
    ['base64', (secret: string) => Buffer.from(secret).toString('base64')],
    ['hex', (secret: string) => Buffer.from(secret).toString('hex')],
    ['URL-encoded', (secret: string) => encodeURIComponent(secret)],
    [
      'URL-encoded in lowercase',
      (secret: string) =>
        encodeURIComponent(secret).replaceAll(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase()),
    ],
    // Prefixes of 3, 7 and 5 bytes put the credential at each base64 alignment.
    ['base64 after 3 bytes', (secret: string) => Buffer.from(`id:${secret}`).toString('base64')],
    [
      'base64 of a Bearer header',
      (secret: string) => Buffer.from(`Bearer ${secret}`).toString('base64'),
    ],
    [
      'base64 of user and key',
      (secret: string) => Buffer.from(`user:${secret}:end`).toString('base64'),
    ],
    [
      'base64url of user and key',
      (secret: string) => Buffer.from(`user:${secret}`).toString('base64url'),
    ],
  ])('withholds an answer that echoes the credential (%s)', async (_name, encode) => {
    const alpha = await installation('alpha');
    alpha.state.respond = async (call) => ({ text: `you sent ${encode(call.credential!)}` });
    const result = await alpha.run();
    expect(result).toEqual({ status: 'ambiguous', dispatched: true });
    expectNoSecret([alpha], [result, logs]);
  });

  test('drops what the Activity did not declare and withholds another shape', async () => {
    const alpha = await installation('alpha');
    alpha.state.respond = async (call) => ({ text: 'ok', headers: { key: call.credential } });
    expect(await alpha.run()).toEqual({
      status: 'completed',
      dispatched: true,
      output: { text: 'ok' },
    });
    alpha.state.respond = async (call) => ({ headers: { key: call.credential } });
    expect(await alpha.run()).toEqual({ status: 'ambiguous', dispatched: true });
  });

  test('is ambiguous when the attempt is aborted, and spends no selection', async () => {
    const alpha = await installation('alpha');
    alpha.state.respond = async (call) => {
      call.signal.throwIfAborted();
      return { text: 'ok' };
    };
    const held = alpha.gate.at('provider', 1);
    const result = alpha.run();
    await reached(held, result);
    alpha.abort.abort();
    held.release();
    expect(await result).toEqual({ status: 'ambiguous', dispatched: true });
    const again = new AbortController();
    const next = await alpha.module.run(
      alpha.request(),
      {},
      {
        signal: again.signal,
        currentAuthority: () => ({ ok: true }),
      },
    );
    expect(next.status).toBe('completed');
  });
});

describe('a workflow retry, which is a new operation of the same step', () => {
  const attempt = (number: number, step = 0) => ({
    operationId: `async-act:v1:workflow-1:${step}:${number}`,
  });
  const ambiguous = { status: 'ambiguous', dispatched: true } as const;

  /** An attempt aborted after its request went out: nobody knows how it ended. */
  async function uncertain(alpha: Installation, number = 1) {
    const held = alpha.gate.at('provider', 1);
    const abort = new AbortController();
    const result = alpha.module.run(
      alpha.request(attempt(number)),
      {},
      { ...alpha.context, signal: abort.signal },
    );
    await reached(held, result);
    abort.abort();
    alpha.state.respond = async () => {
      throw new Error('aborted');
    };
    held.release();
    expect(await result).toEqual(ambiguous);
    alpha.state.respond = async () => ({ text: 'a second answer' });
  }

  test('after an uncertain attempt, later attempts are ambiguous and send nothing', async () => {
    const alpha = await installation('alpha');
    await uncertain(alpha);

    expect([await alpha.run(attempt(2)), await alpha.run(attempt(3))]).toEqual([
      ambiguous,
      ambiguous,
    ]);
    expect(alpha.calls).toHaveLength(1);
  });

  test('after a completed attempt, a later attempt is ambiguous and sends nothing', async () => {
    const alpha = await installation('alpha');
    expect(await alpha.run(attempt(1))).toMatchObject({ status: 'completed' });
    expect(await alpha.run(attempt(2))).toEqual(ambiguous);
    expect(alpha.calls).toHaveLength(1);
  });

  test('two attempts that arrive together make one request', async () => {
    const alpha = await installation('alpha');
    const results = await Promise.all([alpha.run(attempt(1)), alpha.run(attempt(2))]);
    expect(results.map((result) => result.status).toSorted()).toEqual(['ambiguous', 'completed']);
    expect(alpha.calls).toHaveLength(1);
  });

  test('two deliveries of one attempt that arrive together share its answer', async () => {
    const alpha = await installation('alpha');
    const results = await Promise.all([alpha.run(attempt(1)), alpha.run(attempt(1))]);
    expect(results.map((result) => result.status)).toEqual(['completed', 'completed']);
    expect(alpha.calls).toHaveLength(1);
  });

  test('a retry of an attempt refused before any request runs', async () => {
    const alpha = await installation('alpha');
    const { grants } = alpha.state;
    alpha.state.grants = [];
    expect(await alpha.run(attempt(1))).toEqual({ status: 'denied', dispatched: false });
    alpha.state.grants = grants;
    // Refused again, this time after its record was written: the last check comes after it.
    const held = alpha.gate.at('credential', 2);
    const second = alpha.run(attempt(2));
    await reached(held, second);
    alpha.state.grants = [];
    held.release();
    expect(await second).toEqual({ status: 'denied', dispatched: false });
    alpha.state.grants = grants;

    expect(await alpha.run(attempt(3))).toMatchObject({ status: 'completed' });
    expect(alpha.calls).toHaveLength(1);
  });

  test('a different step runs', async () => {
    const alpha = await installation('alpha');
    await uncertain(alpha);
    expect(await alpha.run(attempt(1, 1))).toMatchObject({ status: 'completed' });
    expect(alpha.calls).toHaveLength(2);
  });

  test('a retry this machine would refuse is told what it knows of the step', async () => {
    const alpha = await installation('alpha');
    await uncertain(alpha);
    alpha.state.grants = [];
    // A refusal says nothing was sent, which is not what this machine knows.
    expect(await alpha.run(attempt(2))).toEqual(ambiguous);
    expect(await alpha.module.recorded(alpha.request(attempt(2)))).toEqual(ambiguous);
    expect(await alpha.module.recorded(alpha.request(attempt(1, 1)))).toBeUndefined();
  });
});

test('settled waits for the run, its event and the mark that it was published', async () => {
  const alpha = await installation('alpha');
  const sink = barrier();
  const calls = { ...modelCalls(), publish: sink.pause };
  const module = createWorkerConnectionActivities({
    activities: [alpha.activity],
    enrollment: () => alpha.state.enrollment,
    grants: () => alpha.state.grants,
    connections: async () => [],
    eligibility: () => alpha.policy,
    calls,
  });
  await module.settled();
  const request = alpha.request();
  const run = module.run(request, {}, alpha.context);
  let settled = false;
  const waiting = module.settled().then(() => (settled = true));
  await reached(sink, run);
  expect(await run).toMatchObject({ status: 'completed' });
  expect(settled).toBe(false);
  sink.release();
  await waiting;
  const record = await calls.storage.get(`worker-host:model-call:${request.operationId}`);
  expect(JSON.parse(new TextDecoder().decode(record!))).toMatchObject({ published: true });
});

describe('what an Activity is given to dispatch a request of its own', () => {
  test('the admission and the request that admitted this call', async () => {
    const alpha = await installation('alpha');
    alpha.state.respond = async (call) => {
      const { admission, connection, request } = call as unknown as {
        admission: { admit(connection: unknown, request: unknown): Promise<{ ok: boolean }> };
        connection: unknown;
        request: { principal: string };
      };
      expect(request.principal).toBe(alpha.planGrant.principal);
      const admitted = await admission.admit(connection, request);
      return { text: String(admitted.ok) };
    };
    expect(await alpha.run()).toEqual({
      status: 'completed',
      dispatched: true,
      output: { text: 'true' },
    });
  });
});

describe('the scope an approval was made in', () => {
  test('admits nothing and lists nothing under another scope, and counts again on return', async () => {
    const alpha = await installation('alpha');
    const home = alpha.enrollment!;
    const elsewhere = { ...home, scope: SCOPE, generation: 5 };
    alpha.state.enrollment = elsewhere;

    const result = await alpha.run({
      owner: { principal: home.principal, scope: elsewhere.scope },
      enrollmentGeneration: 5,
    });

    expect(result).toEqual({ status: 'denied', dispatched: false });
    expect(alpha.credentialReads).toHaveLength(0);
    expect(await alpha.module.summaries()).toEqual([]);

    // The approval was never withdrawn; the request must still name the new pairing.
    alpha.state.enrollment = { ...home, generation: 6 };
    expect(await alpha.run({ enrollmentGeneration: 4 })).toMatchObject({ status: 'denied' });
    expect(await alpha.run({ enrollmentGeneration: 6 })).toMatchObject({ status: 'completed' });
  });
});

/** Runs a request for the enrolled pairing and reports the status and what was listed. */
async function offered(machine: Installation) {
  const enrolled = machine.state.enrollment!;
  const result = await machine.run({
    owner: { principal: enrolled.principal, scope: enrolled.scope },
    enrollmentGeneration: enrolled.generation,
  });
  const summaries = await machine.module.summaries();
  return { status: result.status, listed: summaries.length };
}

describe('the pairing an approval belongs to', () => {
  // Every part of the identity has a row, or this does not compile.
  const another: Record<keyof WorkerPairingIdentity, string> = {
    origin: OTHER_ORIGIN,
    scope: SCOPE,
    principal: OWNER,
  };
  const parts = Object.keys(another) as (keyof WorkerPairingIdentity)[];

  test.each(parts)('admits and lists nothing when the %s differs', async (part) => {
    const alpha = await installation('alpha');
    expect(await offered(alpha)).toEqual({ status: 'completed', listed: 2 });
    alpha.state.grants = [{ ...alpha.planGrant, [part]: another[part] }];
    expect(await offered(alpha)).toEqual({ status: 'denied', listed: 0 });
  });

  test.each(parts)('matches nothing when both sides lack the %s', async (part) => {
    const alpha = await installation('alpha');
    const grant: Record<string, unknown> = { ...alpha.planGrant };
    const enrollment: Record<string, unknown> = { ...alpha.state.enrollment };
    delete grant[part];
    delete enrollment[part];
    alpha.state.grants = [grant as LocalConnectionGrant];
    alpha.state.enrollment = enrollment as WorkerConnectionEnrollment;
    const summaries = await alpha.module.summaries();
    expect(summaries).toEqual([]);
    expect(await alpha.run()).toMatchObject({ status: 'denied' });
    expect(alpha.credentialReads).toHaveLength(0);
  });

  test.each([
    ['origin', 'https://control.example.test/'],
    ['origin', 'https://Control.example.test'],
    ['origin', 'http://control.example.test'],
    ['origin', ''],
    ['scope', 'workspace'],
    ['principal', ''],
  ] satisfies [keyof WorkerPairingIdentity, string][])(
    'matches nothing when both sides hold the malformed %s "%s"',
    async (part, value) => {
      const alpha = await installation('alpha');
      alpha.state.grants = [{ ...alpha.planGrant, [part]: value }];
      alpha.state.enrollment = { ...alpha.state.enrollment!, [part]: value };
      expect(await offered(alpha)).toEqual({ status: 'denied', listed: 0 });
    },
  );

  test.each([
    ['port', 'https://control.example.test', 'https://control.example.test:8443'],
    ['scheme', 'https://localhost:8443', 'http://localhost:8443'],
    ['case', 'https://control.example.test', 'https://CONTROL.example.test'],
    ['trailing slash', 'https://control.example.test', 'https://control.example.test/'],
  ])('tells two origins apart by %s', async (_name, approved, enrolled) => {
    const alpha = await installation('alpha');
    alpha.state.grants = [{ ...alpha.planGrant, origin: approved }];
    alpha.state.enrollment = { ...alpha.state.enrollment!, origin: enrolled };
    expect(await offered(alpha)).toEqual({ status: 'denied', listed: 0 });
    alpha.state.enrollment = { ...alpha.state.enrollment, origin: approved };
    expect(await offered(alpha)).toEqual({ status: 'completed', listed: 1 });
  });

  test('is not another control plane that reports the same scope, owner and generation', async () => {
    const alpha = await installation('alpha');
    const machine = createInstallation();
    const enrol = async (origin: string, plane = machine.control) => {
      const binding =
        plane === machine.control
          ? machine.host()
          : createWorkerBinding(
              { origin, scopeId: SCOPE },
              {
                storage: machine.storage,
                secrets: machine.secrets.store,
                controller: plane.controller,
                createCredential: async () => ({
                  keyId: crypto.randomUUID(),
                  secret: `fake-machine-secret-${crypto.randomUUID()}`,
                }),
                now: () => machine.time.now,
              },
            );
      expect(await binding.enroll(approving())).toMatchObject({ ok: true });
      const session = await admit(binding);
      const status = await binding.status();
      if (!status.ok) throw new Error(status.code);
      alpha.state.enrollment = {
        origin: status.origin!,
        scope: status.scopeId!,
        principal: status.principalId!,
        generation: session.generation,
      };
      return { binding, enrollment: alpha.state.enrollment };
    };

    const first = await enrol(ORIGIN);
    const { origin, scope, principal } = first.enrollment;
    alpha.state.grants = [{ ...alpha.planGrant, origin, scope, principal }];
    expect(await offered(alpha)).toEqual({ status: 'completed', listed: 1 });

    expect(await first.binding.unpair()).toMatchObject({ ok: true });
    const copy = createControlPlane(() => machine.time.now, OTHER_ORIGIN);
    const second = await enrol(OTHER_ORIGIN, copy);
    expect(second.enrollment).toEqual({ ...first.enrollment, origin: OTHER_ORIGIN });

    expect(await offered(alpha)).toEqual({ status: 'denied', listed: 0 });
    expect(alpha.calls).toHaveLength(1);
  });
});

/** Gives the machine one more connection that needs no credential, approved and selected. */
async function addKeyless(machine: Installation): Promise<LocalConnectionGrant> {
  const id = 'connection-open';
  const plan = machine.records.get(machine.planId)!.connection;
  const { reference: _reference, ...described } = plan;
  machine.records.set(id, {
    connection: { ...described, id, auth: 'none', billing: 'none' },
    capability: { ...apiKeyCapability, billing: ['none'], modes: ['none'] },
  });
  await machine.policy.select(id);
  const grant: LocalConnectionGrant = {
    ...machine.planGrant,
    reference: { scope: DISPLAY_NAME, id: 'open' },
    connectionId: id,
    billing: 'none',
  };
  machine.state.grants = [grant, machine.planGrant];
  return grant;
}

describe('a connection that needs no credential', () => {
  test('runs with none, and its answer is returned', async () => {
    const alpha = await installation('alpha');
    const grant = await addKeyless(alpha);

    const result = await alpha.run({ connection: grant.reference, billing: 'none' });

    expect(result).toEqual({
      status: 'completed',
      dispatched: true,
      output: { text: 'answer for model-one' },
    });
    expect(alpha.calls).toHaveLength(1);
    expect(Object.hasOwn(alpha.calls[0]!, 'credential')).toBe(false);
    expect(alpha.credentialReads).toHaveLength(0);
  });

  test.each([
    ['missing', undefined],
    ['blank', '  '],
  ])('is not what a %s key makes of a connection that needs one', async (_name, secret) => {
    const alpha = await installation('alpha');
    alpha.secrets.clear();
    if (secret !== undefined) alpha.secrets.set(`${alpha.planId}-reference`, secret);
    expect(await alpha.run()).toEqual({ status: 'reauthentication', dispatched: false });
    expect(alpha.calls).toHaveLength(0);
  });
});

describe('summaries', () => {
  const listed = async (machine: Installation) => {
    const summaries = await machine.module.summaries();
    return summaries.map((summary) => summary.reference.id);
  };

  test.each([
    ['the provider is unavailable', (machine: Installation) => (machine.state.available = false)],
    [
      'two approvals share a reference',
      (machine: Installation) =>
        (machine.state.grants = [machine.planGrant, machine.planGrant, machine.keyGrant]),
    ],
    [
      'no hosted Activity is approved',
      (machine: Installation) => regrant(machine, { activities: ['model.other'] }),
    ],
    ['no model is approved', (machine: Installation) => regrant(machine, { models: [] })],
  ])('omit a connection when %s', async (_name, change) => {
    const alpha = await installation('alpha');
    change(alpha);
    expect(await listed(alpha)).not.toContain('plan-alpha');
  });

  test('omit a connection an Activity of another kind would use', async () => {
    const alpha = await installation('alpha');
    const harness = createWorkerConnectionActivities({
      activities: [{ ...alpha.activity, purpose: 'agent-harness' }],
      enrollment: () => alpha.state.enrollment,
      grants: () => alpha.state.grants,
      connections: async () => [
        { id: alpha.planId, provider: 'chatgpt', kind: 'plan', reference: 'r' },
      ],
      eligibility: () => alpha.policy,
      calls: modelCalls(),
    });
    expect(await harness.summaries()).toEqual([]);
  });

  test('omit an approval withdrawn while eligibility was being read', async () => {
    const alpha = await installation('alpha');
    const held = alpha.gate.at('connection', alpha.gate.counts.get('connection')! + 1);
    const result = alpha.module.summaries();
    await reached(held, result);
    alpha.state.grants = [alpha.keyGrant];
    held.release();
    const summaries = await result;
    expect(summaries.map((summary) => summary.reference.id)).toEqual(['key-alpha']);
  });

  test('name only approved and eligible connections, with no credential read', async () => {
    const alpha = await installation('alpha');
    const bravo = await installation('bravo');
    const approved = await alpha.module.summaries();
    expect(approved.map((summary) => summary.reference.id)).toEqual(['plan-alpha', 'key-alpha']);

    reconnect(alpha, { revision: 2 });
    alpha.state.grants = [...alpha.state.grants, bravo.planGrant];
    const summaries = await alpha.module.summaries();

    expect(summaries).toEqual([
      {
        reference: { scope: DISPLAY_NAME, id: 'key-alpha' },
        provider: 'openai',
        billing: 'api-key',
        activities: ['model.generate'],
        models: ['model-one'],
        tools: ['search'],
      },
    ]);
    expect(alpha.credentialReads).toHaveLength(0);
    expectNoSecret([alpha, bravo], [summaries, logs]);
  });

  test('are empty on a machine that is not enrolled', async () => {
    const alpha = await installation('alpha');
    alpha.state.enrollment = undefined;
    expect(await alpha.module.summaries()).toEqual([]);
  });
});
