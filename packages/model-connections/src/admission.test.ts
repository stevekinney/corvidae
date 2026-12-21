import { describe, expect, it } from 'bun:test';
import {
  createProviderAdmission,
  parseProviderCapability,
  ProviderFailure,
  type AdmissionReason,
  type AdmissionRequest,
  type AdmissionResult,
  type AdmissionSnapshot,
  type FailureRecorder,
  type ModelConnection,
  type ProviderCapability,
} from './index.ts';
import {
  createCountingCredentialReader,
  createFakeAdmissionAuthority,
  createFakeAuthority,
  createFakeFailureRecorder,
  exampleAdmissionRequest,
  exampleAdmissionSnapshot,
  exampleCapability,
  exampleConnection,
  exampleSelection,
} from './testing.ts';

const secret = 'sk-test-throwaway-0123456789';

const keyConnection = exampleConnection({
  id: 'key',
  auth: 'api-key',
  billing: 'api-key',
  reference: 'vault/key',
});
const planConnection = exampleConnection({
  id: 'plan',
  auth: 'plan',
  billing: 'plan',
  reference: 'vault/plan',
});

interface SetupOptions {
  readonly snapshots?: Readonly<Record<string, Partial<AdmissionSnapshot>>>;
  /** Runs inside every admission lookup before the snapshot is read; `call` counts from 1. */
  readonly beforePolicyLookup?: (call: number) => Promise<void> | void;
  /** Runs after the credential read starts and before it returns. */
  readonly duringRead?: () => Promise<void> | void;
  /** The host's failure record; share one across setups to model a host that outlives an object. */
  readonly host?: ReturnType<typeof createFakeFailureRecorder>;
  /** Replaces the recorder admission reports failures to. */
  readonly failures?: FailureRecorder;
}

function setup(connections: readonly ModelConnection[], options: SetupOptions = {}) {
  const authority = createFakeAuthority(
    Object.fromEntries(
      connections.map((connection) => [
        connection.id,
        { memberOfWorkspace: true, grantedOrganizations: [], connection },
      ]),
    ),
  );
  const policy = createFakeAdmissionAuthority(
    Object.fromEntries(
      connections.map((connection) => [
        connection.id,
        exampleAdmissionSnapshot(connection, options.snapshots?.[connection.id]),
      ]),
    ),
  );
  const credentials = createCountingCredentialReader(
    Object.fromEntries(connections.map((connection) => [connection.reference ?? '', secret])),
  );
  const host = options.host ?? createFakeFailureRecorder();
  let policyCalls = 0;
  /** A fresh admission object over the same host, authority and credential store. */
  const create = () =>
    createProviderAdmission({
      authority: authority.port,
      admission: {
        lookup: async (request, connectionId) => {
          policyCalls += 1;
          await options.beforePolicyLookup?.(policyCalls);
          const snapshot = await policy.port.lookup(request, connectionId);
          if (snapshot === null) return null;
          return {
            ...snapshot,
            blockedThroughGeneration: Math.max(
              snapshot.blockedThroughGeneration,
              host.blockedThrough(request.principal, request.workspace),
            ),
          };
        },
      },
      failures: options.failures ?? host.recorder,
      readCredential: async (reference) => {
        const value = await credentials.readCredential(reference);
        await options.duringRead?.();
        return value;
      },
    });
  return { authority, policy, credentials, host, create, admission: create() };
}

const noFailures: FailureRecorder = { recordFailure: async () => {} };

function asDenied(result: AdmissionResult, reason: AdmissionReason, connection: ModelConnection) {
  expect(result.ok).toBe(false);
  expect(result.record).toMatchObject({
    outcome: 'denied',
    reason,
    connectionId: connection.id,
    mode: connection.auth,
    billing: connection.billing,
  });
  expect(JSON.stringify(result)).not.toContain(secret);
}

