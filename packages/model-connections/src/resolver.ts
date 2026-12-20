import type {
  ConnectionAuth,
  ConnectionBilling,
  ConnectionPurpose,
  ConnectionRuntime,
  ModelConnection,
} from './descriptor.ts';

/** What the host is asked to resolve: who, where, doing what, from which deployment. */
export interface ResolutionRequest {
  readonly principal: string;
  readonly workspace: string;
  readonly operation: string;
  readonly deployment: string;
}

/** The host's current view of one connection for one request. */
export interface AuthoritySnapshot {
  /** Whether the principal is a current member of the request's workspace. */
  readonly memberOfWorkspace: boolean;
  /** The organizations the host has explicitly granted the principal. */
  readonly grantedOrganizations: readonly string[];
  /** The connection's current revision. */
  readonly revision: number;
  /** The connection's canonical owner kind. */
  readonly owner: ModelConnection['owner'];
  /** The connection's canonical owner. */
  readonly ownerId: string;
  /** The connection's canonical credential reference; absent when it has none. The only reference the resolver reads. */
  readonly reference?: string;
}

/** Read-only host authority. Returns `null` for an unknown connection. A cached answer is the host's choice. */
export interface ConnectionAuthority {
  lookup(request: ResolutionRequest, connectionId: string): Promise<AuthoritySnapshot | null>;
}

/** Reads a credential by opaque reference. Called only after authority has passed. */
export type CredentialReader = (reference: string) => Promise<string | null>;

export type RefusalReason =
  | 'unknown-connection'
  | 'connection-mismatch'
  | 'foreign-workspace'
  | 'not-a-member'
  | 'audience-mismatch'
  | 'stale-revision'
  | 'not-granted'
  | 'authority-unavailable'
  | 'missing-reference'
  | 'credential-unavailable';

/** A usable connection. The credential is reachable only through `reveal`, and never serializes. */
export interface ModelConnectionHandle {
  readonly connectionId: string;
  readonly runtime: ConnectionRuntime;
  /** The mode of authentication the provider will see. */
  readonly mode: ConnectionAuth;
  readonly billing: ConnectionBilling;
  readonly purpose: ConnectionPurpose;
  reveal(): string | undefined;
}

export type ResolutionResult =
  | { readonly ok: true; readonly handle: ModelConnectionHandle }
  | { readonly ok: false; readonly reason: RefusalReason };

export interface ModelConnectionResolver {
  resolve(connection: ModelConnection, request: ResolutionRequest): Promise<ResolutionResult>;
}

export interface ModelConnectionResolverOptions {
  readonly authority: ConnectionAuthority;
  readonly readCredential: CredentialReader;
}

function refuse(reason: RefusalReason): ResolutionResult {
  return { ok: false, reason };
}

function ownerIsGranted(
  connection: ModelConnection,
  request: ResolutionRequest,
  snapshot: AuthoritySnapshot,
): boolean {
  switch (connection.owner) {
    case 'user':
      return connection.ownerId === request.principal;
    case 'organization':
      return snapshot.grantedOrganizations.includes(connection.ownerId);
    case 'installation':
      return connection.ownerId === request.workspace;
  }
}

/** Decide from a current snapshot; the descriptor is compared with the request first, so a mismatch never reaches the host. */
function judge(
  connection: ModelConnection,
  request: ResolutionRequest,
  snapshot: AuthoritySnapshot | null,
): RefusalReason | null {
  if (snapshot === null) return 'unknown-connection';
  if (
    snapshot.owner !== connection.owner ||
    snapshot.ownerId !== connection.ownerId ||
    snapshot.reference !== connection.reference
  ) {
    return 'connection-mismatch';
  }
  if (!snapshot.memberOfWorkspace) return 'not-a-member';
  if (snapshot.revision !== connection.revision) return 'stale-revision';
  if (!ownerIsGranted(connection, request, snapshot)) return 'not-granted';
  return null;
}

async function lookup(
  authority: ConnectionAuthority,
  request: ResolutionRequest,
  connectionId: string,
): Promise<AuthoritySnapshot | null | 'unavailable'> {
  try {
    return await authority.lookup(request, connectionId);
  } catch {
    return 'unavailable';
  }
}

/**
 * Create a resolver. Authority is consulted on every call, so a connection ID, a descriptor or a
 * capability advertisement alone grants nothing. The credential reader runs only after authority
 * passes, and authority is checked again once the credential arrives, so a revocation that lands
 * during the read discards the credential instead of returning it.
 */
export function createModelConnectionResolver(
  options: ModelConnectionResolverOptions,
): ModelConnectionResolver {
  const { authority, readCredential } = options;
  return {
    async resolve(connectionInput, requestInput) {
      // Snapshot both inputs before the first await: the caller may mutate them mid-read.
      const connection: ModelConnection = Object.freeze({ ...connectionInput });
      const request: ResolutionRequest = Object.freeze({ ...requestInput });
      if (connection.workspace !== request.workspace) return refuse('foreign-workspace');
      if (connection.audience !== request.deployment) return refuse('audience-mismatch');
      const first = await lookup(authority, request, connection.id);
      if (first === 'unavailable') return refuse('authority-unavailable');
      const refusal = judge(connection, request, first);
      if (refusal !== null) return refuse(refusal);

      let credential: string | undefined;
      if (connection.auth !== 'none') {
        if (connection.reference === undefined) return refuse('missing-reference');
        let read: string | null;
        try {
          read = await readCredential(connection.reference);
        } catch {
          return refuse('credential-unavailable');
        }
        if (read === null) return refuse('credential-unavailable');
        const second = await lookup(authority, request, connection.id);
        if (second === 'unavailable') return refuse('authority-unavailable');
        const revoked = judge(connection, request, second);
        if (revoked !== null) return refuse(revoked);
        credential = read;
      }

      const handle: ModelConnectionHandle = {
        connectionId: connection.id,
        runtime: connection.runtime,
        mode: connection.auth,
        billing: connection.billing,
        purpose: connection.purpose,
        reveal: () => credential,
      };
      return { ok: true, handle };
    },
  };
}
