/**
 * COR-3221: the host's eligibility policy over the shared provider admission. Every cell of the
 * matrix is judged by the status and catalog function (`decide`) and by the final gate
 * (`bind`, then the bound admission's dispatch, as production calls it), and the two must agree. Hosted modes here are policy simulations: no tenant, no
 * network, no provider.
 */
import type { CredentialStore } from '@lostgradient/chatgpt-sign-in';
import {
  type AdmissionReason,
  type ExecutionEnvironment,
  type ModelConnection,
  type ProviderCapability,
  ProviderFailure,
  type ProviderFailureCode,
  type ProviderRestriction,
} from '@lostgradient/model-connections';
import { exampleCapability, exampleConnection } from '@lostgradient/model-connections/testing';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, test } from 'bun:test';

import { chatgptEligibility } from './chatgpt-eligibility.ts';
import { callBound } from './host-eligibility.test-support.ts';
import {
  createCredentialEligibilityStore,
  createHostEligibility,
  installationEnvironment,
  NewerEligibilityRecordError,
  workloadOfRun,
} from './host-eligibility.ts';
import type { HostEligibility, HostWorkload, SafeExplanation } from './port.ts';

/** A credential store whose writes are conditioned on a revision, like the host's. */
function memoryStore(): CredentialStore & { readonly values: Map<string, unknown> } {
  const values = new Map<string, { value: unknown; revision: string }>();
  let counter = 0;
  const store: CredentialStore & { readonly values: Map<string, unknown> } = {
    values: new Map(),
    async read(key) {
      const held = values.get(key);
      return held === undefined ? undefined : { ...held };
    },
    async write(key, value, expectedRevision) {
      if (values.get(key)?.revision !== expectedRevision) return { ok: false, reason: 'conflict' };
      counter += 1;
      const revision = `revision-${counter}`;
      values.set(key, { value: structuredClone(value), revision });
      store.values.set(key, value);
      return { ok: true, revision };
    },
    async savePending() {},
    async takePending() {
      return undefined;
    },
  };
  return store;
}

const PRINCIPAL = 'owner-7';
const WORKSPACE = 'workspace-7';
const AUDIENCE = 'audience-7';

const planConnection: ModelConnection = exampleConnection({
  id: 'plan',
  workspace: WORKSPACE,
  ownerId: PRINCIPAL,
  audience: AUDIENCE,
  runtime: 'local',
  auth: 'plan',
  billing: 'plan',
  reference: 'plan-reference',
});
const keyConnection: ModelConnection = exampleConnection({
  id: 'key',
  workspace: WORKSPACE,
  ownerId: PRINCIPAL,
  audience: AUDIENCE,
  runtime: 'customer-managed',
  auth: 'api-key',
  billing: 'api-key',
  reference: 'key-reference',
});

const planCapability = exampleCapability({
  provider: 'plan',
  provenance: 'COR-3128 local-only plan boundary',
  deployments: ['user-installation'],
  workloads: ['interactive', 'unattended'],
  billing: ['plan'],
  modes: ['plan'],
});
const keyCapability = exampleCapability({
  provider: 'key',
  provenance: 'Customer Worker key terms, throwaway fixture',
  deployments: ['user-installation', 'customer-worker'],
  workloads: ['interactive'],
  billing: ['api-key'],
  modes: ['api-key'],
  grants: ['worker-key'],
});

type Cell = {
  readonly name: string;
  readonly environment: ExecutionEnvironment | undefined;
  readonly localCredentialStorage: boolean;
  readonly connection: ModelConnection;
  readonly capability: ProviderCapability | null;
  readonly grants?: readonly string[];
  readonly workload?: HostWorkload;
  readonly restriction?: ProviderRestriction;
  readonly expected: SafeExplanation | 'eligible';
  /** The exact reason of a denial: two guards that share an explanation must not hide each other. */
  readonly reason?: AdmissionReason | 'deployment';
};

const INSTALLED = { environment: 'user-installation', localCredentialStorage: true } as const;
const PRIVATE_REMOTE = { environment: 'customer-worker', localCredentialStorage: false } as const;
const MULTI_TENANT = { environment: 'saas', localCredentialStorage: false } as const;