describe('eligibility is judged before any credential read (AC1)', () => {
  const rows: Array<
    [string, Partial<AdmissionSnapshot>, Partial<AdmissionRequest>, AdmissionReason]
  > = [
    ['a missing provider declaration', { capability: null }, {}, 'missing-evidence'],
    [
      'a declaration with no provenance',
      { capability: exampleCapability({ provenance: '' }) },
      {},
      'missing-evidence',
    ],
    ['no explicit selection', { selection: null }, {}, 'missing-selection'],
    [
      'a different selection identifier',
      {},
      { selectionId: 'selection-other' },
      'selection-mismatch',
    ],
    [
      'a selection for another connection with the same mode and billing',
      { selection: exampleSelection(keyConnection, { connectionId: 'other-connection' }) },
      {},
      'selection-mismatch',
    ],
    [
      'a selection for another billing source',
      { selection: exampleSelection(keyConnection, { billing: 'plan', mode: 'plan' }) },
      {},
      'selection-mismatch',
    ],
    ['a claimed billing source that differs', {}, { billing: 'plan' }, 'claim-mismatch'],
    ['a claimed mode that differs', {}, { mode: 'plan' }, 'claim-mismatch'],
    ['a replaced account', { accountId: 'account-2' }, {}, 'account-changed'],
    ['a wildcard scope', { grants: ['*'] }, {}, 'invalid-scope'],
    ['an empty scope', { grants: [''] }, {}, 'invalid-scope'],
    [
      'a missing required grant',
      { capability: exampleCapability({ grants: ['model:invoke'] }), grants: ['model:other'] },
      {},
      'missing-grant',
    ],
    [
      'unattended work a provider disallows',
      {
        capability: exampleCapability({ workloads: ['interactive'] }),
        workload: 'unattended',
      },
      { workload: 'unattended' },
      'workload-not-allowed',
    ],
    [
      'unattended work an installation disallows',
      { installationRestriction: { workloads: ['interactive'] }, workload: 'unattended' },
      { workload: 'unattended' },
      'restricted-by-installation',
    ],
    [
      'unattended work a principal disallows',
      { principalRestriction: { workloads: ['interactive'] }, workload: 'unattended' },
      { workload: 'unattended' },
      'restricted-by-principal',
    ],
    [
      'an interactive claim for unattended work the host confirms',
      { workload: 'unattended' },
      { workload: 'interactive' },
      'workload-mismatch',
    ],
    [
      'an unattended claim for interactive work the host confirms',
      { workload: 'interactive' },
      { workload: 'unattended' },
      'workload-mismatch',
    ],
    [
      'a selection numbered after the host generation',
      { selection: exampleSelection(keyConnection, { generation: 5 }), generation: 1 },
      {},
      'selection-mismatch',
    ],
    [
      'a Worker claiming to be SaaS',
      { environment: 'customer-worker' },
      { environment: 'saas' },
      'environment-mismatch',
    ],
    [
      'a SaaS deployment claiming to be a user installation',
      { environment: 'saas' },
      { environment: 'user-installation' },
      'environment-mismatch',
    ],
    [
      'a Worker on a provider that is not offered to Workers',
      {
        environment: 'customer-worker',
        capability: exampleCapability({ deployments: ['user-installation'] }),
      },
      { environment: 'customer-worker' },
      'deployment-not-supported',
    ],
    [
      'a billing source the provider does not offer',
      { capability: exampleCapability({ billing: ['plan'] }) },
      {},
      'billing-not-supported',
    ],
    [
      'a mode the provider does not offer',
      { capability: exampleCapability({ modes: ['plan'] }) },
      {},
      'mode-not-supported',
    ],
    [
      'an installation restriction that widens the provider on workloads',
      {
        capability: exampleCapability({ workloads: ['interactive'] }),
        installationRestriction: { workloads: ['interactive', 'unattended'] },
      },
      {},
      'restriction-widened',
    ],
    [
      'a principal restriction that widens the provider on deployments',
      {
        capability: exampleCapability({ deployments: ['user-installation'] }),
        principalRestriction: { deployments: ['user-installation', 'saas'] },
      },
      {},
      'restriction-widened',
    ],
    [
      'an installation restriction that widens the provider on billing',
      {
        capability: exampleCapability({ billing: ['api-key'] }),
        installationRestriction: { billing: ['api-key', 'platform'] },
      },
      {},
      'restriction-widened',
    ],
    [
      'an installation restriction that widens the provider on modes',
      {
        capability: exampleCapability({ modes: ['api-key'] }),
        installationRestriction: { modes: ['api-key', 'plan'] },
      },
      {},
      'restriction-widened',
    ],
  ];

  for (const [name, snapshot, request, reason] of rows) {
    it(`denies ${name} with zero credential reads`, async () => {
      const { admission, credentials } = setup([keyConnection, planConnection], {
        snapshots: { key: snapshot },
      });
      const result = await admission.admit(
        keyConnection,
        exampleAdmissionRequest(keyConnection, request),
      );
      asDenied(result, reason, keyConnection);
      expect(credentials.reads).toEqual([]);
    });
  }

  it('denies a connection the host holds no policy for', async () => {
    const { admission, credentials, policy } = setup([keyConnection]);
    policy.set('key', null);
    const result = await admission.admit(keyConnection, exampleAdmissionRequest(keyConnection));
    asDenied(result, 'missing-evidence', keyConnection);
    expect(credentials.reads).toEqual([]);
  });

  it('passes the resolver refusals through with zero reads', async () => {
    const { admission, credentials, authority } = setup([keyConnection]);
    authority.set('key', {
      memberOfWorkspace: false,
      grantedOrganizations: [],
      connection: keyConnection,
    });
    const refused = await admission.admit(keyConnection, exampleAdmissionRequest(keyConnection));
    expect(refused.ok).toBe(false);
    expect(refused.record.reason).toBe('not-a-member');
    expect(credentials.reads).toEqual([]);
    const unknown = await admission.admit(
      exampleConnection({ id: 'unknown' }),
      exampleAdmissionRequest(exampleConnection({ id: 'unknown' })),
    );
    expect(unknown.record).toMatchObject({
      reason: 'unknown-connection',
      mode: null,
      billing: null,
    });
  });

  it('fails closed, without leaking, when either authority throws', async () => {
    const authority = createFakeAuthority({
      key: { memberOfWorkspace: true, grantedOrganizations: [], connection: keyConnection },
    });
    const credentials = createCountingCredentialReader({ 'vault/key': secret });
    const throwing = createProviderAdmission({
      authority: authority.port,
      admission: {
        lookup: async () => {
          throw new Error(`policy store failed for ${secret}`);
        },
      },
      failures: noFailures,
      readCredential: credentials.readCredential,
    });
    const result = await throwing.admit(keyConnection, exampleAdmissionRequest(keyConnection));
    expect(result.record.reason).toBe('authority-unavailable');
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(credentials.reads).toEqual([]);
  });

  it('copies the request before its first await', async () => {
    const { admission } = setup([keyConnection]);
    const request = { ...exampleAdmissionRequest(keyConnection) };
    const pending = admission.admit(keyConnection, request);
    (request as { selectionId: string }).selectionId = 'selection-other';
    (request as { workload: string }).workload = 'unattended';
    const result = await pending;
    expect(result.ok).toBe(true);
    expect(result.record.selectionId).toBe('selection-key');
    expect(result.record.workload).toBe('interactive');
  });
});

