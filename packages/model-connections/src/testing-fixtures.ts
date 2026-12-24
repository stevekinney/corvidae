import {
  createProviderAdmission,
  type AdmissionAuthority,
  type AdmissionRequest,
  type AdmissionSnapshot,
  type DispatchFailureReport,
  type FailureRecorder,
  type ProviderAdmission,
} from './admission.ts';
import type { BillingSelection, ProviderCapability } from './capability.ts';
import type { ModelConnection } from './descriptor.ts';
import type {
  DiscoveryAuthority,
  DiscoveryClock,
  DiscoveryProviderRequest,
  DiscoverySnapshot,
  ModelDiscoveryProvider,
} from './discovery.ts';
import type {
  AuthoritySnapshot,
  ConnectionAuthority,
  CredentialReader,
  ResolutionRequest,
} from './resolver.ts';

/** A manual clock: time moves only when a test calls `advance`. */
export function createFakeClock(start = 1_000_000): DiscoveryClock & {
  advance(milliseconds: number): void;
} {
  let current = start;
  return {
    now: () => current,
    advance: (milliseconds) => {
      current += milliseconds;
    },
  };
}

/** A complete, signed-in discovery snapshot for the connection, on `account-1`. */
export function exampleDiscoverySnapshot(
  connection: ModelConnection,
  overrides: Partial<DiscoverySnapshot> = {},
): DiscoverySnapshot {
  return {
    memberOfWorkspace: true,
    grantedOrganizations: [],
    connection,
    accountId: 'account-1',
    signedIn: true,
    epoch: 'epoch-1',
    deploymentAvailable: true,
    ...overrides,
  };
}

/** An in-memory discovery authority whose snapshots a test can change between calls. */
export function createFakeDiscoveryAuthority(
  initial: Readonly<Record<string, DiscoverySnapshot | null>>,
): {
  readonly port: DiscoveryAuthority;
  set(connectionId: string, snapshot: DiscoverySnapshot | null): void;
  readonly lookups: () => number;
} {
  const snapshots = new Map<string, DiscoverySnapshot | null>(Object.entries(initial));
  let count = 0;
  return {
    set: (connectionId, snapshot) => void snapshots.set(connectionId, snapshot),
    lookups: () => count,
    port: {
      lookup: async (_request: ResolutionRequest, connectionId: string) => {
        count += 1;
        return snapshots.get(connectionId) ?? null;
      },
    },
  };
}

/**
 * A discovery provider a test drives by hand. Every `discover` call parks until the test settles
 * it with `respond` or `fail`, so a test can change the host's state while a read is in flight and
 * then complete the old response. `calls` records each request the provider received.
 */
export function createFakeDiscoveryProvider(): {
  readonly provider: ModelDiscoveryProvider;
  readonly calls: DiscoveryProviderRequest[];
  /** Settle the oldest unsettled call with a raw answer. */
  respond(answer: unknown): void;
  /** Settle the oldest unsettled call by throwing. */
  fail(error: unknown): void;
} {
  const calls: DiscoveryProviderRequest[] = [];
  const pending: { resolve(value: unknown): void; reject(error: unknown): void }[] = [];
  return {
    calls,
    provider: {
      discover: (request) =>
        new Promise<unknown>((resolve, reject) => {
          calls.push(request);
          pending.push({ resolve, reject });
        }),
    },
    respond: (answer) => pending.shift()?.resolve(answer),
    fail: (error) => pending.shift()?.reject(error),
  };
}

/** A throwaway declaration for a provider that supports an interactive, API-key call everywhere. */
export function exampleCapability(overrides: Partial<ProviderCapability> = {}): ProviderCapability {
  return {
    provider: 'example-provider',
    provenance: 'Example provider terms, throwaway fixture',
    deployments: ['user-installation', 'customer-worker', 'saas'],
    workloads: ['interactive', 'unattended'],
    grants: [],
    billing: ['api-key', 'plan', 'platform', 'none'],
    modes: ['api-key', 'plan', 'workload-identity', 'none'],
    ...overrides,
  };
}