const matrix: readonly Cell[] = [
  {
    name: 'installed home signs in with the plan',
    ...INSTALLED,
    connection: planConnection,
    capability: planCapability,
    expected: 'eligible',
  },
  {
    name: 'installed home, plan, scheduled work',
    ...INSTALLED,
    connection: planConnection,
    capability: planCapability,
    workload: 'scheduled',
    expected: 'eligible',
  },
  {
    name: 'private remote storage refuses the plan',
    reason: 'deployment',
    ...PRIVATE_REMOTE,
    connection: planConnection,
    capability: planCapability,
    expected: 'deployment',
  },
  {
    name: 'multi-tenant hosting refuses the plan',
    reason: 'deployment',
    ...MULTI_TENANT,
    connection: planConnection,
    capability: planCapability,
    expected: 'deployment',
  },
  {
    name: 'a host that confirms no environment refuses the plan',
    reason: 'deployment',
    environment: undefined,
    localCredentialStorage: true,
    connection: planConnection,
    capability: planCapability,
    expected: 'deployment',
  },
  {
    name: 'a permissive declaration cannot widen the plan past a home that cannot store it',
    reason: 'deployment',
    ...PRIVATE_REMOTE,
    connection: planConnection,
    capability: exampleCapability({
      provenance: 'permissive fixture',
      billing: ['plan'],
      modes: ['plan'],
    }),
    expected: 'deployment',
  },
  {
    name: 'installed home, key, direct, grant held',
    ...INSTALLED,
    connection: keyConnection,
    capability: keyCapability,
    grants: ['worker-key'],
    expected: 'eligible',
  },
  {
    name: 'granted customer Worker runs the key',
    ...PRIVATE_REMOTE,
    connection: keyConnection,
    capability: keyCapability,
    grants: ['worker-key'],
    expected: 'eligible',
  },
  {
    name: 'customer Worker without the flag',
    reason: 'missing-grant',
    ...PRIVATE_REMOTE,
    connection: keyConnection,
    capability: keyCapability,
    grants: [],
    expected: 'permission',
  },
  {
    name: 'customer Worker, unsupported scheduled workload',
    reason: 'workload-not-allowed',
    ...PRIVATE_REMOTE,
    connection: keyConnection,
    capability: keyCapability,
    grants: ['worker-key'],
    workload: 'scheduled',
    expected: 'workload',
  },
  {
    name: 'multi-tenant hosting is outside the key declaration',
    reason: 'deployment-not-supported',
    ...MULTI_TENANT,
    connection: keyConnection,
    capability: keyCapability,
    grants: ['worker-key'],
    expected: 'deployment',
  },
  {
    name: 'a disabled provider has no declaration',
    reason: 'missing-evidence',
    ...INSTALLED,
    connection: keyConnection,
    capability: null,
    grants: ['worker-key'],
    expected: 'unsupported',
  },
  {
    name: 'a declaration without provenance is no evidence',
    reason: 'missing-evidence',
    ...INSTALLED,
    connection: keyConnection,
    capability: { ...keyCapability, provenance: '' },
    grants: ['worker-key'],
    expected: 'unsupported',
  },
  {
    name: 'an unsupported subscription: plan billing not offered',
    reason: 'billing-not-supported',
    ...INSTALLED,
    connection: planConnection,
    capability: exampleCapability({
      provenance: 'key-only fixture',
      deployments: ['user-installation'],
      billing: ['api-key'],
      modes: ['api-key'],
    }),
    expected: 'billing',
  },
  {
    name: 'the installation restricts the key to unattended work',
    reason: 'restricted-by-installation',
    ...INSTALLED,
    connection: keyConnection,
    capability: { ...keyCapability, workloads: ['interactive', 'unattended'] },
    grants: ['worker-key'],
    restriction: { workloads: ['unattended'] },
    expected: 'permission',
  },
  {
    name: 'customer Worker, a harness a person started is interactive',
    ...PRIVATE_REMOTE,
    connection: keyConnection,
    capability: keyCapability,
    grants: ['worker-key'],
    workload: 'harness',
    expected: 'eligible',
  },
  {
    name: 'customer Worker, delegated work is unattended',
    reason: 'workload-not-allowed',
    ...PRIVATE_REMOTE,
    connection: keyConnection,
    capability: keyCapability,
    grants: ['worker-key'],
    workload: 'delegated',
    expected: 'workload',
  },
];

function harness(
  cell: Pick<Cell, 'environment' | 'localCredentialStorage' | 'connection'> & {
    capability: ProviderCapability | null;
    grants?: readonly string[];
    restriction?: ProviderRestriction;
  },
  store: CredentialStore = memoryStore(),
  options: Partial<
    Pick<
      Parameters<typeof createHostEligibility>[0],
      'spendingFailures' | 'ignoreReplaced' | 'rejections'
    >
  > = {},
) {
  const host = {
    capability: cell.capability,
    grants: [...(cell.grants ?? [])],
    restriction: cell.restriction ?? {},
    accountId: 'account-7' as string | undefined,
    revision: cell.connection.revision,
    reads: [] as string[],
    unreadable: false,
    gate: undefined as (() => Promise<void>) | undefined,
    grantsGate: undefined as (() => Promise<void>) | undefined,
  };
  const build = (): HostEligibility =>
    createHostEligibility({
      ...options,
      environment: cell.environment,
      localCredentialStorage: cell.localCredentialStorage,
      principal: PRINCIPAL,
      workspace: WORKSPACE,
      deployment: AUDIENCE,
      state: createCredentialEligibilityStore(store),
      connection: async (id) =>
        id === cell.connection.id
          ? {
              connection: { ...cell.connection, revision: host.revision },
              capability: host.capability,
              accountId: host.accountId,
            }
          : undefined,
      grants: async () => {
        await host.grantsGate?.();
        return [...host.grants];
      },
      restrictions: async () => ({ principal: {}, installation: host.restriction }),
      readCredential: async (reference) => {
        host.reads.push(reference);
        await host.gate?.();
        return `throwaway-credential-${reference}`;
      },
    });
  return { host, store, eligibility: build(), build };
}

async function evaluate(cell: Cell) {
  const { host, eligibility } = harness(cell);
  await eligibility.select(cell.connection.id);
  const workload = cell.workload ?? 'direct';
  const decision = await eligibility.decide(cell.connection.id, workload);
  const readsAfterDecision = host.reads.length;
  let providerCalls = 0;
  const gate = await callBound(eligibility, cell.connection.id, workload, async (credential) => {
    providerCalls += 1;
    return credential;
  });
  return { decision, gate, readsAfterDecision, providerCalls, reads: host.reads.length };
}