describe('supported combinations of environment, workload and provider (AC1)', () => {
  const localOnly: ProviderCapability = exampleCapability({
    provider: 'local-only',
    deployments: ['user-installation'],
    workloads: ['interactive'],
    billing: ['plan'],
    modes: ['plan'],
  });
  const conditional: ProviderCapability = exampleCapability({
    provider: 'conditional',
    deployments: ['user-installation', 'customer-worker'],
    workloads: ['interactive', 'unattended'],
    grants: ['unattended:approved'],
  });
  const apiSupported: ProviderCapability = exampleCapability({ provider: 'api-supported' });

  const rows: Array<
    [
      string,
      ProviderCapability,
      AdmissionRequest['environment'],
      AdmissionRequest['workload'],
      string[],
      AdmissionReason | 'admitted',
    ]
  > = [
    [
      'local-only on a user installation',
      localOnly,
      'user-installation',
      'interactive',
      [],
      'billing-not-supported',
    ],
    [
      'conditional on a user installation with the grant',
      conditional,
      'user-installation',
      'unattended',
      ['unattended:approved'],
      'admitted',
    ],
    [
      'conditional on a user installation without the grant',
      conditional,
      'user-installation',
      'unattended',
      [],
      'missing-grant',
    ],
    [
      'conditional in a customer Worker with the grant',
      conditional,
      'customer-worker',
      'unattended',
      ['unattended:approved'],
      'admitted',
    ],
    [
      'conditional in SaaS',
      conditional,
      'saas',
      'interactive',
      ['unattended:approved'],
      'deployment-not-supported',
    ],
    [
      'api-supported on a user installation',
      apiSupported,
      'user-installation',
      'interactive',
      [],
      'admitted',
    ],
    [
      'api-supported in a customer Worker, unattended',
      apiSupported,
      'customer-worker',
      'unattended',
      [],
      'admitted',
    ],
    ['api-supported in SaaS, unattended', apiSupported, 'saas', 'unattended', [], 'admitted'],
  ];

  for (const [name, capability, environment, workload, grants, expected] of rows) {
    it(`${expected === 'admitted' ? 'admits' : 'denies'} ${name}`, async () => {
      const { admission, credentials } = setup([keyConnection], {
        snapshots: { key: { capability, environment, grants, workload } },
      });
      const result = await admission.admit(
        keyConnection,
        exampleAdmissionRequest(keyConnection, { environment, workload }),
      );
      expect(result.record.reason).toBe(expected);
      expect(result.ok).toBe(expected === 'admitted');
      expect(credentials.reads).toEqual(expected === 'admitted' ? ['vault/key'] : []);
    });
  }

  it('returns a record for a parsed capability whose grants is an own undefined', async () => {
    const parsed = parseProviderCapability({ ...exampleCapability(), grants: undefined });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const { admission } = setup([keyConnection], {
      snapshots: { key: { capability: parsed.value } },
    });
    const result = await admission.admit(keyConnection, exampleAdmissionRequest(keyConnection));
    expect(result.record).toMatchObject({ outcome: 'admitted', reason: 'admitted' });
  });

  it('returns a record for a parsed capability whose grants is only inherited', async () => {
    const input = Object.create({ grants: 'not-a-list' }) as Record<string, unknown>;
    for (const [key, value] of Object.entries(exampleCapability())) {
      if (key !== 'grants') input[key] = value;
    }
    const parsed = parseProviderCapability(input);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const { admission } = setup([keyConnection], {
      snapshots: { key: { capability: parsed.value } },
    });
    const result = await admission.admit(keyConnection, exampleAdmissionRequest(keyConnection));
    expect(result.record).toMatchObject({ outcome: 'admitted', reason: 'admitted' });
  });

  it('admits a local-only plan connection on a user installation', async () => {
    const { admission } = setup([planConnection], {
      snapshots: { plan: { capability: localOnly } },
    });
    const result = await admission.admit(planConnection, exampleAdmissionRequest(planConnection));
    expect(result.ok).toBe(true);
    expect(result.record).toMatchObject({ outcome: 'admitted', mode: 'plan', billing: 'plan' });
  });
});

