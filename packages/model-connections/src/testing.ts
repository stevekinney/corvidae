import type { ModelConnection } from './descriptor.ts';
import type { AuthoritySnapshot, ConnectionAuthority, CredentialReader } from './resolver.ts';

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
