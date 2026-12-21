import type { AdmissionAuthority } from './admission.ts';
import type { ModelConnection } from './descriptor.ts';
import type { DiscoveryAuthority, DiscoveryScope } from './discovery.ts';
import type { ConnectionAuthority } from './resolver.ts';

/**
 * The host's authorization epoch for one connection. The host owns it and keeps it durable; the
 * bridge only asks for the current value and advances it.
 */
export interface AccountEpoch {
  current(): Promise<string>;
  advance(): Promise<string>;
}

/** An in-memory epoch for tests and single-process hosts: nothing in it survives the process. */
export function createMemoryAccountEpoch(initial = 'epoch-1'): AccountEpoch {
  let count = 1;
  let value = initial;
  return {
    current: () => Promise.resolve(value),
    advance: () => {
      count += 1;
      value = `epoch-${count}`;
      return Promise.resolve(value);
    },
  };
}

/** What only the host knows about the connection, read fresh on every call. */
export interface ChatgptAccountFacts {
  /** The host withdrew the connection. */
  readonly revoked: boolean;
  /** The deployment may hold a ChatGPT credential at all. */
  readonly deploymentAvailable: boolean;
}

/** The part of `@lostgradient/chatgpt-sign-in`'s `ChatgptAccount` the bridge reads. */
export interface AccountReader {
  active(): Promise<{ readonly state: string; readonly accountId?: string | undefined }>;
}

/** The part of the account workflow's transitions the bridge reads. */
export interface AccountTransitionLike {
  readonly kind: string;
}

export interface ChatgptAccountBridgeOptions {
  /** The owner and installation the account workflow is scoped to. */
  readonly scope: { readonly owner: string; readonly installation: string };
  readonly epoch: AccountEpoch;
  readonly facts: () => Promise<ChatgptAccountFacts>;
  /** The canonical stored descriptor of the connection, or `null` when the host holds none. */
  readonly connection: () => Promise<ModelConnection | null>;
  /** `ModelDiscovery.invalidate`: drops the scope's cached rows and voids its in-flight reads. */
  readonly invalidate: (scope: DiscoveryScope) => void;
  readonly discoveryScope: DiscoveryScope;
}

/** The answer the account workflow's `authority` option reads. */
export interface ChatgptAccountAuthorityAnswer {
  readonly owner: string;
  readonly installation: string;
  readonly epoch: string;
  readonly revoked: boolean;
  readonly deploymentAvailable: boolean;
}

export interface ChatgptAccountBridge {
  /** Pass as the account workflow's `authority`. */
  authority(): Promise<ChatgptAccountAuthorityAnswer>;
  /**
   * Pass as the account workflow's `notify`. A sign-in, sign-out or reauthorization drops the
   * scope's catalog and advances the epoch, so a read that began before it can publish nothing.
   */
  notify(transition: AccountTransitionLike): void;
  /** The host withdrew the connection: drop the catalog and advance the epoch. */
  withdraw(): Promise<string>;
  /** Settles once every epoch advance a transition started has been made. */
  settled(): Promise<void>;
  /** Discovery's authority over the account: its epoch, signed-in state and account identity. */
  discoveryAuthority(account: AccountReader): DiscoveryAuthority;
  /** The resolver's authority: a revoked or unavailable connection is no member, so admission refuses it. */
  connectionAuthority(): ConnectionAuthority;
  /**
   * Admission's authority over the account: the host's own policy with the account's identity
   * laid over it, and no policy at all while the account is not signed in.
   */
  admissionAuthority(account: AccountReader, host: AdmissionAuthority): AdmissionAuthority;
}

const advancingKinds: ReadonlySet<string> = new Set(['signed-in', 'signed-out', 'reauthorize']);

/**
 * Composes the ChatGPT account workflow with the shared discovery and admission ports. The account
 * workflow knows nothing of this package: this adapter maps its authority and transitions onto
 * `DiscoverySnapshot` and the resolver and admission snapshots, and turns a transition that
 * changes the credential into catalog invalidation plus an epoch advance.
 */
export function createChatgptAccountBridge(
  options: ChatgptAccountBridgeOptions,
): ChatgptAccountBridge {
  const scope = { owner: options.scope.owner, installation: options.scope.installation };
  const discoveryScope: DiscoveryScope = { ...options.discoveryScope };
  const { epoch, facts, connection, invalidate } = options;
  const advances = new Set<Promise<unknown>>();

  function advance(): Promise<string> {
    invalidate(discoveryScope);
    const advanced = epoch.advance();
    advances.add(advanced);
    void advanced.then(
      () => advances.delete(advanced),
      () => advances.delete(advanced),
    );
    return advanced;
  }

  return {
    async authority() {
      const [hostFacts, current] = await Promise.all([facts(), epoch.current()]);
      return {
        owner: scope.owner,
        installation: scope.installation,
        epoch: current,
        revoked: hostFacts.revoked,
        deploymentAvailable: hostFacts.deploymentAvailable,
      };
    },
    notify(transition) {
      if (advancingKinds.has(transition.kind)) void advance().catch(() => undefined);
    },
    withdraw: advance,
    async settled() {
      while (advances.size > 0) await Promise.allSettled([...advances]);
    },
    discoveryAuthority(account) {
      return {
        async lookup(_request, connectionId) {
          const [descriptor, hostFacts, current, view] = await Promise.all([
            connection(),
            facts(),
            epoch.current(),
            account.active(),
          ]);
          if (descriptor === null || descriptor.id !== connectionId) return null;
          return {
            // Whose connection it is, the resolver judges from the descriptor's owner.
            memberOfWorkspace: !hostFacts.revoked,
            grantedOrganizations: [],
            connection: descriptor,
            accountId: view.accountId ?? 'unbound',
            signedIn: view.state === 'signed-in',
            epoch: current,
            deploymentAvailable: hostFacts.deploymentAvailable,
          };
        },
      };
    },
    connectionAuthority() {
      return {
        async lookup(_request, connectionId) {
          const [descriptor, hostFacts] = await Promise.all([connection(), facts()]);
          if (descriptor === null || descriptor.id !== connectionId) return null;
          return {
            memberOfWorkspace: !hostFacts.revoked && hostFacts.deploymentAvailable,
            grantedOrganizations: [],
            connection: descriptor,
          };
        },
      };
    },
    admissionAuthority(account, host) {
      return {
        async lookup(request, connectionId) {
          const [snapshot, view] = await Promise.all([
            host.lookup(request, connectionId),
            account.active(),
          ]);
          // Only a signed-in view carries an account identity.
          if (snapshot === null || view.accountId === undefined) return null;
          return { ...snapshot, accountId: view.accountId };
        },
      };
    },
  };
}