describe('the evaluated matrix', () => {
  const rows: string[] = [];
  for (const cell of matrix) {
    test(cell.name, async () => {
      // The select fails when the host holds no account or no declaration worth a selection only
      // for a missing connection; every cell here has one, so each reaches the gates.
      const result = await evaluate(cell);
      const verdict = result.decision.eligible ? 'eligible' : result.decision.explanation;
      rows.push(
        `${cell.name} | ${cell.environment ?? 'unconfirmed'} | ${cell.workload ?? 'direct'} | ${verdict} | gate ${result.gate.ok ? 'ran' : 'denied'} | provider calls ${result.providerCalls}`,
      );
      expect(verdict).toBe(cell.expected);
      // A denied cell names its exact reason, so two guards behind one explanation stay apart.
      expect(cell.expected === 'eligible' || cell.reason !== undefined).toBe(true);
      if (!result.decision.eligible && cell.reason !== undefined) {
        expect(result.decision.reason).toBe(cell.reason);
      }
      if (!result.gate.ok && cell.reason !== undefined)
        expect(result.gate.reason).toBe(cell.reason);
      // The list and the gate agree, and a refusal made no provider call.
      expect(result.gate.ok).toBe(result.decision.eligible);
      expect(result.providerCalls).toBe(result.decision.eligible ? 1 : 0);
      // Visibility reads nothing; a refusal read nothing either.
      expect(result.readsAfterDecision).toBe(0);
      expect(result.reads).toBe(result.decision.eligible ? 1 : 0);
      if (!result.gate.ok) expect(result.gate.explanation).toBe(cell.expected as SafeExplanation);
    });
  }
  test('every cell was evaluated', () => {
    expect(rows.length).toBe(matrix.length);
  });
});