describe('the workload is host-confirmed (AC1)', () => {
  it('denies an interactive claim over an unattended snapshot with zero reads', async () => {
    const { admission, credentials } = setup([keyConnection], {
      snapshots: { key: { workload: 'unattended' } },
    });
    const result = await admission.admit(
      keyConnection,
      exampleAdmissionRequest(keyConnection, { workload: 'interactive' }),
    );
    asDenied(result, 'workload-mismatch', keyConnection);
    expect(result.record.workload).toBe('unattended');
    expect(credentials.reads).toEqual([]);
  });

  it('records the confirmed environment for a Worker that claims to be SaaS', async () => {
    const { admission } = setup([keyConnection], {
      snapshots: { key: { environment: 'customer-worker' } },
    });
    const result = await admission.admit(
      keyConnection,
      exampleAdmissionRequest(keyConnection, { environment: 'saas' }),
    );
    asDenied(result, 'environment-mismatch', keyConnection);
    expect(result.record.environment).toBe('customer-worker');
  });

  it('records the confirmed workload and environment on admission', async () => {
    const { admission } = setup([keyConnection], {
      snapshots: { key: { workload: 'unattended' } },
    });
    const result = await admission.admit(
      keyConnection,
      exampleAdmissionRequest(keyConnection, { workload: 'unattended' }),
    );
    expect(result.record).toMatchObject({ outcome: 'admitted', workload: 'unattended' });
  });

  it('denies when the host moves the workload while the credential is being read', async () => {
    let change = () => {};
    const { admission, policy } = setup([keyConnection], { duringRead: () => change() });
    change = () =>
      policy.set('key', exampleAdmissionSnapshot(keyConnection, { workload: 'unattended' }));
    asDenied(
      await admission.admit(keyConnection, exampleAdmissionRequest(keyConnection)),
      'workload-mismatch',
      keyConnection,
    );
  });
});

