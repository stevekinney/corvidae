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
  readonly capabilities: { readonly personalMachine: boolean };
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

/** Serializes the conditional writes of every store over one home's secrets, whichever store made them. */
const writeQueues = new WeakMap<object, Promise<unknown>>();

/**
 * The record store over a home's deployment secrets, one secret file per record.
 *
 * It is `writable` and `versioned` only for a local home on a personal machine whose deployment
 * secrets can be written. A write there compares the revision of the stored text with the expected
 * one and replaces it inside one critical section shared by every store over the same handle, and
 * the home's exclusive lock means no other process holds a writable handle to the same root, so two
 * writers on one revision cannot both commit. A remote home, a read-only handle and a home that is
 * not on a personal machine are neither: reads work, and a write is refused by the store before any
 * mutation. A host whose deployment secrets are shared outside the home's lock supplies its own
 * {@link SealedRecordStore} with a conditional write instead.
 */
export function createBungalowRecordStore(home: BungalowCredentialHome): SealedRecordStore {
  const secrets = home.deploymentSecrets;
  const guaranteed = home.mode === 'local' && home.capabilities.personalMachine && secrets.writable;

  async function current(name: string) {
    const text = await secrets.read(name);
    return text === undefined || text === '' ? undefined : { text, revision: textRevision(text) };
  }

  return {
    writable: guaranteed,
    versioned: guaranteed,
    read: current,
    async write(name, text, expectedRevision) {
      // The credential store refuses first; a direct caller must not read this as a lost race.
      if (!guaranteed) throw new Error('This home cannot commit a conditional write.');
      const previous = writeQueues.get(secrets) ?? Promise.resolve();
      const turn = previous.then(async () => {
        const stored = await current(name);
        if ((stored === undefined ? null : stored.revision) !== expectedRevision)
          return { outcome: 'conflict' } as const;
        await secrets.write(name, text);
        return { outcome: 'committed', revision: textRevision(text) } as const;
      });
      // A failed write must not stall the writes queued behind it.
      writeQueues.set(
        secrets,
        turn.catch(() => undefined),
      );
      return turn;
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
 * workspace, is refused rather than guessed at.
 */
export function createBungalowLegacyReader(
  home: BungalowCredentialHome,
  options: {
    readonly ownerId: string;
    readonly keyFor: LegacyCredentialAccess['keyFor'];
    readonly translate?: LegacyCredentialAccess['translate'];
  },
): LegacyCredentialAccess {
  return {
    ownerId: options.ownerId,
    keyFor: options.keyFor,
    ...(options.translate === undefined ? {} : { translate: options.translate }),
    async read(secretName) {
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
    },
  };
}