describe('what the host confirms', () => {
  test('a claim of a local installation on a customer Worker is denied before any read', async () => {
    const { host, eligibility } = harness({
      ...PRIVATE_REMOTE,
      connection: keyConnection,
      capability: keyCapability,
      grants: ['worker-key'],
    });
    await eligibility.select('key');

    const decision = await eligibility.decide('key', 'direct', {
      environment: 'user-installation',
    });
    const gate = await eligibility.admit('key', 'direct', { environment: 'user-installation' });

    expect(decision).toMatchObject({ eligible: false, reason: 'environment-mismatch' });
    expect(gate).toMatchObject({ ok: false, explanation: 'deployment' });
    expect(host.reads).toEqual([]);
  });

  test('a claimed mode, billing source or workload the host does not confirm is denied', async () => {
    const { host, eligibility } = harness({
      ...INSTALLED,
      connection: keyConnection,
      capability: keyCapability,
      grants: ['worker-key'],
    });
    await eligibility.select('key');

    const mode = await eligibility.decide('key', 'direct', { mode: 'plan' });
    const billing = await eligibility.decide('key', 'direct', { billing: 'platform' });
    const workload = await eligibility.decide('key', 'direct', { workload: 'unattended' });

    expect(mode).toMatchObject({ eligible: false, reason: 'claim-mismatch' });
    expect(billing).toMatchObject({ eligible: false, reason: 'claim-mismatch' });
    expect(workload).toMatchObject({ eligible: false, reason: 'workload-mismatch' });
    expect(host.reads).toEqual([]);
  });

  test('no selection denies a connection that is otherwise eligible', async () => {
    const { host, eligibility } = harness({
      ...INSTALLED,
      connection: planConnection,
      capability: planCapability,
    });

    const decision = await eligibility.decide('plan', 'direct');

    expect(decision).toMatchObject({ eligible: false, explanation: 'selection' });
    expect(host.reads).toEqual([]);
  });

  test('a connection the host does not hold is unsupported and reads nothing', async () => {
    const { host, eligibility } = harness({
      ...INSTALLED,
      connection: planConnection,
      capability: planCapability,
    });

    expect(await eligibility.decide('unknown', 'direct')).toMatchObject({
      eligible: false,
      explanation: 'unsupported',
    });
    expect(host.reads).toEqual([]);
  });

  test('connecting is possible only where the declaration and the host allow it', async () => {
    const installed = harness({
      ...INSTALLED,
      connection: planConnection,
      capability: planCapability,
    });
    const remote = harness({
      ...PRIVATE_REMOTE,
      connection: planConnection,
      capability: planCapability,
    });
    const restricted = harness({
      ...INSTALLED,
      connection: planConnection,
      capability: planCapability,
      restriction: { deployments: ['customer-worker'] },
    });
    const disabled = harness({ ...INSTALLED, connection: planConnection, capability: null });

    expect(await installed.eligibility.canConnect('plan')).toBe(true);
    expect(await remote.eligibility.canConnect('plan')).toBe(false);
    expect(await restricted.eligibility.canConnect('plan')).toBe(false);
    expect(await disabled.eligibility.canConnect('plan')).toBe(false);
  });

  test('any one read that fails while a request is admitted denies it', async () => {
    let failed = 0;
    // The first read the admission makes fails, then the second, until it makes no more.
    for (let failing = 1; failing === failed + 1; failing += 1) {
      const inner = memoryStore();
      let reads: number | undefined;
      const store: CredentialStore = {
        ...inner,
        read: (key) => {
          if (reads === undefined || (reads += 1) !== failing) return inner.read(key);
          failed = failing;
          return Promise.reject(new Error('down'));
        },
      };
      const { eligibility } = harness(
        { ...INSTALLED, connection: planConnection, capability: planCapability },
        store,
      );
      await eligibility.select('plan');
      const bound = await eligibility.bind('plan', 'direct');
      if (!bound.ok) throw new Error('the plan did not bind');
      reads = 0;

      const admitted = await bound.admission.admit(bound.connection, bound.request);

      if (failed === failing) expect(admitted.ok, `read ${failing}`).toBe(false);
    }
    expect(failed).toBeGreaterThanOrEqual(2);
  });

  test('an unreadable record denies instead of admitting', async () => {
    const store = memoryStore();
    await store.write('eligibility-state', { version: 2 }, undefined);
    const { host, eligibility } = harness(
      { ...INSTALLED, connection: planConnection, capability: planCapability },
      store,
    );

    expect(await rejectionOf(eligibility.decide('plan', 'direct'))).toBeInstanceOf(Error);
    expect(host.reads).toEqual([]);
  });

  test('only a record of a newer version is refused as newer, and it is left as it is', async () => {
    const errorOf = async (record: unknown) => {
      const store = memoryStore();
      await store.write('eligibility-state', record, undefined);
      const before = await store.read('eligibility-state');
      const { eligibility } = harness(
        { ...INSTALLED, connection: planConnection, capability: planCapability },
        store,
      );
      const errors = [
        await rejectionOf(eligibility.decide('plan', 'direct')),
        await rejectionOf(eligibility.select('plan')),
      ];
      expect(await store.read('eligibility-state')).toEqual(before);
      return errors;
    };

    for (const error of await errorOf({ version: 2, selections: 'another shape' }))
      expect(error).toBeInstanceOf(NewerEligibilityRecordError);
    for (const version of [0, 1, 1.5, '2', null, Infinity])
      for (const error of await errorOf({ version })) {
        expect(error).toBeInstanceOf(Error);
        expect(error).not.toBeInstanceOf(NewerEligibilityRecordError);
      }
  });

  test('every malformed shape of the record denies, and the record that was written parses', async () => {
    const written = memoryStore();
    const seeded = harness(
      { ...INSTALLED, connection: planConnection, capability: planCapability },
      written,
    );
    await seeded.eligibility.select('plan');
    const record = await written.read('eligibility-state');
    const valid = record?.value as {
      version: number;
      generation: number;
      blocked: Record<string, number>;
      selections: Record<string, Record<string, unknown>>;
    };
    const selection = valid.selections['plan'] ?? {};
    const corrupt: Record<string, unknown> = {
      'a non-object record': 'eligibility',
      'a null record': null,
      'an array record': [],
      'a missing generation': { ...valid, generation: undefined },
      'a well-formed record of another version': { ...valid, version: 2 },
      'a negative generation': { ...valid, generation: -1 },
      'a fractional generation': { ...valid, generation: 1.5 },
      'a string generation': { ...valid, generation: '1' },
      'a blocked list': { ...valid, blocked: [] },
      'a missing blocked map': { ...valid, blocked: undefined },
      'a negative blocked entry': { ...valid, blocked: { 'plan-scope': -1 } },
      'a fractional blocked entry': { ...valid, blocked: { 'plan-scope': 0.5 } },
      'a string blocked entry': { ...valid, blocked: { 'plan-scope': '0' } },
      'a selections list': { ...valid, selections: [] },
      'a missing selections map': { ...valid, selections: undefined },
      'a selection that is not an object': { ...valid, selections: { plan: 'selected' } },
      'a selection without a generation': {
        ...valid,
        selections: { plan: { ...selection, generation: undefined } },
      },
    };
    for (const [name, record] of Object.entries(corrupt)) {
      const store = memoryStore();
      await store.write('eligibility-state', record, undefined);
      const { host, eligibility } = harness(
        { ...INSTALLED, connection: planConnection, capability: planCapability },
        store,
      );
      const error = await rejectionOf(eligibility.decide('plan', 'direct'));
      expect(error, name).toBeInstanceOf(Error);
      expect(host.reads, name).toEqual([]);
    }

    // The control: the record as written is readable, so each denial above is its corruption.
    const control = harness(
      { ...INSTALLED, connection: planConnection, capability: planCapability },
      written,
    );
    expect(await control.eligibility.decide('plan', 'direct')).toMatchObject({ eligible: true });
  });
});

describe('the environment the host confirms from what its home reports', () => {
  test('only one person’s machine held by one instance with a local credential store is a user installation, each flag alone deciding', async () => {
    const mine = { personalMachine: true, sharedBetweenInstances: false };
    expect(installationEnvironment(mine, true)).toBe('user-installation');
    expect(installationEnvironment(mine, false)).toBeUndefined();
    const denied = [
      { personalMachine: true, sharedBetweenInstances: true },
      { personalMachine: false, sharedBetweenInstances: false },
      { personalMachine: false, sharedBetweenInstances: true },
    ];
    for (const capabilities of denied) {
      const environment = installationEnvironment(capabilities, true);
      expect(environment).toBeUndefined();
      // The environment the host then confirms is none, which the policy refuses as deployment.
      const { eligibility } = harness(
        {
          ...INSTALLED,
          environment,
          connection: planConnection,
          capability: planCapability,
        },
        memoryStore(),
      );
      expect(await eligibility.decide('plan', 'direct')).toMatchObject({
        eligible: false,
        explanation: 'deployment',
      });
    }
  });
});