describe('a failed call never reaches another billing source (AC2)', () => {
  const failures: Array<[string, () => unknown, string]> = [
    ['a rejected token', () => new ProviderFailure('reauthorize'), 'reauthorize'],
    ['a sign-out', () => ({ code: 'reauthorize' }), 'reauthorize'],
    ['quota exhaustion', () => new ProviderFailure('quota-exhausted'), 'quota-exhausted'],
    ['a permission change', () => new ProviderFailure('operation-denied'), 'operation-denied'],
    [
      'an uncertain completion',
      () => new Error(`socket closed for ${secret}`),
      'uncertain-completion',
    ],
    ['a changed account', () => ({ code: 'account-changed' }), 'account-changed'],
    [
      'an unavailable runtime',
      () => new ProviderFailure('runtime-unavailable'),
      'runtime-unavailable',
    ],
    ['a transient error', () => new ProviderFailure('transient'), 'transient'],
  ];

  for (const [name, thrown, code] of failures) {
    it(`blocks the failed selection after ${name} and spends nothing on the alternative`, async () => {
      const { admission, credentials } = setup([planConnection, keyConnection]);
      const calls = { plan: 0, key: 0 };

      const failed = await admission.dispatch(
        planConnection,
        exampleAdmissionRequest(planConnection),
        async () => {
          calls.plan += 1;
          throw thrown();
        },
      );
      expect(failed.ok).toBe(false);
      expect(failed.record).toMatchObject({
        outcome: 'failed',
        reason: 'provider-failure',
        failure: code,
        mode: 'plan',
        billing: 'plan',
      });
      expect(JSON.stringify(failed)).not.toContain(secret);

      // The same authorization cannot run again.
      const retried = await admission.dispatch(
        planConnection,
        exampleAdmissionRequest(planConnection),
        async () => {
          calls.plan += 1;
        },
      );
      expect(retried.record.reason).toBe('selection-blocked');

      // A host that falls back to the key with the plan's authorization is refused.
      const fallback = await admission.dispatch(
        keyConnection,
        exampleAdmissionRequest(keyConnection, { selectionId: 'selection-plan' }),
        async () => {
          calls.key += 1;
        },
      );
      expect(fallback.record.reason).toBe('selection-mismatch');

      // The key's own selection, made before the failure, is spent too.
      const preExisting = await admission.dispatch(
        keyConnection,
        exampleAdmissionRequest(keyConnection),
        async () => {
          calls.key += 1;
        },
      );
      expect(preExisting.record).toMatchObject({
        outcome: 'denied',
        reason: 'selection-blocked',
        mode: 'api-key',
        billing: 'api-key',
      });

      expect(calls).toEqual({ plan: 1, key: 0 });
      expect(credentials.reads).toEqual(['vault/plan']);
    });
  }

  it('reports the failure to the host with its own provenance before returning it', async () => {
    // Plan selection 1, host generation 2 when admitted, host generation 3 when it fails.
    const { admission, host } = setup([planConnection], {
      snapshots: { plan: { generation: 2 } },
    });
    await admission.dispatch(planConnection, exampleAdmissionRequest(planConnection), async () => {
      host.advance(3);
      throw new ProviderFailure('quota-exhausted');
    });
    expect(host.reports).toEqual([
      {
        principal: 'user-1',
        workspace: 'workspace-1',
        selectionId: 'selection-plan',
        selectionGeneration: 1,
        observedGeneration: 2,
        code: 'quota-exhausted',
      },
    ]);
    expect(host.blockedThrough('user-1', 'workspace-1')).toBe(3);
  });

  it('refuses a key selection the host recorded while the plan call was running', async () => {
    const { admission, host, policy, credentials } = setup([planConnection, keyConnection]);
    const calls = { plan: 0, key: 0 };
    const midRun = exampleSelection(keyConnection, {
      selectionId: 'selection-key-mid',
      generation: 2,
    });
    let heldRun: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      heldRun = resolve;
    });
    let running: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      running = resolve;
    });
    const plan = admission.dispatch(
      planConnection,
      exampleAdmissionRequest(planConnection),
      async () => {
        calls.plan += 1;
        running();
        await held;
        throw new ProviderFailure('quota-exhausted');
      },
    );
    await started;
    // The host records the key selection (generation 2) while the plan call is still running.
    host.advance(2);
    policy.set(
      'key',
      exampleAdmissionSnapshot(keyConnection, { selection: midRun, generation: 2 }),
    );
    heldRun();
    const failed = await plan;
    expect(failed.record.outcome).toBe('failed');

    const refused = await admission.dispatch(
      keyConnection,
      exampleAdmissionRequest(keyConnection, { selectionId: 'selection-key-mid' }),
      async () => {
        calls.key += 1;
      },
    );
    expect(refused.record.reason).toBe('selection-blocked');
    expect(calls).toEqual({ plan: 1, key: 0 });
    expect(credentials.reads).toEqual(['vault/plan']);

    // A selection the host numbers after the failure was recorded is admitted.
    host.advance(3);
    policy.set(
      'key',
      exampleAdmissionSnapshot(keyConnection, {
        selection: exampleSelection(keyConnection, {
          selectionId: 'selection-key-after',
          generation: 3,
        }),
        generation: 3,
      }),
    );
    const after = await admission.dispatch(
      keyConnection,
      exampleAdmissionRequest(keyConnection, { selectionId: 'selection-key-after' }),
      async () => {
        calls.key += 1;
      },
    );
    expect(after.ok).toBe(true);
    expect(calls).toEqual({ plan: 1, key: 1 });
  });

  it('refuses the key pre-existing selection on a NEW admission object after a plan failure', async () => {
    const { create, credentials } = setup([planConnection, keyConnection]);
    const calls = { plan: 0, key: 0 };
    await create().dispatch(planConnection, exampleAdmissionRequest(planConnection), async () => {
      calls.plan += 1;
      throw new ProviderFailure('quota-exhausted');
    });
    const result = await create().dispatch(
      keyConnection,
      exampleAdmissionRequest(keyConnection),
      async () => {
        calls.key += 1;
      },
    );
    expect(result.record).toMatchObject({ outcome: 'denied', reason: 'selection-blocked' });
    expect(calls).toEqual({ plan: 1, key: 0 });
    expect(credentials.reads).toEqual(['vault/plan']);
  });

  it('admits a selection above the blocked generation on the same and on a new object', async () => {
    const { admission, create, policy, credentials } = setup([planConnection, keyConnection]);
    await admission.dispatch(planConnection, exampleAdmissionRequest(planConnection), async () => {
      throw new ProviderFailure('reauthorize');
    });
    policy.set(
      'key',
      exampleAdmissionSnapshot(keyConnection, {
        selection: exampleSelection(keyConnection, {
          selectionId: 'selection-key-2',
          generation: 2,
        }),
        generation: 2,
      }),
    );
    const request = exampleAdmissionRequest(keyConnection, { selectionId: 'selection-key-2' });
    const sameObject = await admission.admit(keyConnection, request);
    const newObject = await create().admit(keyConnection, request);
    expect(sameObject.ok).toBe(true);
    expect(newObject.ok).toBe(true);
    expect(credentials.reads).toEqual(['vault/plan', 'vault/key', 'vault/key']);
  });

  it('returns the original failure and does not lock out when the host cannot record it', async () => {
    const { admission, policy, credentials } = setup([planConnection, keyConnection], {
      failures: {
        recordFailure: async () => {
          throw new Error(`host store failed for ${secret}`);
        },
      },
    });
    const failed = await admission.dispatch(
      planConnection,
      exampleAdmissionRequest(planConnection),
      async () => {
        throw new ProviderFailure('quota-exhausted');
      },
    );
    expect(failed.record).toMatchObject({
      outcome: 'failed',
      reason: 'provider-failure',
      failure: 'quota-exhausted',
    });
    expect(JSON.stringify(failed)).not.toContain(secret);
    // Nothing is retained: the next admission is decided by the host's fresh snapshot.
    policy.set(
      'key',
      exampleAdmissionSnapshot(keyConnection, {
        selection: exampleSelection(keyConnection, {
          selectionId: 'selection-key-2',
          generation: 2,
        }),
        generation: 2,
      }),
    );
    const next = await admission.dispatch(
      keyConnection,
      exampleAdmissionRequest(keyConnection, { selectionId: 'selection-key-2' }),
      async () => 'ok',
    );
    expect(next.ok).toBe(true);
    expect(credentials.reads).toEqual(['vault/plan', 'vault/key']);
  });

  it('denies a selection whose generation equals the blocked generation and admits the next', async () => {
    const equal = setup([keyConnection], { snapshots: { key: { blockedThroughGeneration: 1 } } });
    asDenied(
      await equal.admission.admit(keyConnection, exampleAdmissionRequest(keyConnection)),
      'selection-blocked',
      keyConnection,
    );
    expect(equal.credentials.reads).toEqual([]);
    const above = setup([keyConnection], {
      snapshots: {
        key: {
          blockedThroughGeneration: 1,
          generation: 2,
          selection: exampleSelection(keyConnection, { generation: 2 }),
        },
      },
    });
    const admitted = await above.admission.admit(
      keyConnection,
      exampleAdmissionRequest(keyConnection),
    );
    expect(admitted.ok).toBe(true);
  });

  it('keeps no failure record of its own when the host has none', async () => {
    const { admission } = setup([keyConnection], { failures: noFailures });
    await admission.dispatch(keyConnection, exampleAdmissionRequest(keyConnection), async () => {
      throw new ProviderFailure('quota-exhausted');
    });
    // The host never recorded the failure, so the host's snapshot still admits: durability is the host's.
    const again = await admission.admit(keyConnection, exampleAdmissionRequest(keyConnection));
    expect(again.ok).toBe(true);
  });

  it('snapshots the connection before dispatching, so a caller mutation cannot redirect the report', async () => {
    const connection = { ...planConnection };
    const { admission, host } = setup([planConnection], {
      duringRead: () => {
        (connection as { id: string }).id = 'other';
      },
    });
    const failed = await admission.dispatch(
      connection,
      exampleAdmissionRequest(planConnection),
      async () => {
        throw new ProviderFailure('transient');
      },
    );
    expect(failed.record).toMatchObject({ connectionId: 'plan', failure: 'transient' });
    expect(host.reports).toHaveLength(1);
  });

  it('uses its own billing source for a new explicit selection', async () => {
    const { admission, credentials, policy } = setup([planConnection, keyConnection]);
    const calls = { plan: 0, key: 0 };
    await admission.dispatch(planConnection, exampleAdmissionRequest(planConnection), async () => {
      calls.plan += 1;
      throw new ProviderFailure('quota-exhausted');
    });

    policy.set(
      'key',
      exampleAdmissionSnapshot(keyConnection, {
        selection: exampleSelection(keyConnection, {
          selectionId: 'selection-key-2',
          generation: 2,
        }),
        generation: 2,
      }),
    );
    const replaced = await admission.dispatch(
      keyConnection,
      exampleAdmissionRequest(keyConnection, { selectionId: 'selection-key-2' }),
      async (handle) => {
        calls.key += 1;
        return { billing: handle.billing, mode: handle.mode, credential: handle.reveal() };
      },
    );
    expect(replaced.ok).toBe(true);
    expect(replaced.record).toMatchObject({
      outcome: 'admitted',
      mode: 'api-key',
      billing: 'api-key',
      selectionId: 'selection-key-2',
    });
    if (replaced.ok)
      expect(replaced.value).toEqual({ billing: 'api-key', mode: 'api-key', credential: secret });
    expect(calls).toEqual({ plan: 1, key: 1 });
    expect(credentials.reads).toEqual(['vault/plan', 'vault/key']);
  });

  it('accepts a new selection on the same connection after a block', async () => {
    const { admission, policy } = setup([planConnection]);
    await admission.dispatch(planConnection, exampleAdmissionRequest(planConnection), async () => {
      throw new ProviderFailure('reauthorize');
    });
    policy.set(
      'plan',
      exampleAdmissionSnapshot(planConnection, {
        selection: exampleSelection(planConnection, {
          selectionId: 'selection-plan-2',
          generation: 2,
        }),
        generation: 2,
      }),
    );
    const result = await admission.dispatch(
      planConnection,
      exampleAdmissionRequest(planConnection, { selectionId: 'selection-plan-2' }),
      async () => 'ok',
    );
    expect(result.ok).toBe(true);
  });

  it('keeps a successful call usable and does not block other selections', async () => {
    const { admission } = setup([planConnection, keyConnection]);
    for (let call = 0; call < 2; call += 1) {
      const result = await admission.dispatch(
        planConnection,
        exampleAdmissionRequest(planConnection),
        async () => call,
      );
      expect(result.ok).toBe(true);
    }
  });

  it('denies a permission change that lands before dispatch, without a call', async () => {
    const { admission, policy, credentials } = setup([planConnection, keyConnection]);
    policy.set(
      'plan',
      exampleAdmissionSnapshot(planConnection, {
        installationRestriction: { billing: ['api-key'] },
      }),
    );
    let ran = 0;
    const result = await admission.dispatch(
      planConnection,
      exampleAdmissionRequest(planConnection),
      async () => {
        ran += 1;
      },
    );
    expect(result.record.reason).toBe('restricted-by-installation');
    expect(ran).toBe(0);
    expect(credentials.reads).toEqual([]);
  });

  it('never records a thrown message, even when it carries a credential', async () => {
    const { admission } = setup([keyConnection]);
    const result = await admission.dispatch(
      keyConnection,
      exampleAdmissionRequest(keyConnection),
      async () => {
        throw Object.assign(new Error(secret), { code: secret });
      },
    );
    expect(result.record).toMatchObject({ outcome: 'failed', failure: 'uncertain-completion' });
    expect(JSON.stringify(result)).not.toContain(secret);
  });
});

