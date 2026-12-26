import {
  createProviderAdmission,
  type AdmissionRequest,
  type ProviderAdmission,
} from './admission.ts';
import type { FakeProvider } from './conformance-provider.ts';
import { localAccountId } from './conformance-provider.ts';
import type {
  AdapterContext,
  ConformanceLane,
  ConformanceMode,
  ProviderAdapter,
} from './conformance-types.ts';
import type { ConnectionRuntime, ModelConnection } from './descriptor.ts';
import {
  createMemoryDiscoveryCache,
  createModelDiscovery,
  type ModelDiscovery,
} from './discovery.ts';
import type { ResolutionRequest } from './resolver.ts';
import {
  createCountingCredentialReader,
  createFakeAdmissionAuthority,
  createFakeAuthority,
  createFakeClock,
  createFakeDiscoveryAuthority,
  createFakeFailureRecorder,
  exampleAdmissionSnapshot,
  exampleConnection,
  exampleDiscoverySnapshot,
  exampleSelection,
} from './testing-fixtures.ts';

/**
 * The host the suite plays: it owns every protected fact (the account, who is a member, the
 * revision, the payer, the epoch, the credential), and an adapter under test can only ask it. One
 * host serves one case, so no case inherits another's state.
 */
export interface ConformanceHost {
  readonly admission: ProviderAdmission;
  readonly discovery: ModelDiscovery;
  readonly provider: FakeProvider;
  /** The host's own failure record. */
  readonly failures: ReturnType<typeof createFakeFailureRecorder>;
  /** The credential references the host's reader was asked for. */
  readonly credentialReads: readonly string[];
  readonly resolutionRequest: ResolutionRequest;
  readonly clock: ReturnType<typeof createFakeClock>;
  /** The descriptor a caller holds now. */
  connection(): ModelConnection;
  request(): AdmissionRequest;
  /** The account the connection is bound to now. */
  accountId(): string;
  /** The account a `changeAccount` or a `rebind` moves to. */
  nextAccountId(): string;
  /** Every credential this host ever issued, so a case can look for one in its evidence. */
  secrets(): readonly string[];
  context(signal: AbortSignal): AdapterContext;
  /** The principal stops being a member of the workspace. */
  revoke(): void;
  /** The provider account behind the connection is replaced without a new selection. */
  changeAccount(): void;
  /** An authorized replacement: new revision, credential, selection and epoch on the next account. */
  rebind(): void;
  /** The credential is no longer readable, as while a person is still signing in. */
  withdrawCredential(): void;
}

export interface ConformanceHostOptions {
  readonly lane: ConformanceLane;
  readonly mode: ConformanceMode;
  readonly adapter: ProviderAdapter;
  readonly provider: FakeProvider;
  /** The runtime of the `api` and `subscription` connections. `hosted` when omitted. */
  readonly runtime?: ConnectionRuntime;
  /** What every issued credential starts with. Empty when omitted. */
  readonly secretPrefix?: string;
}

const purposeOfLane = {
  inference: 'model-inference',
  harness: 'agent-harness',
} as const;

function descriptorFor(
  lane: ConformanceLane,
  mode: ConformanceMode,
  revision: number,
  reference: string | undefined,
  runtime: ConnectionRuntime | undefined,
): ModelConnection {
  const base = {
    id: `connection-${lane}-${mode}`,
    purpose: purposeOfLane[lane],
    revision,
    ...(runtime === undefined ? {} : { runtime }),
  } as const;
  switch (mode) {
    case 'api':
      return exampleConnection({ ...base, auth: 'api-key', billing: 'api-key', reference });
    case 'subscription':
      return exampleConnection({ ...base, auth: 'plan', billing: 'plan', reference });
    case 'local':
      // After `base`, so a runtime option never moves the keyless mode off the local runtime.
      return exampleConnection({
        ...base,
        runtime: 'local',
        auth: 'none',
        billing: 'none',
        reference: undefined,
      });
  }
}

