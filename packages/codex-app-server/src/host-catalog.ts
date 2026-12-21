import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { CodexCredential } from './credential.ts';
import { CodexAppServerError } from './errors.ts';
import type { ModelListResponse } from './protocol/v2/ModelListResponse.ts';
import { PINNED_CODEX_VERSION } from './version.ts';

export type CodexBilling = CodexCredential['kind'];

/**
 * Who a model catalog belongs to. `account` is an opaque, non-secret label the host chooses (an
 * email address, a plan's account id); it is never a token and is stored only as a digest. A
 * missing `account`, `billing` or `executableVersion` means the identity is unknown, and an unknown
 * identity matches nothing. `revision` is an opaque, non-secret label that changes whenever the
 * credential does (a counter or a digest the host keeps, never the token): a catalog saved under
 * another revision is never selected.
 */
export interface CodexCatalogIdentity {
  readonly account: string | undefined;
  readonly revision: string | undefined;
  readonly billing: CodexBilling | undefined;
  readonly executableVersion: string | undefined;
}

export interface CodexModelChoice {
  readonly model: string;
  readonly displayName: string;
}

interface KnownIdentity {
  readonly account: string;
  readonly revision: string;
  readonly billing: CodexBilling;
  readonly executableVersion: string;
}

function known(identity: CodexCatalogIdentity, release: string): KnownIdentity | undefined {
  const { account, revision, billing, executableVersion } = identity;
  if (
    typeof account !== 'string' ||
    account === '' ||
    typeof revision !== 'string' ||
    revision === '' ||
    (billing !== 'api-key' && billing !== 'plan-token') ||
    executableVersion !== release
  ) {
    return undefined;
  }
  return { account, revision, billing, executableVersion };
}

function digestOf(value: string): string {
  return createHash('sha256').update('codex-model-catalog\0').update(value).digest('hex');
}

function keyOf(identity: KnownIdentity, release: string): string {
  return JSON.stringify([
    release,
    identity.billing,
    digestOf(identity.account),
    digestOf(identity.revision),
  ]);
}

const MAXIMUM_MODELS = 1000;

/**
 * Reads a catalog file strictly. Anything but exactly the shape this module writes (malformed,
 * truncated, extra keys, a model listed twice) is `undefined`, never a partial catalog.
 */
export function parseCodexModelCatalog(text: string):
  | {
      readonly release: string;
      readonly billing: CodexBilling;
      readonly account: string;
      readonly revision: string;
      readonly models: readonly CodexModelChoice[];
    }
  | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).toSorted();
  if (keys.join() !== 'account,billing,models,release,revision') return undefined;
  const { account, billing, models, release, revision } = record;
  if (
    typeof release !== 'string' ||
    typeof account !== 'string' ||
    !/^[0-9a-f]{64}$/u.test(account) ||
    typeof revision !== 'string' ||
    !/^[0-9a-f]{64}$/u.test(revision) ||
    (billing !== 'api-key' && billing !== 'plan-token') ||
    !Array.isArray(models) ||
    models.length > MAXIMUM_MODELS
  ) {
    return undefined;
  }
  const seen = new Set<string>();
  const choices: CodexModelChoice[] = [];
  for (const entry of models as unknown[]) {
    if (typeof entry !== 'object' || entry === null) return undefined;
    const { model, displayName, ...rest } = entry as Record<string, unknown>;
    if (
      Object.keys(rest).length > 0 ||
      typeof model !== 'string' ||
      model === '' ||
      typeof displayName !== 'string' ||
      seen.has(model)
    ) {
      return undefined;
    }
    seen.add(model);
    choices.push({ model, displayName });
  }
  return { release, billing, account, revision, models: choices };
}

export interface CodexModelStore {
  /** The saved models when the file belongs to exactly this identity and release; otherwise `undefined`. */
  read(identity: CodexCatalogIdentity): Promise<readonly CodexModelChoice[] | undefined>;
  /** Saves `models` for `identity`. Returns `false`, writing nothing, when the identity is unknown. */
  write(identity: CodexCatalogIdentity, models: readonly CodexModelChoice[]): Promise<boolean>;
}

/**
 * The model catalog file is the one owner of what is cached: every `read` checks the file against
 * the identity it is given, so a second store on the same file, or a changed account, release or
 * billing mode, can never select a model another identity saved.
 */
export function createCodexModelStore(
  file: string,
  release: string = PINNED_CODEX_VERSION,
): CodexModelStore {
  return {
    async read(identity) {
      const current = known(identity, release);
      if (current === undefined) return undefined;
      let text: string;
      try {
        text = await readFile(file, 'utf8');
      } catch {
        return undefined;
      }
      const saved = parseCodexModelCatalog(text);
      if (
        saved === undefined ||
        saved.release !== release ||
        saved.billing !== current.billing ||
        saved.account !== digestOf(current.account) ||
        saved.revision !== digestOf(current.revision)
      ) {
        return undefined;
      }
      return saved.models;
    },
    async write(identity, models) {
      // The caller's identity and models are copied into the bytes before the first await.
      const current = known(identity, release);
      if (current === undefined) return false;
      const body = JSON.stringify({
        release,
        billing: current.billing,
        account: digestOf(current.account),
        revision: digestOf(current.revision),
        models: models.map(({ model, displayName }) => ({ model, displayName })),
      });
      const location = dirname(file);
      await mkdir(location, { recursive: true, mode: 0o700 });
      const temporary = join(location, `.models-${randomUUID()}.json`);
      try {
        await writeFile(temporary, body, { mode: 0o600, flag: 'wx' });
        await rename(temporary, file);
      } finally {
        await rm(temporary, { force: true });
      }
      return true;
    },
  };
}

/** The part of a client that lists models. */
export interface CodexModelSource {
  listModels(cursor?: string): Promise<ModelListResponse>;
  close(): Promise<void>;
}

/** Every visible model across all pages, in first-seen order. A repeated page cursor is an error. */
export async function listCodexModels(
  client: Pick<CodexModelSource, 'listModels'>,
  signal?: AbortSignal,
): Promise<CodexModelChoice[]> {
  const entries = new Map<string, CodexModelChoice>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    signal?.throwIfAborted();
    const page = await client.listModels(cursor);
    for (const model of page.data) {
      if (!model.hidden) {
        entries.set(model.model, { model: model.model, displayName: model.displayName });
      }
    }
    cursor = page.nextCursor ?? undefined;
    if (cursor !== undefined) {
      if (seen.has(cursor)) throw new CodexAppServerError('Codex repeated a model list page.');
      seen.add(cursor);
    }
  } while (cursor !== undefined);
  return [...entries.values()];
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