/** The explicit selection of a connection, mode and billing source, on one account. */
export function exampleSelection(
  connection: ModelConnection,
  overrides: Partial<BillingSelection> = {},
): BillingSelection {
  return {
    selectionId: `selection-${connection.id}`,
    connectionId: connection.id,
    mode: connection.auth,
    billing: connection.billing,
    accountId: 'account-1',
    generation: 1,
    ...overrides,
  };
}

/** A complete host snapshot that admits the connection from a user's installation. */
export function exampleAdmissionSnapshot(
  connection: ModelConnection,
  overrides: Partial<AdmissionSnapshot> = {},
): AdmissionSnapshot {
  return {
    capability: exampleCapability(),
    environment: 'user-installation',
    grants: [],
    principalRestriction: {},
    installationRestriction: {},
    selection: exampleSelection(connection),
    accountId: 'account-1',
    workload: 'interactive',
    generation: 1,
    blockedThroughGeneration: 0,
    ...overrides,
  };
}

/** A request that matches `exampleAdmissionSnapshot` for the connection. */
export function exampleAdmissionRequest(
  connection: ModelConnection,
  overrides: Partial<AdmissionRequest> = {},
): AdmissionRequest {
  return {
    principal: 'user-1',
    workspace: connection.workspace,
    operation: 'model.invoke',
    deployment: connection.audience,
    workload: 'interactive',
    environment: 'user-installation',
    mode: connection.auth,
    billing: connection.billing,
    selectionId: `selection-${connection.id}`,
    ...overrides,
  };
}

/**
 * An in-memory host failure record. Recording a failure raises the scope's blocked generation to
 * the host's own current generation (`generation`, advanced with `advance`) at that moment, which
 * spends every selection that existed when the call failed; the report's generations are
 * provenance only. `blockedThrough` is what a host would put in
 * `AdmissionSnapshot.blockedThroughGeneration`.
 */
export function createFakeFailureRecorder(initialGeneration = 1): {
  readonly recorder: FailureRecorder;
  /** The host's own current generation. */
  generation(): number;
  /** Move the host's generation forward, as when a person records a new selection. */
  advance(generation: number): void;
  blockedThrough(principal: string, workspace: string): number;
  /** Raise the record directly, as a host that learned of a failure another way would. */
  block(principal: string, workspace: string, generation: number): void;
  readonly reports: DispatchFailureReport[];
} {
  const through = new Map<string, number>();
  const reports: DispatchFailureReport[] = [];
  let hostGeneration = initialGeneration;
  const key = (principal: string, workspace: string): string =>
    JSON.stringify([principal, workspace]);
  const blockedThrough = (principal: string, workspace: string): number =>
    through.get(key(principal, workspace)) ?? 0;
  const block = (principal: string, workspace: string, generation: number): void => {
    through.set(
      key(principal, workspace),
      Math.max(blockedThrough(principal, workspace), generation),
    );
  };
  return {
    reports,
    generation: () => hostGeneration,
    advance: (generation) => {
      hostGeneration = Math.max(hostGeneration, generation);
    },
    blockedThrough,
    block,
    recorder: {
      recordFailure: async (report) => {
        reports.push(report);
        // The bound is the host's own generation now, not anything the report carries.
        block(report.principal, report.workspace, hostGeneration);
      },
    },
  };
}

/** An in-memory admission authority whose snapshots a test can change between calls. */
export function createFakeAdmissionAuthority(
  initial: Readonly<Record<string, AdmissionSnapshot | null>>,
): {
  readonly port: AdmissionAuthority;
  set(connectionId: string, snapshot: AdmissionSnapshot | null): void;
  /** The number of lookups made. */
  readonly lookups: () => number;
} {
  const snapshots = new Map<string, AdmissionSnapshot | null>(Object.entries(initial));
  let count = 0;
  return {
    set: (connectionId, snapshot) => void snapshots.set(connectionId, snapshot),
    lookups: () => count,
    port: {
      lookup: async (_request, connectionId) => {
        count += 1;
        return snapshots.get(connectionId) ?? null;
      },
    },
  };
}

/**
 * A valid throwaway descriptor for tests. Pass `reference: undefined` to omit the reference. The
 * defaults describe a hosted api-key connection owned by `user-1`.
 */
