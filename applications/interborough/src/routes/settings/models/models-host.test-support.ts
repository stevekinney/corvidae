/**
 * A stand-in for the host's provider routes, for the Models page tests: it answers
 * `GET /host/providers`, `PUT /host/providers/<name>`, `PUT /host/catalog` and
 * `DELETE /host/providers/<name>` from state a test holds, records what it was sent, and sends every
 * other request on to the fetch underneath. The real routes are exercised against a real host in
 * `src/host/host-provider-changes.test.ts` and the Playwright suite.
 */
import type { CatalogEdit, ProviderModel } from '~/src/lib/host-providers.ts';
import { installFetchImplementation } from '~/src/lib/live-source/fetch.test-support.ts';

/** One request the stand-in answered. */
export type HostRequest = { method: string; path: string; body: unknown };

/** What the stand-in holds and how it answers a write. */
export type FakeHost = {
  /** The providers, by name, with whether each has a key. */
  keys: Record<string, boolean>;
  /**
   * The providers that declare no secret (a local Ollama): connected with no key saved, their
   * models offered at once (`hasKey: false, connected: true`).
   */
  keyless: string[];
  /** Providers whose models stay listed though none can run them now, as a limited plan's. */
  unready: string[];
  /** The catalog edits stored. */
  catalog: CatalogEdit[];
  /** The models each provider offers once it has a key, before the edits. */
  offered: Record<string, ProviderModel[]>;
  lockReason?: 'deployment';
  /** Makes the next write answer with this response instead of making the change. */
  refuseNext?: Response;
  /**
   * Holds the next key test until it is called, so a test can see the dialog while the test runs.
   * The test then answers as it would have.
   */
  holdTests?: boolean;
  /** Answers every key test with this result instead of judging the key. */
  testAnswer?: { ok: false; status?: number };
  /** Called with a held test's release function, in the order the tests arrived. */
  readonly heldTests: (() => void)[];
  /** Answers every read with this status and no body while set, as a host that is failing does. */
  readStatus?: number;
  /**
   * Answers every read after the first write with this status and no body while set: a host that
   * saved a key and then could not list its models. A save reads the committed revision first, so
   * that read has to be answered.
   */
  readStatusAfterWrite?: number;
  readonly requests: HostRequest[];
  /**
   * Answers the plan's routes (`/host/chatgpt*`) while set. What it leaves unanswered is the status
   * of a home nobody has signed in on.
   */
  chatgpt?: (method: string, path: string) => Response | undefined;
  /** Answers `GET /host/session` with this while set, as for a member who may do less. */
  session?: { subject: string; scopes: readonly string[] };
  restore(): void;
};

export function model(
  provider: string,
  name: string,
  extra: Partial<ProviderModel> = {},
): ProviderModel {
  return {
    provider,
    model: name,
    aliases: [],
    contextWindowTokens: 200_000,
    maxOutputTokens: 64_000,
    streaming: true,
    tools: true,
    structuredOutput: true,
    images: false,
    pricing: { inputPerMillionTokens: 3, outputPerMillionTokens: 15, currency: 'USD' },
    off: false,
    ...extra,
  };
}

function urlOf(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
}

/** The models offered now: each connected provider's, with the stored edits laid over them. */
function modelsOf(host: FakeHost): ProviderModel[] {
  const rows = [
    ...Object.entries(host.keys)
      .filter(([, connected]) => connected)
      .map(([name]) => name),
    ...host.keyless,
    ...host.unready,
  ].flatMap((name) => host.offered[name] ?? []);
  const shown = rows.map((row) => {
    const edit = host.catalog.find(
      (entry) =>
        entry.provider === row.provider &&
        (entry.model === row.model || row.aliases.includes(entry.model)),
    );
    return edit === undefined
      ? row
      : {
          ...row,
          off: edit.off === true,
          contextWindowTokens: edit.contextWindowTokens ?? row.contextWindowTokens,
        };
  });
  for (const edit of host.catalog) {
    if (edit.basedOn === undefined) continue;
    const base = rows.find((row) => row.provider === edit.provider && row.model === edit.basedOn);
    if (base !== undefined && !shown.some((row) => row.model === edit.model)) {
      shown.push({ ...base, model: edit.model, aliases: [], off: edit.off === true });
    }
  }
  return shown;
}

