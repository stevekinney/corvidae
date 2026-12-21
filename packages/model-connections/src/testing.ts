import type {
  AdmissionAuthority,
  AdmissionRequest,
  AdmissionSnapshot,
  DispatchFailureReport,
  FailureRecorder,
} from './admission.ts';
import type { BillingSelection, ProviderCapability } from './capability.ts';
import type { ModelConnection } from './descriptor.ts';
import type { AuthoritySnapshot, ConnectionAuthority, CredentialReader } from './resolver.ts';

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
 * An in-memory host failure record: reports raise the highest invalidated generation per scope,
 * and `blockedThrough` is what a host would put in `AdmissionSnapshot.blockedThroughGeneration`.
 */
export function createFakeFailureRecorder(): {
  readonly recorder: FailureRecorder;
  blockedThrough(principal: string, workspace: string): number;
  /** Raise the record directly, as a host that learned of a failure another way would. */
  block(principal: string, workspace: string, generation: number): void;
  readonly reports: DispatchFailureReport[];
} {
  const through = new Map<string, number>();
  const reports: DispatchFailureReport[] = [];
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
    blockedThrough,
    block,
    recorder: {
      recordFailure: async (report) => {
        reports.push(report);
        block(
          report.principal,
          report.workspace,
          Math.max(report.selectionGeneration, report.observedGeneration),
        );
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