describe('the workload of a model call, from the host’s task registry', () => {
  const lookup = (kind: string | undefined) => async (runId: string) =>
    runId === 'unknown-run' ? undefined : { origin: kind === undefined ? null : { kind } };

  test('a recorded origin decides, an unknown run is unattended, no run is direct', async () => {
    expect(await workloadOfRun(lookup('schedule'))('run-1')).toBe('scheduled');
    expect(await workloadOfRun(lookup('agent'))('run-1')).toBe('delegated');
    expect(await workloadOfRun(lookup('chat'))('run-1')).toBe('direct');
    expect(await workloadOfRun(lookup('chat'))('unknown-run')).toBe('scheduled');
    expect(await workloadOfRun(lookup('schedule'))(undefined)).toBe('direct');
  });

  test('a lookup that fails is not guessed: it throws', async () => {
    const failing = workloadOfRun(async () => {
      throw new Error('the registry is down');
    });
    expect(await rejectionOf(failing('run-1'))).toMatchObject({ message: 'the registry is down' });
  });
});

describe('the workload of a run, from the origin the host recorded', () => {
  test('a person or the API is direct, an agent or goal child is delegated, and anything unattended or unreadable is scheduled', async () => {
    const of = async (kind: string | undefined) =>
      workloadOfRun(async () => ({ origin: kind === undefined ? null : { kind } }))('run-1');
    const direct = ['chat', 'person', 'api'];
    const delegated = ['agent', 'agent-run', 'goal', 'parent'];
    const scheduled = ['schedule', 'trigger', 'system', 'a-kind-from-a-newer-release', undefined];
    expect(await Promise.all(direct.map(of))).toEqual(direct.map(() => 'direct'));
    expect(await Promise.all(delegated.map(of))).toEqual(delegated.map(() => 'delegated'));
    expect(await Promise.all(scheduled.map(of))).toEqual(scheduled.map(() => 'scheduled'));
  });
});