export function exampleConnection(
  overrides: Partial<Omit<ModelConnection, 'reference'>> & { reference?: string | undefined } = {},
): ModelConnection {
  const merged = {
    version: 1,
    id: 'connection-1',
    workspace: 'workspace-1',
    owner: 'user',
    ownerId: 'user-1',
    audience: 'hosted-eu',
    runtime: 'hosted',
    auth: 'api-key',
    billing: 'api-key',
    purpose: 'model-inference',
    reference: 'vault/example',
    revision: 1,
    ...overrides,
  } as ModelConnection & { reference?: string | undefined };
  if (merged.reference === undefined) delete merged.reference;
  return merged;
}

/** A real admission over the fake host records, for a test that drives a provider's connection. */
export interface ExampleConnectionHost {
  readonly admission: ProviderAdmission;
  /** The descriptor a caller holds now. */
  connection(): ModelConnection;
  /** The admission claim that matches the descriptor. */
  request(): AdmissionRequest;
  /** The failures the admission reported to the host. */
  readonly failures: DispatchFailureReport[];
  /** The credential references the host's reader was asked for. */
  readonly reads: readonly string[];
  /** The principal stops being a member of the workspace. */
  revoke(): void;
  /** The credential can no longer be read, as after it expires. */
  expire(): void;
  /**
   * An authorized replacement on another account: a new revision, credential and selection. It
   * also restores membership.
   */
  rebind(credential: string | undefined): void;
}

/** Plays the host for one connection: it owns the account, the membership and the credential. */
export function createExampleConnectionHost(
  overrides: Parameters<typeof exampleConnection>[0],
  credential?: string,
): ExampleConnectionHost {
  let generation = 1;
  let member = true;
  let secret = credential;
  let connection = exampleConnection(overrides);
  const authority = createFakeAuthority({});
  const admissions = createFakeAdmissionAuthority({});
  const failures = createFakeFailureRecorder(generation);
  const reads: string[] = [];
  const publish = (): void => {
    authority.set(connection.id, {
      memberOfWorkspace: member,
      grantedOrganizations: [],
      connection,
    });
    const accountId = `account-${generation}`;
    admissions.set(
      connection.id,
      exampleAdmissionSnapshot(connection, {
        accountId,
        generation,
        selection: exampleSelection(connection, { accountId, generation }),
        blockedThroughGeneration: failures.blockedThrough('user-1', connection.workspace),
      }),
    );
  };
  publish();
  return {
    admission: createProviderAdmission({
      authority: authority.port,
      admission: admissions.port,
      failures: failures.recorder,
      readCredential: async (reference) => {
        reads.push(reference);
        return secret ?? null;
      },
    }),
    connection: () => connection,
    request: () => exampleAdmissionRequest(connection),
    failures: failures.reports,
    reads,
    revoke: () => {
      member = false;
      publish();
    },
    expire: () => {
      secret = undefined;
    },
    rebind: (next) => {
      generation += 1;
      member = true;
      secret = next;
      failures.advance(generation);
      connection = { ...connection, revision: connection.revision + 1 };
      publish();
    },
  };
}

/** A credential reader that counts every call, so a test can assert that a refusal read nothing. */
export function createCountingCredentialReader(values: Readonly<Record<string, string>>): {
  readonly readCredential: CredentialReader;
  /** The references read, in order. */
  readonly reads: string[];
} {
  const reads: string[] = [];
  return {
    reads,
    readCredential: async (reference) => {
      reads.push(reference);
      return Object.hasOwn(values, reference) ? (values[reference] ?? null) : null;
    },
  };
}

/** An in-memory authority whose snapshots a test can change between calls. */
export function createFakeAuthority(initial: Readonly<Record<string, AuthoritySnapshot | null>>): {
  readonly port: ConnectionAuthority;
  set(connectionId: string, snapshot: AuthoritySnapshot | null): void;
  /** The number of lookups made. */
  readonly lookups: () => number;
} {
  const snapshots = new Map<string, AuthoritySnapshot | null>(Object.entries(initial));
  let count = 0;
  return {
    set: (connectionId, snapshot) => void snapshots.set(connectionId, snapshot),
    lookups: () => count,
    port: {
      lookup: async (_request, connectionId) => {
        count += 1;
        return snapshots.get(connectionId) ?? null;
      },
    },
  };
}
