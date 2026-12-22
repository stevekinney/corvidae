/**
 * The Bungalow adapters of the sealed credential store (COR-3225): the record store over a local
 * home's deployment secrets, and the read-only reader of the application's older records, which sit
 * behind the home's managed secret bindings.
 *
 * @module credential-store-bungalow
 */

import { textRevision } from './credential-store-format.ts';
import type { LegacyCredentialAccess, SealedRecordStore } from './credential-store.ts';

/**
 * The parts of an open home these adapters use, declared here so this entry imports nothing from
 * `@lostgradient/bungalow` and Bungalow stays free of this package: an open `Bungalow` is one.
 */
export type BungalowCredentialHome = {
  readonly mode: 'local' | 'remote';
  readonly capabilities: {
    readonly personalMachine: boolean;
    readonly sharedBetweenInstances: boolean;
  };
  readonly deploymentSecrets: {
    readonly writable: boolean;
    read(key: string): Promise<string | undefined>;
    write(key: string, value: string): Promise<void>;
  };
  readonly secretProvider: {
    readLegacy(key: string): Promise<string | undefined>;
    readVersion(reference: string): Promise<string>;
  };
  readConfiguration(): Promise<{ readonly text: string | undefined }>;
};

/**
 * Runs the work it is given one piece at a time, in order. A failed piece does not stall the ones
 * queued behind it.
 */
export type WriteSerializer = <Result>(work: () => Promise<Result>) => Promise<Result>;

/**
 * A new {@link WriteSerializer}. A host creates exactly one per open home and passes it to every
 * {@link createBungalowRecordStore} over that home: two serializers do not exclude each other, so
 * the object identity of the home, or of a wrapper around it, is never what keeps writers apart.
 */
export function createWriteSerializer(): WriteSerializer {
  let tail: Promise<unknown> = Promise.resolve();
  return (work) => {
    const turn = tail.then(work);
    tail = turn.catch(() => undefined);
    return turn;
  };
}

/**
 * Refuses an adapter built over no home, as a host that loads Bungalow optionally and finds it
 * absent would build it, before the missing value turns into a property error.
 */
function assertOpenHome(home: BungalowCredentialHome | undefined): void {
  if (typeof home !== 'object' || home === null) {
    throw new Error(
      'This adapter needs an open home from the optional @lostgradient/bungalow package. Install it and pass the home it opens.',
    );
  }
}

/**
 * The record store over a home's deployment secrets, one secret file per record.
 *
 * It is `writable` when the home is local, on a personal machine, not shared between instances, with
 * deployment secrets that can be written. It is `versioned` only when the host also injects the
 * `serializer` that keeps this process's conditional writes apart and attests with
 * `exclusiveHomeLock: true` that this process holds the home's exclusive lock (Bungalow does not
 * expose the lock, so it cannot be confirmed here, and an injected `deploymentSecrets` or lock is
 * the host's responsibility). The fence covers one process holding that lock. A write compares the revision of the stored text with the
 * expected one and replaces it inside the serializer's turn, and the home's exclusive lock means no
 * other process holds a writable handle to the same root, so two writers on one revision cannot
 * both commit. Without a serializer, on a remote home, on a read-only handle or on a home that is
 * not on a personal machine, the store is not versioned: reads work, and the credential store
 * refuses a write before any mutation. A host whose deployment secrets are shared outside the home's
 * lock supplies its own {@link SealedRecordStore} with a conditional write instead.
 */
export function createBungalowRecordStore(
  home: BungalowCredentialHome,
  options: {
    readonly serializer?: WriteSerializer;
    /**
     * The host's attestation that this process holds the home's exclusive lock (a writable
     * `openLocalBungalow`/`openBungalow`, default or injected `acquireLock`). Bungalow exposes no
     * way to read that, so without it the store is not versioned.
     */
    readonly exclusiveHomeLock?: boolean;
  } = {},
): SealedRecordStore {
  assertOpenHome(home);
  const secrets = home.deploymentSecrets;
  const serializer = options.serializer;
  const writable =
    home.mode === 'local' &&
    home.capabilities.personalMachine &&
    !home.capabilities.sharedBetweenInstances &&
    secrets.writable;
  const versioned =
    writable && typeof serializer === 'function' && options.exclusiveHomeLock === true;

  async function current(name: string) {
    const text = await secrets.read(name);
    return text === undefined || text === '' ? undefined : { text, revision: textRevision(text) };
  }

  return {
    writable,
    versioned,
    read: current,
    write(name, text, expectedRevision) {
      // The credential store refuses first; a direct caller must not read this as a lost race.
      if (!versioned || serializer === undefined)
        return Promise.reject(new Error('This home cannot commit a conditional write.'));
      return serializer(async () => {
        const stored = await current(name);
        if ((stored === undefined ? null : stored.revision) !== expectedRevision)
          return { outcome: 'conflict' } as const;
        await secrets.write(name, text);
        return { outcome: 'committed', revision: textRevision(text) } as const;
      });
    },
  };
}

function isDocument(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Read access to the older records of an existing home, as the application's store left them: a
 * secret named by the home's committed `secretBindings`, else the unbound file of that name. It
 * never writes. A configuration that is not an object, or a binding that names another key or
 * workspace, is refused rather than guessed at. One reader serves every legacy key of the home.
 */
export function createBungalowLegacyTextReader(
  home: BungalowCredentialHome,
): (secretName: string) => Promise<string | undefined> {
  assertOpenHome(home);
  return async (secretName) => {
    const snapshot = await home.readConfiguration();
    let document: unknown = {};
    if (snapshot.text !== undefined) {
      try {
        document = JSON.parse(snapshot.text);
      } catch {
        throw new Error('The home configuration cannot bind secret versions.');
      }
    }
    if (!isDocument(document)) throw new Error('The home configuration must be an object.');
    const candidate = Object.hasOwn(document, 'secretBindings')
      ? document['secretBindings']
      : undefined;
    let reference: string | undefined;
    if (candidate !== undefined) {
      if (!isDocument(candidate)) throw new Error('The secret bindings are invalid.');
      const bound = Object.hasOwn(candidate, secretName) ? candidate[secretName] : undefined;
      if (bound !== undefined) {
        // The provider checks the reference's workspace and key, and the record names its own key.
        if (typeof bound !== 'string' || bound === '')
          throw new Error('A secret binding is invalid.');
        reference = bound;
      }
    }
    const text =
      reference === undefined
        ? await home.secretProvider.readLegacy(secretName)
        : await home.secretProvider.readVersion(reference);
    return text === '' ? undefined : text;
  };
}

/** {@link createBungalowLegacyTextReader}, bound to the one connection a store may look up. */
export function createBungalowLegacyReader(
  home: BungalowCredentialHome,
  options: {
    readonly ownerId: string;
    readonly provider: string;
    readonly connectionId: string;
    readonly legacyKey: string;
    readonly writerQuiesced?: boolean;
    readonly translate?: LegacyCredentialAccess['translate'];
  },
): LegacyCredentialAccess {
  return {
    ownerId: options.ownerId,
    provider: options.provider,
    connectionId: options.connectionId,
    legacyKey: options.legacyKey,
    ...(options.writerQuiesced === undefined ? {} : { writerQuiesced: options.writerQuiesced }),
    ...(options.translate === undefined ? {} : { translate: options.translate }),
    read: createBungalowLegacyTextReader(home),
  };
}