describe('the durable record', () => {
  const installedPlan = { ...INSTALLED, connection: planConnection, capability: planCapability };

  test('a failure spends the selection in a new adapter over the same store, and only a newer selection re-arms it', async () => {
    const store = memoryStore();
    const first = harness(installedPlan, store);
    const spent = await first.eligibility.select('plan');
    const failed = await callBound(first.eligibility, 'plan', 'direct', async () => {
      throw new Error('upstream said something with sk-secret-0123456789');
    });
    expect(failed).toMatchObject({ ok: false, reason: 'provider-failure' });

    const second = harness(installedPlan, store);
    const afterFailure = await second.eligibility.decide('plan', 'direct');
    let providerCalls = 0;
    const retried = await callBound(second.eligibility, 'plan', 'direct', async () => {
      providerCalls += 1;
    });
    expect(afterFailure).toMatchObject({ eligible: false, reason: 'selection-blocked' });
    expect(retried).toMatchObject({ ok: false, explanation: 'selection' });
    expect(providerCalls).toBe(0);
    expect(second.host.reads).toEqual([]);

    const replacement = await second.eligibility.select('plan');
    expect(replacement.generation).toBeGreaterThan(spent.generation);
    expect(replacement.selectionId).not.toBe(spent.selectionId);
    expect(await harness(installedPlan, store).eligibility.decide('plan', 'direct')).toMatchObject({
      eligible: true,
    });
  });

  test('a host that names its spending codes records only those (COR-3257)', async () => {
    const store = memoryStore();
    const { eligibility } = harness(installedPlan, store, { spendingFailures: ['reauthorize'] });
    await eligibility.select('plan');
    for (const code of ['uncertain-completion', 'transient', 'quota-exhausted'] as const) {
      await callBound(eligibility, 'plan', 'direct', async () => {
        throw new ProviderFailure(code);
      });
    }
    expect(await eligibility.decide('plan', 'direct')).toMatchObject({ eligible: true });
    await callBound(eligibility, 'plan', 'direct', async () => {
      throw new ProviderFailure('reauthorize');
    });
    expect(await eligibility.decide('plan', 'direct')).toMatchObject({
      reason: 'selection-blocked',
    });
  });

  test('chatgptEligibility passes spendingFailures on', async () => {
    const plan = (spendingFailures?: readonly ProviderFailureCode[]) =>
      chatgptEligibility(
        {
          ...INSTALLED,
          principal: PRINCIPAL,
          workspace: WORKSPACE,
          deployment: AUDIENCE,
          state: createCredentialEligibilityStore(memoryStore()),
          ...(spendingFailures ? { spendingFailures } : {}),
        },
        {
          account: () => 'account-7',
          revision: () => 0,
          readCredential: async () => 'throwaway-credential',
        },
        'plan',
      );
    const fail = (eligibility: HostEligibility, code: ProviderFailureCode) =>
      callBound(eligibility, 'plan', 'direct', async () => {
        throw new ProviderFailure(code);
      });

    const named = plan(['reauthorize']);
    await named.select('plan');
    await fail(named, 'transient');
    expect(await named.decide('plan', 'direct')).toMatchObject({ eligible: true });
    await fail(named, 'reauthorize');
    expect(await named.decide('plan', 'direct')).toMatchObject({ reason: 'selection-blocked' });

    // Without the option every failure spends the selection, as before.
    const every = plan();
    await every.select('plan');
    await fail(every, 'transient');
    expect(await every.decide('plan', 'direct')).toMatchObject({ reason: 'selection-blocked' });
  });

  test('where codes are named, a failure of a replaced selection spends nothing (COR-3257)', async () => {
    const { eligibility } = harness(installedPlan, memoryStore(), {
      spendingFailures: ['reauthorize'],
    });
    await eligibility.select('plan');
    const running = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();

    const pending = callBound(eligibility, 'plan', 'direct', async () => {
      running.resolve();
      await release.promise;
      throw new ProviderFailure('reauthorize');
    });
    await running.promise;
    await eligibility.select('plan');
    release.resolve();
    await pending;

    // The rejection was of the credential that selection replaced.
    expect(await eligibility.decide('plan', 'direct')).toMatchObject({ eligible: true });
  });

  test('a host that ignores replaced selections still spends every code (COR-3257)', async () => {
    const { eligibility } = harness(installedPlan, memoryStore(), { ignoreReplaced: true });
    await eligibility.select('plan');
    const running = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const pending = callBound(eligibility, 'plan', 'direct', async () => {
      running.resolve();
      await release.promise;
      throw new ProviderFailure('transient');
    });
    await running.promise;
    await eligibility.select('plan');
    release.resolve();
    await pending;
    expect(await eligibility.decide('plan', 'direct')).toMatchObject({ eligible: true });

    await callBound(eligibility, 'plan', 'direct', async () => {
      throw new ProviderFailure('transient');
    });
    expect(await eligibility.decide('plan', 'direct')).toMatchObject({
      reason: 'selection-blocked',
    });
  });

  test('a rejection is also recorded apart, for a policy only a rejection stops (COR-3257)', async () => {
    const store = memoryStore();
    const every = harness(installedPlan, store, { rejections: { scope: 'rejected' } }).eligibility;
    const lenient = harness(installedPlan, store, {
      spendingFailures: ['reauthorize'],
      rejections: { scope: 'rejected', judged: true },
    }).eligibility;
    const fail = (eligibility: HostEligibility, code: ProviderFailureCode) =>
      callBound(eligibility, 'plan', 'direct', async () => {
        throw new ProviderFailure(code);
      });
    const eligible = async ({ decide }: HostEligibility) => {
      const decision = await decide('plan', 'direct');
      return decision.eligible;
    };
    const decisions = async () => [await eligible(every), await eligible(lenient)];

    await every.select('plan');
    await fail(every, 'transient');
    expect(await decisions()).toEqual([false, true]);

    // A rejection that follows, of a call admitted before, is still recorded apart.
    await every.select('plan');
    const running = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const late = callBound(every, 'plan', 'direct', async () => {
      running.resolve();
      await release.promise;
      throw new ProviderFailure('reauthorize');
    });
    await running.promise;
    await fail(every, 'transient');
    release.resolve();
    await late;
    expect(await decisions()).toEqual([false, false]);

    await every.select('plan');
    expect(await decisions()).toEqual([true, true]);
    await fail(lenient, 'reauthorize');
    expect(await decisions()).toEqual([false, false]);
  });

  test('a failure leaks no provider message into the decision', async () => {
    const { eligibility } = harness(installedPlan);
    await eligibility.select('plan');

    const failed = await callBound(eligibility, 'plan', 'direct', async () => {
      throw new Error('Bearer sk-secret-0123456789');
    });
    const next = await eligibility.decide('plan', 'direct');

    expect(JSON.stringify([next])).not.toContain('sk-secret');
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.explanation).toBe('unavailable');
  });

  test('two selections made at once receive different generations', async () => {
    const store = memoryStore();
    const one = harness(installedPlan, store);
    const two = harness(installedPlan, store);

    const [a, b] = await Promise.all([
      one.eligibility.select('plan'),
      two.eligibility.select('plan'),
    ]);

    expect(new Set([a.generation, b.generation]).size).toBe(2);
    expect(Math.max(a.generation, b.generation)).toBe(2);
  });

  test('a selection made while a call runs is spent by that call failing, and only a later one is admitted', async () => {
    const store = memoryStore();
    const { eligibility } = harness(installedPlan, store);
    await eligibility.select('plan');
    const running = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();

    const pending = callBound(eligibility, 'plan', 'direct', async () => {
      running.resolve();
      await release.promise;
      throw new Error('failed');
    });
    await running.promise;
    const during = await eligibility.select('plan');
    release.resolve();
    const failed = await pending;

    expect(failed).toMatchObject({ ok: false, reason: 'provider-failure' });
    expect(during.generation).toBe(2);
    // The failure spent the selection made while the call ran, not only the one it ran under.
    expect(await eligibility.decide('plan', 'direct')).toMatchObject({
      eligible: false,
      reason: 'selection-blocked',
    });
    const after = await eligibility.select('plan');
    expect(after.generation).toBe(3);
    expect(await eligibility.decide('plan', 'direct')).toMatchObject({ eligible: true });
  });

  test('a failure that cannot be recorded changes nothing and leaves the host to decide again', async () => {
    const store = memoryStore();
    const { eligibility } = harness(installedPlan, store);
    await eligibility.select('plan');
    const unwritable: CredentialStore = {
      ...store,
      write: async () => {
        throw new Error('the store is read-only');
      },
    };
    const failing = harness(installedPlan, unwritable);

    const failed = await callBound(failing.eligibility, 'plan', 'direct', async () => {
      throw new Error('failed');
    });

    expect(failed).toMatchObject({ ok: false, reason: 'provider-failure' });
    // Nothing was recorded, and nothing was invented in its place.
    expect(await eligibility.decide('plan', 'direct')).toMatchObject({ eligible: true });
  });
});

