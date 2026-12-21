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

export interface KnownIdentity {
  readonly account: string;
  readonly revision: string;
  readonly billing: CodexBilling;
  readonly executableVersion: string;
}

export function known(identity: CodexCatalogIdentity, release: string): KnownIdentity | undefined {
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

export function keyOf(identity: KnownIdentity, release: string): string {
  return JSON.stringify([
    release,
    identity.billing,
    digestOf(identity.account),
    digestOf(identity.revision),
  ]);
}

const MAXIMUM_MODELS = 1000;

/**
 * Reads a catalog file strictly. Anything but exactly the shape the store writes (malformed,
 * truncated, extra keys, a model listed twice) is `undefined`, never a partial catalog.
 */
function parseCodexModelCatalog(text: string):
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
 * the identity it is given, so a second store on the same file, or a changed account, revision,
 * release or billing mode, can never select a model another identity saved. The file's layout is
 * private to this package.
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

/** Every visible model across all pages, in first-seen order. A repeated page cursor is an error. */
export async function listCodexModels(
  client: { listModels(cursor?: string): Promise<ModelListResponse> },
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