export function createConformanceHost(options: ConformanceHostOptions): ConformanceHost {
  const { lane, mode, adapter, provider, runtime, secretPrefix = '' } = options;
  const local = mode === 'local';
  const accounts = local
    ? [localAccountId, `${localAccountId}-next`]
    : [`account-${lane}-${mode}-1`, `account-${lane}-${mode}-2`];
  const secrets = new Map<string, string>();
  const issued: string[] = [];
  const issue = (account: string): string => {
    const secret = `${secretPrefix}secret-canary-${account}`;
    secrets.set(`vault/${account}`, secret);
    issued.push(secret);
    provider.registerCredential(secret, account);
    return secret;
  };

  let revision = 1;
  let generation = 1;
  let epoch = 1;
  let member = true;
  // The account the admission snapshot reports; a replaced account differs from the selection's.
  let boundAccount = accounts[0] ?? localAccountId;
  let selectionAccount = boundAccount;
  const referenceFor = (account: string): string | undefined =>
    local ? undefined : `vault/${account}`;
  if (!local) issue(boundAccount);

  let connection = descriptorFor(lane, mode, revision, referenceFor(boundAccount), runtime);
  const resolution: ResolutionRequest = Object.freeze({
    principal: 'user-1',
    workspace: connection.workspace,
    operation: 'model.invoke',
    deployment: connection.audience,
  });

  const authority = createFakeAuthority({});
  const admissionAuthority = createFakeAdmissionAuthority({});
  const discoveryAuthority = createFakeDiscoveryAuthority({});
  const reader = createCountingCredentialReader({});
  // The reader reads through this mutable map, so a withdrawal or a rotation is visible at once.
  const readerWithState = {
    readCredential: async (reference: string): Promise<string | null> => {
      await reader.readCredential(reference);
      return secrets.get(reference) ?? null;
    },
  };

  function publish(): void {
    authority.set(connection.id, {
      memberOfWorkspace: member,
      grantedOrganizations: [],
      connection,
    });
    admissionAuthority.set(
      connection.id,
      exampleAdmissionSnapshot(connection, {
        accountId: boundAccount,
        generation,
        selection: exampleSelection(connection, { accountId: selectionAccount, generation }),
      }),
    );
    discoveryAuthority.set(
      connection.id,
      exampleDiscoverySnapshot(connection, {
        memberOfWorkspace: member,
        accountId: boundAccount,
        epoch: `epoch-${epoch}`,
      }),
    );
  }
  publish();

  const failures = createFakeFailureRecorder(1);
  const clock = createFakeClock();
  const admission = createProviderAdmission({
    authority: authority.port,
    admission: admissionAuthority.port,
    failures: failures.recorder,
    readCredential: readerWithState.readCredential,
  });
  const discovery = createModelDiscovery({
    authority: discoveryAuthority.port,
    provider: {
      discover: async (request) => {
        if (adapter.discover === undefined) throw new Error('no discovery');
        return adapter.discover(request);
      },
    },
    cache: createMemoryDiscoveryCache(),
    clock,
    freshForMilliseconds: 60_000,
    quotaStaleAfterMilliseconds: 60_000,
  });

  const nextAccount = accounts[1] ?? boundAccount;
  function moveToNextAccount(): string {
    return nextAccount;
  }

  return {
    admission,
    discovery,
    provider,
    failures,
    credentialReads: reader.reads,
    resolutionRequest: resolution,
    clock,
    connection: () => connection,
    request: () => ({
      principal: 'user-1',
      workspace: connection.workspace,
      operation: 'model.invoke',
      deployment: connection.audience,
      workload: 'interactive',
      environment: 'user-installation',
      mode: connection.auth,
      billing: connection.billing,
      selectionId: `selection-${connection.id}`,
    }),
    accountId: () => boundAccount,
    nextAccountId: () => accounts[1] ?? boundAccount,
    secrets: () => issued,
    context: (signal) => ({
      admission,
      connection,
      request: {
        principal: 'user-1',
        workspace: connection.workspace,
        operation: 'model.invoke',
        deployment: connection.audience,
        workload: 'interactive',
        environment: 'user-installation',
        mode: connection.auth,
        billing: connection.billing,
        selectionId: `selection-${connection.id}`,
      },
      signal,
    }),
    revoke: () => {
      member = false;
      epoch += 1;
      publish();
    },
    changeAccount: () => {
      boundAccount = moveToNextAccount();
      epoch += 1;
      publish();
    },
    rebind: () => {
      boundAccount = moveToNextAccount();
      selectionAccount = boundAccount;
      if (!local) issue(boundAccount);
      revision += 1;
      generation += 1;
      epoch += 1;
      failures.advance(generation);
      connection = descriptorFor(lane, mode, revision, referenceFor(boundAccount), runtime);
      publish();
    },
    withdrawCredential: () => {
      secrets.clear();
    },
  };
}