/** Installs the stand-in over the current `fetch`. Call `restore` before the layer underneath is restored. */
export function installFakeHost(initial: {
  keys: Record<string, boolean>;
  /** The providers that declare no secret; see {@link FakeHost.keyless}. */
  keyless?: string[];
  /** See {@link FakeHost.unready}. */
  unready?: string[];
  offered: Record<string, ProviderModel[]>;
  catalog?: CatalogEdit[];
  lockReason?: 'deployment';
}): FakeHost {
  const underneath = globalThis.fetch;
  const host: FakeHost = {
    keys: initial.keys,
    keyless: initial.keyless ?? [],
    unready: initial.unready ?? [],
    offered: initial.offered,
    catalog: initial.catalog ?? [],
    ...(initial.lockReason === undefined ? {} : { lockReason: initial.lockReason }),
    requests: [],
    heldTests: [],
    restore: () => undefined,
  };
  const restore = installFetchImplementation(async (input, init) => {
    const path = new URL(urlOf(input), 'http://localhost').pathname;
    if (path === '/host/session' && host.session !== undefined) return Response.json(host.session);
    if (path.startsWith('/host/chatgpt')) {
      const answered = host.chatgpt?.(init?.method ?? 'GET', path);
      if (answered !== undefined) return answered;
    }
    if (path === '/host/chatgpt' && (init?.method ?? 'GET') === 'GET') {
      return Response.json({
        available: host.lockReason !== 'deployment',
        pending: false,
        signedIn: false,
        models: [],
      });
    }
    if (!path.startsWith('/host/providers') && path !== '/host/catalog') {
      return underneath(input, init);
    }
    const method = init?.method ?? 'GET';
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    host.requests.push({ method, path, body });
    if (method === 'GET') {
      const failing =
        host.readStatus ??
        (host.requests.some((request) => request.method === 'PUT')
          ? host.readStatusAfterWrite
          : undefined);
      if (failing !== undefined) {
        return Response.json({ error: 'failed', message: '' }, { status: failing });
      }
      return Response.json({
        configurationRevision: JSON.stringify([host.keys, host.catalog]),
        providers: [
          ...Object.entries(host.keys).map(([name, hasKey]) => ({
            name,
            configured: hasKey,
            hasKey,
            connected: hasKey,
          })),
          ...host.keyless.map((name) => ({
            name,
            configured: false,
            hasKey: false,
            connected: true,
          })),
          ...host.unready.map((name) => ({
            name,
            configured: false,
            hasKey: false,
            connected: false,
            showModelsWhenUnavailable: true,
          })),
        ],
        catalog: host.catalog,
        models: modelsOf(host),
        ...(host.lockReason === undefined ? {} : { lockReason: host.lockReason }),
      });
    }
    if (method === 'POST' && path.endsWith('/test')) {
      const name = decodeURIComponent(path.slice('/host/providers/'.length, -'/test'.length));
      const apiKey = String(
        Reflect.get(typeof body === 'object' && body !== null ? body : {}, 'apiKey'),
      );
      if (host.holdTests === true) {
        await new Promise<void>((resolve) => host.heldTests.push(resolve));
      }
      if (init?.signal?.aborted === true) throw new DOMException('Stopped', 'AbortError');
      if (host.testAnswer !== undefined) return Response.json(host.testAnswer);
      if (apiKey.includes('rejected-key')) return Response.json({ ok: false, status: 401 });
      return Response.json({ ok: true, models: (host.offered[name] ?? []).length });
    }
    if (host.refuseNext !== undefined) {
      const refusal = host.refuseNext;
      delete host.refuseNext;
      return refusal;
    }
    const record = typeof body === 'object' && body !== null ? body : {};
    if (path === '/host/catalog') {
      // The real host compares the base under its configuration queue and refuses a mismatch.
      const base = Reflect.get(record, 'base') as CatalogEdit[] | undefined;
      if (base !== undefined && JSON.stringify(base) !== JSON.stringify(host.catalog)) {
        return Response.json(
          {
            error: 'conflict',
            message: 'The model catalog changed after it was read, so nothing was saved.',
            catalog: host.catalog,
          },
          { status: 409 },
        );
      }
      host.catalog = Reflect.get(record, 'edits') as CatalogEdit[];
    } else if (method === 'DELETE') {
      host.keys[decodeURIComponent(path.slice('/host/providers/'.length))] = false;
    } else if (path !== '/host/providers/reload') {
      host.keys[decodeURIComponent(path.slice('/host/providers/'.length))] = true;
    }
    return Response.json({ providers: [], catalogRevision: 2 });
  });
  host.restore = restore;
  return host;
}