describe('removing an entitlement between discovery and dispatch', () => {
  const customerWorker = {
    ...PRIVATE_REMOTE,
    connection: keyConnection,
    capability: keyCapability,
    grants: ['worker-key'],
  };

  test('before the credential read: no read, no provider call, no other connection tried', async () => {
    const { host, eligibility } = harness(customerWorker);
    await eligibility.select('key');
    expect(await eligibility.decide('key', 'direct')).toMatchObject({ eligible: true });
    const lookupStarted = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let lookups = 0;
    host.grantsGate = async () => {
      lookups += 1;
      if (lookups === 2) {
        lookupStarted.resolve();
        await release.promise;
      }
    };
    let providerCalls = 0;

    const pending = callBound(eligibility, 'key', 'direct', async () => {
      providerCalls += 1;
    });
    await lookupStarted.promise;
    host.grants.length = 0;
    release.resolve();
    const outcome = await pending;

    expect(outcome).toMatchObject({ ok: false, explanation: 'permission' });
    expect(providerCalls).toBe(0);
    expect(host.reads).toEqual([]);
  });

  test('during the credential read: the credential is discarded and nothing runs', async () => {
    const { host, eligibility } = harness(customerWorker);
    await eligibility.select('key');
    const reading = Promise.withResolvers<void>();
    host.gate = () => reading.promise;
    let providerCalls = 0;

    const pending = callBound(eligibility, 'key', 'direct', async () => {
      providerCalls += 1;
    });
    await waitUntil(() => host.reads.length === 1, { message: 'the credential read to start' });
    host.grants.length = 0;
    reading.resolve();
    const outcome = await pending;

    expect(outcome).toMatchObject({ ok: false, explanation: 'permission' });
    expect(providerCalls).toBe(0);
    // Exactly one read happened (the one in flight); nothing moved to another credential.
    expect(host.reads).toEqual(['key-reference']);
  });

  test('a replaced account between discovery and dispatch denies the call', async () => {
    const { host, eligibility } = harness(customerWorker);
    await eligibility.select('key');
    const reading = Promise.withResolvers<void>();
    host.gate = () => reading.promise;
    let providerCalls = 0;

    const pending = callBound(eligibility, 'key', 'direct', async () => {
      providerCalls += 1;
    });
    await waitUntil(() => host.reads.length === 1, { message: 'the credential read to start' });
    host.accountId = 'account-8';
    reading.resolve();

    expect(await pending).toMatchObject({ ok: false, explanation: 'selection' });
    expect(providerCalls).toBe(0);
  });

  test('a credential change (a new revision) between discovery and dispatch denies the call', async () => {
    const { host, eligibility } = harness({
      ...INSTALLED,
      connection: planConnection,
      capability: planCapability,
    });
    await eligibility.select('plan');
    const reading = Promise.withResolvers<void>();
    host.gate = () => reading.promise;
    let providerCalls = 0;

    const pending = callBound(eligibility, 'plan', 'direct', async () => {
      providerCalls += 1;
    });
    await waitUntil(() => host.reads.length === 1, { message: 'the credential read to start' });
    host.revision += 1;
    reading.resolve();

    expect(await pending).toMatchObject({ ok: false, explanation: 'selection' });
    expect(providerCalls).toBe(0);
  });
});

describe('a connection whose identifier changed (COR-3248)', () => {
  const saved = {
    version: 1,
    generation: 3,
    blocked: {},
    selections: {
      'chatgpt-plan': {
        connectionId: 'chatgpt-plan',
        selectionId: 'chatgpt-plan:3',
        generation: 3,
        mode: 'plan' as const,
        billing: 'plan' as const,
        accountId: 'account-1',
      },
    },
  };

  test('reads the selection saved under the older identifier as the new one’s, and rewrites nothing on a read', async () => {
    const values = new Map<string, unknown>([['eligibility-state', saved]]);
    let writes = 0;
    const store = createCredentialEligibilityStore(
      {
        read: async (key) =>
          values.has(key) ? { value: values.get(key), revision: 'r1' } : undefined,
        write: async () => {
          writes += 1;
          return { ok: true, revision: 'r2' };
        },
      },
      { renamed: { 'chatgpt-plan': 'connection-new' } },
    );

    const { state } = await store.read();

    expect([...state.selections.keys()]).toEqual(['connection-new']);
    expect(state.selections.get('connection-new')).toMatchObject({
      connectionId: 'connection-new',
      selectionId: 'connection-new:3',
      accountId: 'account-1',
    });
    expect(writes).toBe(0);
    expect(values.get('eligibility-state')).toBe(saved);
  });

  test('keeps a selection already saved under the new identifier', async () => {
    const current = {
      ...saved.selections['chatgpt-plan'],
      connectionId: 'connection-new',
    };
    const store = createCredentialEligibilityStore(
      {
        read: async () => ({
          value: {
            ...saved,
            selections: { ...saved.selections, 'connection-new': current },
          },
          revision: 'r1',
        }),
        write: async () => ({ ok: true, revision: 'r2' }),
      },
      { renamed: { 'chatgpt-plan': 'connection-new' } },
    );

    const { state } = await store.read();

    expect(state.selections.get('connection-new')).toEqual(current);
  });
});