describe('authority changing during an asynchronous gap fails the final check (AC3)', () => {
  it('discards the credential when the account is replaced during the read', async () => {
    let replace = () => {};
    const { admission, credentials, policy } = setup([keyConnection], {
      duringRead: () => replace(),
    });
    replace = () =>
      policy.set('key', exampleAdmissionSnapshot(keyConnection, { accountId: 'account-2' }));
    const result = await admission.admit(keyConnection, exampleAdmissionRequest(keyConnection));
    asDenied(result, 'account-changed', keyConnection);
    expect(credentials.reads).toEqual(['vault/key']);
  });

  it('discards the credential when the host blocks the selection during the read', async () => {
    let block = () => {};
    const { admission, credentials, host } = setup([keyConnection], { duringRead: () => block() });
    block = () => host.block('user-1', 'workspace-1', 1);
    asDenied(
      await admission.admit(keyConnection, exampleAdmissionRequest(keyConnection)),
      'selection-blocked',
      keyConnection,
    );
    expect(credentials.reads).toEqual(['vault/key']);
  });

  it('reads no credential when the host blocks the selection after the first lookup', async () => {
    const holder: { block: () => void } = { block: () => {} };
    const { admission, credentials, host } = setup([keyConnection], {
      beforePolicyLookup: (call) => {
        if (call === 2) holder.block();
      },
    });
    holder.block = () => host.block('user-1', 'workspace-1', 1);
    asDenied(
      await admission.admit(keyConnection, exampleAdmissionRequest(keyConnection)),
      'selection-blocked',
      keyConnection,
    );
    expect(credentials.reads).toEqual([]);
  });

  it('discards the credential when the selection is revoked during the read', async () => {
    let revoke = () => {};
    const { admission, policy } = setup([keyConnection], { duringRead: () => revoke() });
    revoke = () => policy.set('key', exampleAdmissionSnapshot(keyConnection, { selection: null }));
    asDenied(
      await admission.admit(keyConnection, exampleAdmissionRequest(keyConnection)),
      'missing-selection',
      keyConnection,
    );
  });

  it('discards the credential when a restriction lands during the read', async () => {
    let restrict = () => {};
    const { admission, policy } = setup([keyConnection], { duringRead: () => restrict() });
    restrict = () =>
      policy.set(
        'key',
        exampleAdmissionSnapshot(keyConnection, { principalRestriction: { billing: ['plan'] } }),
      );
    asDenied(
      await admission.admit(keyConnection, exampleAdmissionRequest(keyConnection)),
      'restricted-by-principal',
      keyConnection,
    );
  });

  it('discards the credential when connection authority is revoked during the read', async () => {
    let revoke = () => {};
    const { admission, authority } = setup([keyConnection], { duringRead: () => revoke() });
    revoke = () =>
      authority.set('key', {
        memberOfWorkspace: false,
        grantedOrganizations: [],
        connection: keyConnection,
      });
    asDenied(
      await admission.admit(keyConnection, exampleAdmissionRequest(keyConnection)),
      'not-a-member',
      keyConnection,
    );
  });

  it('reads no credential when the account is replaced while the first lookup is in flight', async () => {
    let barrier: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      barrier = resolve;
    });
    let replaceNow = () => {};
    const { admission, credentials, policy } = setup([keyConnection], {
      beforePolicyLookup: async (call) => {
        // The first lookup answers with the old account after the host has already moved on.
        if (call !== 1) return;
        await held;
      },
    });
    replaceNow = () =>
      policy.set('key', exampleAdmissionSnapshot(keyConnection, { accountId: 'account-2' }));
    const pending = admission.admit(keyConnection, exampleAdmissionRequest(keyConnection));
    replaceNow();
    barrier();
    asDenied(await pending, 'account-changed', keyConnection);
    expect(credentials.reads).toEqual([]);
  });

  it('refuses at the gate directly before the read when the selection is revoked after the first lookup', async () => {
    const { admission, credentials, policy } = setup([keyConnection], {
      beforePolicyLookup: (call) => {
        if (call === 2) {
          policy.set('key', exampleAdmissionSnapshot(keyConnection, { selection: null }));
        }
      },
    });
    asDenied(
      await admission.admit(keyConnection, exampleAdmissionRequest(keyConnection)),
      'missing-selection',
      keyConnection,
    );
    expect(credentials.reads).toEqual([]);
  });

  it('fails the final check when the account is replaced during the last lookup', async () => {
    const { admission, credentials, policy } = setup([keyConnection], {
      beforePolicyLookup: (call) => {
        if (call === 3) {
          policy.set('key', exampleAdmissionSnapshot(keyConnection, { accountId: 'account-2' }));
        }
      },
    });
    const result = await admission.admit(keyConnection, exampleAdmissionRequest(keyConnection));
    asDenied(result, 'account-changed', keyConnection);
    expect(credentials.reads).toEqual(['vault/key']);
    expect('handle' in result).toBe(false);
  });

  it('blocks a selection that a concurrent call failed while this admission was in flight', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reading: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      reading = resolve;
    });
    let reads = 0;
    const { admission } = setup([keyConnection], {
      duringRead: async () => {
        reads += 1;
        if (reads > 1) return;
        reading();
        await held;
      },
    });
    const pending = admission.admit(keyConnection, exampleAdmissionRequest(keyConnection));
    await started;
    const failing = await admission.dispatch(
      keyConnection,
      exampleAdmissionRequest(keyConnection),
      async () => {
        throw new ProviderFailure('quota-exhausted');
      },
    );
    // The concurrent dispatch itself reads while the first still holds the read open.
    expect(failing.record.outcome).toBe('failed');
    release();
    const settled = await pending;
    expect(settled.record.reason).toBe('selection-blocked');
  });

  it('spends a pre-existing selection on another connection when a plan call fails mid-read', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reading: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      reading = resolve;
    });
    let reads = 0;
    const { admission } = setup([planConnection, keyConnection], {
      duringRead: async () => {
        reads += 1;
        if (reads > 1) return;
        reading();
        await held;
      },
    });
    const keyPending = admission.admit(keyConnection, exampleAdmissionRequest(keyConnection));
    await started;
    const failing = await admission.dispatch(
      planConnection,
      exampleAdmissionRequest(planConnection),
      async () => {
        throw new ProviderFailure('quota-exhausted');
      },
    );
    expect(failing.record.outcome).toBe('failed');
    release();
    const settled = await keyPending;
    expect(settled.ok).toBe(false);
    expect(settled.record.reason).toBe('selection-blocked');
  });

  it('records the selected connection and never a secret in a refusal from a throwing reader', async () => {
    const authority = createFakeAuthority({
      key: { memberOfWorkspace: true, grantedOrganizations: [], connection: keyConnection },
    });
    const policy = createFakeAdmissionAuthority({
      key: exampleAdmissionSnapshot(keyConnection),
    });
    const admission = createProviderAdmission({
      authority: authority.port,
      admission: policy.port,
      failures: noFailures,
      readCredential: async () => {
        throw new Error(`vault failed for ${secret}`);
      },
    });
    const result = await admission.admit(keyConnection, exampleAdmissionRequest(keyConnection));
    asDenied(result, 'credential-unavailable', keyConnection);
  });

  it('returns a handle whose record matches the selected connection', async () => {
    const { admission } = setup([planConnection]);
    const result = await admission.admit(planConnection, exampleAdmissionRequest(planConnection));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.record).toEqual({
      outcome: 'admitted',
      reason: 'admitted',
      connectionId: 'plan',
      mode: planConnection.auth,
      billing: planConnection.billing,
      workload: 'interactive',
      environment: 'user-installation',
      selectionId: 'selection-plan',
    });
    expect(result.handle).toMatchObject({ mode: 'plan', billing: 'plan' });
    expect(JSON.stringify(result)).not.toContain(secret);
  });
});
