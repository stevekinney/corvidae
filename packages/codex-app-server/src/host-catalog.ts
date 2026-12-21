import {
  createCodexModelStore,
  keyOf,
  known,
  listCodexModels,
  type CodexBilling,
  type CodexCatalogIdentity,
  type CodexModelChoice,
  type KnownIdentity,
} from './host-catalog-store.ts';
import type { ModelListResponse } from './protocol/v2/ModelListResponse.ts';
import { PINNED_CODEX_VERSION } from './version.ts';

/** The part of a client that lists models. */
export interface CodexModelSource {
  listModels(cursor?: string): Promise<ModelListResponse>;
  close(): Promise<void>;
}

/** What a catalog read or refresh settled with. Only `cached` and `fresh` carry models. */
export type CodexCatalogResult =
  | { readonly status: 'unavailable' | 'stale'; readonly models: readonly [] }
  | {
      readonly status: 'cached' | 'fresh';
      readonly models: readonly CodexModelChoice[];
      readonly release: string;
      readonly executableVersion: string;
      readonly billing: CodexBilling;
    };

export interface CodexModelCatalogOptions<Client extends CodexModelSource> {
  /** Where the catalog is saved. */
  readonly file: string;
  /** The identity as it is right now: the credential revision, the binary and the account. */
  readonly identify: () => Promise<CodexCatalogIdentity>;
  /** Starts a client for exactly this identity. Called only once the executable is the pinned release. */
  readonly connect: (identity: {
    readonly account: string;
    readonly revision: string;
    readonly billing: CodexBilling;
    readonly executableVersion: string;
  }) => Promise<Client>;
  readonly release?: string;
}

export interface CodexModelCatalog {
  /** The saved catalog, when it belongs to the identity right now. */
  restore(): Promise<CodexCatalogResult>;
  /** The saved model with this id, checked against the file and the identity at the time of the call. */
  select(model: string): Promise<CodexModelChoice | undefined>;
  /**
   * Lists models from a client started for the current identity and saves them. Calls for the same
   * identity share one client. Aborting `signal` rejects this caller; the client is closed once no
   * caller is left. Models are saved only if the identity is unchanged after listing.
   */
  refresh(options?: { readonly signal?: AbortSignal }): Promise<CodexCatalogResult>;
}

interface Flight {
  readonly promise: Promise<CodexCatalogResult>;
  readonly controller: AbortController;
  waiters: number;
  settled: boolean;
}

/** `promise`, or a rejection with the signal's reason as soon as it aborts. The listener never outlives the wait. */
function until<Value>(promise: Promise<Value>, signal: AbortSignal | undefined): Promise<Value> {
  if (signal === undefined) return promise;
  return new Promise<Value>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export function createCodexModelCatalog<Client extends CodexModelSource>(
  options: CodexModelCatalogOptions<Client>,
): CodexModelCatalog {
  // The options are read once, so a caller that changes the object later changes nothing here.
  const { file, identify: currentIdentity, connect } = options;
  const release = options.release ?? PINNED_CODEX_VERSION;
  const store = createCodexModelStore(file, release);
  const flights = new Map<string, Flight>();

  async function run(identity: KnownIdentity, signal: AbortSignal): Promise<CodexCatalogResult> {
    signal.throwIfAborted();
    const client = await connect(identity);
    const closeOnAbort = () => void client.close().catch(() => undefined);
    signal.addEventListener('abort', closeOnAbort, { once: true });
    try {
      signal.throwIfAborted();
      let models: CodexModelChoice[];
      try {
        models = await listCodexModels(client, signal);
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        throw error;
      }
      signal.throwIfAborted();
      const now = known(await currentIdentity(), release);
      signal.throwIfAborted();
      if (now === undefined || keyOf(now, release) !== keyOf(identity, release)) {
        return { status: 'stale', models: [] };
      }
      await store.write(identity, models);
      return {
        status: 'fresh',
        models,
        release,
        executableVersion: identity.executableVersion,
        billing: identity.billing,
      };
    } finally {
      signal.removeEventListener('abort', closeOnAbort);
      await client.close();
    }
  }

  return {
    async restore() {
      const identity = known(await currentIdentity(), release);
      if (identity === undefined) return { status: 'unavailable', models: [] };
      const models = await store.read(identity);
      if (models === undefined) return { status: 'unavailable', models: [] };
      return {
        status: 'cached',
        models,
        release,
        executableVersion: identity.executableVersion,
        billing: identity.billing,
      };
    },
    async select(model) {
      const identity = known(await currentIdentity(), release);
      if (identity === undefined) return undefined;
      const models = await store.read(identity);
      return models?.find((choice) => choice.model === model);
    },
    async refresh({ signal } = {}) {
      signal?.throwIfAborted();
      const identity = known(await currentIdentity(), release);
      signal?.throwIfAborted();
      if (identity === undefined) return { status: 'unavailable', models: [] };
      const key = keyOf(identity, release);
      let flight = flights.get(key);
      if (flight === undefined) {
        const controller = new AbortController();
        const promise = run(identity, controller.signal);
        const created: Flight = { promise, controller, waiters: 0, settled: false };
        flight = created;
        flights.set(key, created);
        // The flight's own outcome belongs to its callers; this only records that it is over.
        void (async () => {
          try {
            await promise;
          } catch {
            // Reported to each caller through `promise`.
          }
          created.settled = true;
          if (flights.get(key) === created) flights.delete(key);
        })();
      }
      const joined = flight;
      joined.waiters += 1;
      try {
        return await until(joined.promise, signal);
      } finally {
        joined.waiters -= 1;
        if (joined.waiters === 0 && !joined.settled) {
          if (flights.get(key) === joined) flights.delete(key);
          joined.controller.abort(new DOMException('The refresh was cancelled.', 'AbortError'));
        }
      }
    },
  };
}