describe('a connection used for a member (COR-3235)', () => {
  const setup = async () => {
    const built = harness({
      ...INSTALLED,
      connection: planConnection,
      capability: planCapability,
    });
    await built.eligibility.select(planConnection.id);
    const member = { allowed: true };
    const bind = async () => {
      const bound = await built.eligibility.bind(
        planConnection.id,
        'direct',
        async () => member.allowed,
      );
      if (!bound.ok) throw new Error(bound.reason);
      return bound;
    };
    const stillEligible = async () => {
      const decision = await built.eligibility.decide(planConnection.id, 'direct');
      return decision.eligible;
    };
    return { ...built, member, bind, stillEligible };
  };

  test('a member who may not use it is refused before any credential read, and spends nothing', async () => {
    const { host, member, bind, stillEligible } = await setup();
    member.allowed = false;
    const bound = await bind();
    let sent = 0;
    const result = await bound.admission.dispatch(bound.connection, bound.request, async () => {
      sent += 1;
    });
    expect(result).toMatchObject({ ok: false, record: { outcome: 'denied' } });
    expect(await bound.admission.admit(bound.connection, bound.request)).toMatchObject({
      ok: false,
    });
    expect(sent).toBe(0);
    expect(host.reads).toEqual([]);
    expect(await stillEligible()).toBe(true);
  });

  test('a membership the host cannot check is refused', async () => {
    const { host, eligibility } = await setup();
    const bound = await eligibility.bind(planConnection.id, 'direct', async () => {
      throw new Error('the directory is down');
    });
    if (!bound.ok) throw new Error(bound.reason);
    expect(await bound.admission.admit(bound.connection, bound.request)).toMatchObject({
      ok: false,
    });
    expect(host.reads).toEqual([]);
  });

  test('a grant that ends while the credential is read sends nothing', async () => {
    const { host, member, bind } = await setup();
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    host.gate = async () => {
      reading.resolve();
      await release.promise;
    };
    const bound = await bind();
    const admitting = bound.admission.admit(bound.connection, bound.request);
    await reading.promise;
    member.allowed = false;
    release.resolve();
    expect(await admitting).toMatchObject({ ok: false });
  });

  test('a grant that ends during the last judgement, after its own read, sends nothing and spends nothing', async () => {
    const { host, member, bind, stillEligible } = await setup();
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let judgements = 0;
    host.grantsGate = async () => {
      judgements += 1;
      // The third policy read is the judgement made after the resolver returned the credential.
      if (judgements !== 3) return;
      held.resolve();
      await release.promise;
    };
    const bound = await bind();
    const admitting = bound.admission.admit(bound.connection, bound.request);
    await held.promise;
    member.allowed = false;
    release.resolve();
    expect(await admitting).toMatchObject({ ok: false, record: { reason: 'not-granted' } });
    host.grantsGate = undefined;
    expect(await stillEligible()).toBe(true);
  });

  test.each(['a changed credential', 'another selection'] as const)(
    'sends nothing admitted before %s during the last permission check, and spends nothing',
    async (change) => {
      const built = await setup();
      const held = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let checks = 0;
      let last = 0;
      const bound = await built.eligibility.bind(planConnection.id, 'direct', async () => {
        checks += 1;
        if (checks === last) {
          held.resolve();
          await release.promise;
        }
        return true;
      });
      if (!bound.ok) throw new Error(bound.reason);
      // Count one admission's checks, then hold the last of the next.
      expect(await bound.admission.admit(bound.connection, bound.request)).toMatchObject({
        ok: true,
      });
      last = checks * 2;

      const admitting = bound.admission.admit(bound.connection, bound.request);
      await held.promise;
      // A sign-out and a new sign-in change both; each is compared on its own.
      if (change === 'a changed credential') built.host.revision += 2;
      else await built.eligibility.select(planConnection.id);
      release.resolve();

      const reason = change === 'a changed credential' ? 'stale' : 'selection';
      const answered = await admitting;
      expect(answered).toMatchObject({ ok: false });
      expect(answered.record.reason).toContain(reason);
      expect(answered).not.toHaveProperty('handle');
      // The new sign-in is not marked as failed.
      expect(await built.stillEligible()).toBe(true);
    },
  );

  test('a refusal inside a running call does not spend the owner’s selection', async () => {
    const { member, bind, stillEligible } = await setup();
    const bound = await bind();
    const result = await bound.admission.dispatch(bound.connection, bound.request, async () => {
      member.allowed = false;
      const admitted = await bound.admission.admit(bound.connection, bound.request);
      if (!admitted.ok) throw new Error('refused at the send');
    });
    expect(result).toMatchObject({ ok: false, record: { outcome: 'failed' } });
    expect(await stillEligible()).toBe(true);
  });
});
