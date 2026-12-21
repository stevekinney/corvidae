import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createCodexModelStore,
  listCodexModels,
  type CodexCatalogIdentity,
} from './host-catalog-store.ts';
import { createCodexModelCatalog, type CodexModelSource } from './host-catalog.ts';
import type { ModelListResponse } from './protocol/v2/ModelListResponse.ts';
import { PINNED_CODEX_VERSION } from './version.ts';

let directory: string;
let file: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'codex-catalog-'));
  file = join(directory, 'models.json');
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

const identity: CodexCatalogIdentity = {
  account: 'account-alpha',
  revision: 'revision-one',
  billing: 'plan-token',
  executableVersion: PINNED_CODEX_VERSION,
};
const alpha = [{ model: 'gpt-alpha', displayName: 'Alpha' }];

function model(id: string, hidden = false): ModelListResponse['data'][number] {
  return { id, model: id, displayName: id.toUpperCase(), hidden } as never;
}

function page(ids: string[], nextCursor: string | null, hidden: string[] = []): ModelListResponse {
  return {
    data: [...ids.map((id) => model(id)), ...hidden.map((id) => model(id, true))],
    nextCursor,
  };
}

test('a saved catalog is selected only for exactly the account, release and billing it was saved for', async () => {
  const store = createCodexModelStore(file);
  expect(await store.write(identity, alpha)).toBe(true);
  expect(await store.read(identity)).toEqual(alpha);
  // A second store on the same file reads the same state: the file is the owner, not the object.
  expect(await createCodexModelStore(file).read(identity)).toEqual(alpha);
  // One field differs at a time, each with a distinct value.
  expect(await store.read({ ...identity, account: 'account-beta' })).toBeUndefined();
  expect(await store.read({ ...identity, billing: 'api-key' })).toBeUndefined();
  expect(await createCodexModelStore(file, '0.0.1').read(identity)).toBeUndefined();
  expect(
    await createCodexModelStore(file, '0.0.1').read({ ...identity, executableVersion: '0.0.1' }),
  ).toBeUndefined();
});

test('an unknown identity reads nothing and writes nothing', async () => {
  const store = createCodexModelStore(file);
  for (const unknown of [
    { ...identity, account: undefined },
    { ...identity, account: '' },
    { ...identity, billing: undefined },
    { ...identity, executableVersion: undefined },
    { ...identity, executableVersion: '0.0.1' },
  ]) {
    expect(await store.write(unknown, alpha)).toBe(false);
  }
  expect(await readdir(directory)).toEqual([]);
  await store.write(identity, alpha);
  expect(await store.read({ ...identity, account: undefined })).toBeUndefined();
});

test('a rewrite for another account replaces the earlier entry, so the earlier account selects nothing', async () => {
  const store = createCodexModelStore(file);
  await store.write(identity, alpha);
  await store.write({ ...identity, account: 'account-beta' }, [
    { model: 'gpt-beta', displayName: 'Beta' },
  ]);
  expect(await store.read(identity)).toBeUndefined();
  expect(await store.read({ ...identity, account: 'account-beta' })).toEqual([
    { model: 'gpt-beta', displayName: 'Beta' },
  ]);
  expect(await readdir(directory)).toEqual(['models.json']);
});

test('the file holds no account label in the clear', async () => {
  await createCodexModelStore(file).write(identity, alpha);
  const text = await readFile(file, 'utf8');
  expect(text).not.toContain('account-alpha');
  expect(JSON.parse(text)).toMatchObject({ release: PINNED_CODEX_VERSION, billing: 'plan-token' });
});

test('malformed, truncated and contradictory catalog files select nothing', async () => {
  const store = createCodexModelStore(file);
  await store.write(identity, alpha);
  const good = await readFile(file, 'utf8');
  const parsed = JSON.parse(good) as Record<string, unknown>;
  const variants: string[] = [
    '',
    good.slice(0, good.length - 7),
    'null',
    '[]',
    JSON.stringify({ ...parsed, extra: 1 }),
    JSON.stringify({ ...parsed, billing: 'other' }),
    JSON.stringify({ ...parsed, account: 'not-a-digest' }),
    JSON.stringify({ ...parsed, revision: 'not-a-digest' }),
    JSON.stringify({ ...parsed, revision: undefined }),
    JSON.stringify({ ...parsed, release: 7 }),
    JSON.stringify({ ...parsed, models: 'gpt' }),
    JSON.stringify({ ...parsed, models: [{ model: 'a', displayName: 'A', extra: true }] }),
    JSON.stringify({ ...parsed, models: [{ model: '', displayName: 'A' }] }),
    JSON.stringify({ ...parsed, models: [{ model: 'a' }] }),
    // The same model twice under two names contradicts itself.
    JSON.stringify({
      ...parsed,
      models: [
        { model: 'a', displayName: 'First' },
        { model: 'a', displayName: 'Second' },
      ],
    }),
  ];
  for (const variant of variants) {
    await writeFile(file, variant);
    expect(await store.read(identity)).toBeUndefined();
  }
  await rm(file);
  expect(await store.read(identity)).toBeUndefined();
});

test('listing follows every page, skips hidden models and refuses a repeated cursor', async () => {
  const pages = new Map([
    [undefined, page(['a'], 'next', ['secret'])],
    ['next', page(['b'], null)],
  ]);
  expect(
    await listCodexModels({ listModels: async (cursor) => pages.get(cursor) ?? page([], null) }),
  ).toEqual([
    { model: 'a', displayName: 'A' },
    { model: 'b', displayName: 'B' },
  ]);
  const loop = await rejectionOf(listCodexModels({ listModels: async () => page(['a'], 'same') }));
  expect((loop as Error).message).toBe('Codex repeated a model list page.');
  const controller = new AbortController();
  controller.abort(new Error('cancelled'));
  expect(
    await rejectionOf(
      listCodexModels({ listModels: async () => page([], null) }, controller.signal),
    ),
  ).toBe(controller.signal.reason);
});

test('a public model descriptor carries no daemon detail: no executable path, home, process id or version', async () => {
  const daemonDetails = {
    executablePath: '/opt/daemon-secret-path/bin/codex',
    codexHome: '/home/daemon-secret-home/.codex',
    pid: 424242,
    serverVersion: '7.7.7-daemon-internal',
  };
  const entry = { ...model('gpt-alpha'), ...daemonDetails };
  const source: CodexModelSource = {
    listModels: async () => ({ data: [entry], nextCursor: null }) as never,
    close: async () => undefined,
  };
  const catalog = createCodexModelCatalog({
    file,
    identify: async () => identity,
    connect: async () => source,
  });
  const result = await catalog.refresh();
  expect(result.models).toEqual([{ model: 'gpt-alpha', displayName: 'GPT-ALPHA' }]);
  const published = JSON.stringify([result.models, await catalog.select('gpt-alpha')]);
  const saved = await readFile(file, 'utf8');
  for (const detail of Object.values(daemonDetails)) {
    expect(published).not.toContain(String(detail));
    expect(saved).not.toContain(String(detail));
  }
});

interface Fixture {
  readonly clients: FakeSource[];
  readonly connected: unknown[];
  current: CodexCatalogIdentity;
  /** Holds each source's first page until released. */
  gate: PromiseWithResolvers<void> | undefined;
}

class FakeSource implements CodexModelSource {
  closes = 0;
  constructor(
    readonly fixture: Fixture,
    readonly ids: string[],
  ) {}
  async listModels(): Promise<ModelListResponse> {
    await this.fixture.gate?.promise;
    if (this.closes > 0) throw new Error('closed');
    return page(this.ids, null);
  }
  async close(): Promise<void> {
    this.closes += 1;
  }
}

function catalogFixture(ids: string[] = ['gpt-alpha']) {
  const fixture: Fixture = { clients: [], connected: [], current: identity, gate: undefined };
  const catalog = createCodexModelCatalog({
    file,
    identify: async () => fixture.current,
    connect: async (resolved) => {
      fixture.connected.push(resolved);
      const source = new FakeSource(fixture, ids);
      fixture.clients.push(source);
      return source;
    },
  });
  return { fixture, catalog };
}

test('a refresh saves the catalog, reports the release and billing, and closes its client', async () => {
  const { fixture, catalog } = catalogFixture();
  expect(await catalog.restore()).toEqual({ status: 'unavailable', models: [] });
  const result = await catalog.refresh();
  expect(result).toEqual({
    status: 'fresh',
    models: [{ model: 'gpt-alpha', displayName: 'GPT-ALPHA' }],
    release: PINNED_CODEX_VERSION,
    executableVersion: PINNED_CODEX_VERSION,
    billing: 'plan-token',
  });
  expect(fixture.clients.map((client) => client.closes)).toEqual([1]);
  const selected = await catalog.select('gpt-alpha');
  expect(selected?.displayName).toBe('GPT-ALPHA');
  const restored = await catalog.restore();
  expect(restored.status).toBe('cached');
});

test('a refresh for an unknown or incompatible identity connects nothing', async () => {
  const { fixture, catalog } = catalogFixture();
  for (const unknown of [
    { ...identity, executableVersion: '0.0.1' },
    { ...identity, executableVersion: undefined },
    { ...identity, billing: undefined },
    { ...identity, account: undefined },
  ]) {
    fixture.current = unknown;
    expect(await catalog.refresh()).toEqual({ status: 'unavailable', models: [] });
  }
  expect(fixture.connected).toEqual([]);
  expect(await readdir(directory)).toEqual([]);
});

test('models saved for another account, billing mode or release never select, even after a restore', async () => {
  const { fixture, catalog } = catalogFixture();
  await catalog.refresh();
  fixture.current = { ...identity, account: 'account-beta' };
  expect(await catalog.select('gpt-alpha')).toBeUndefined();
  const restored = await catalog.restore();
  expect(restored.status).toBe('unavailable');
  fixture.current = { ...identity, billing: 'api-key' };
  expect(await catalog.select('gpt-alpha')).toBeUndefined();
  fixture.current = identity;
  const reselected = await catalog.select('gpt-alpha');
  expect(reselected?.model).toBe('gpt-alpha');
  // A new catalog object on the same file agrees with the file, not with the first object.
  const other = createCodexModelCatalog({
    file,
    release: '0.0.1',
    identify: async () => ({ ...identity, executableVersion: '0.0.1' }),
    connect: async () => {
      throw new Error('must not connect');
    },
  });
  expect(await other.select('gpt-alpha')).toBeUndefined();
});

test('a refresh whose account changes while it lists saves nothing', async () => {
  const { fixture, catalog } = catalogFixture();
  fixture.gate = Promise.withResolvers<void>();
  const refreshing = catalog.refresh();
  await waitUntil(() => fixture.clients.length === 1, { message: 'the refresh to connect' });
  fixture.current = { ...identity, account: 'account-beta' };
  fixture.gate.resolve();
  expect(await refreshing).toEqual({ status: 'stale', models: [] });
  expect(await readdir(directory)).toEqual([]);
  expect(fixture.clients[0]?.closes).toBe(1);
  fixture.current = identity;
  expect(await catalog.select('gpt-alpha')).toBeUndefined();
});

test('a refresh whose billing mode changes while it lists saves nothing', async () => {
  const { fixture, catalog } = catalogFixture();
  fixture.gate = Promise.withResolvers<void>();
  const refreshing = catalog.refresh();
  await waitUntil(() => fixture.clients.length === 1, { message: 'the refresh to connect' });
  fixture.current = { ...identity, billing: 'api-key' };
  fixture.gate.resolve();
  const outcome = await refreshing;
  expect(outcome.status).toBe('stale');
  expect(await readdir(directory)).toEqual([]);
});

test('concurrent refreshes for one identity share one client', async () => {
  const { fixture, catalog } = catalogFixture();
  fixture.gate = Promise.withResolvers<void>();
  const first = catalog.refresh();
  const second = catalog.refresh();
  await waitUntil(() => fixture.clients.length >= 1, { message: 'the refresh to connect' });
  fixture.gate.resolve();
  const [firstResult, secondResult] = await Promise.all([first, second]);
  expect(firstResult.status).toBe('fresh');
  expect(secondResult.status).toBe('fresh');
  expect(fixture.connected).toHaveLength(1);
});

test('cancelling the only caller closes the client and saves nothing', async () => {
  const { fixture, catalog } = catalogFixture();
  fixture.gate = Promise.withResolvers<void>();
  const controller = new AbortController();
  const refreshing = rejectionOf(catalog.refresh({ signal: controller.signal }));
  await waitUntil(() => fixture.clients.length === 1, { message: 'the refresh to connect' });
  controller.abort();
  const error = await refreshing;
  expect((error as Error).name).toBe('AbortError');
  await waitUntil(() => (fixture.clients[0]?.closes ?? 0) >= 1, { message: 'the client to close' });
  fixture.gate.resolve();
  expect(await readdir(directory)).toEqual([]);
  // A new refresh starts a new client rather than joining the cancelled one.
  fixture.gate = undefined;
  const renewed = await catalog.refresh();
  expect(renewed.status).toBe('fresh');
  expect(fixture.clients).toHaveLength(2);
});

test('cancelling one of two callers leaves the other running to completion', async () => {
  const { fixture, catalog } = catalogFixture();
  fixture.gate = Promise.withResolvers<void>();
  const controller = new AbortController();
  const cancelled = rejectionOf(catalog.refresh({ signal: controller.signal }));
  const staying = catalog.refresh();
  await waitUntil(() => fixture.clients.length === 1, { message: 'the refresh to connect' });
  controller.abort();
  expect((await cancelled) as Error).toBeInstanceOf(Error);
  expect(fixture.clients[0]?.closes).toBe(0);
  fixture.gate.resolve();
  const stayed = await staying;
  expect(stayed.status).toBe('fresh');
  expect(fixture.connected).toHaveLength(1);
});

test('cancelling while the client is still connecting closes it once it arrives and saves nothing', async () => {
  const fixture: Fixture = { clients: [], connected: [], current: identity, gate: undefined };
  const arrival = Promise.withResolvers<void>();
  const catalog = createCodexModelCatalog({
    file,
    identify: async () => identity,
    connect: async () => {
      fixture.connected.push(identity);
      await arrival.promise;
      const source = new FakeSource(fixture, ['gpt-alpha']);
      fixture.clients.push(source);
      return source;
    },
  });
  const controller = new AbortController();
  const refreshing = rejectionOf(catalog.refresh({ signal: controller.signal }));
  await waitUntil(() => fixture.connected.length === 1, { message: 'the connection to begin' });
  controller.abort();
  const error = await refreshing;
  expect((error as Error).name).toBe('AbortError');
  arrival.resolve();
  await waitUntil(() => fixture.clients.length === 1 && fixture.clients[0]?.closes === 1, {
    message: 'the late client to be closed once',
  });
  expect(await readdir(directory)).toEqual([]);
});

test('a catalog saved under another credential revision is never selected', async () => {
  const store = createCodexModelStore(file);
  await store.write(identity, alpha);
  expect(await store.read({ ...identity, revision: 'revision-two' })).toBeUndefined();
  expect(await store.read({ ...identity, revision: undefined })).toBeUndefined();
  expect(await store.read({ ...identity, revision: '' })).toBeUndefined();
  expect(await store.write({ ...identity, revision: undefined }, alpha)).toBe(false);
  expect(await store.read(identity)).toEqual(alpha);
  const text = await readFile(file, 'utf8');
  expect(text).not.toContain('revision-one');
});

test('a rotated credential misses the cache a refresh saved', async () => {
  const { fixture, catalog } = catalogFixture();
  await catalog.refresh();
  fixture.current = { ...identity, revision: 'revision-two' };
  expect(await catalog.select('gpt-alpha')).toBeUndefined();
  const restored = await catalog.restore();
  expect(restored.status).toBe('unavailable');
});

test('a catalog of more models than the cap is ignored', async () => {
  await createCodexModelStore(file).write(identity, alpha);
  const base = await readFile(file, 'utf8');
  const withModels = (count: number) =>
    JSON.stringify({
      ...(JSON.parse(base) as Record<string, unknown>),
      models: Array.from({ length: count }, (_, index) => ({
        model: `model-${index}`,
        displayName: `Model ${index}`,
      })),
    });
  const store = createCodexModelStore(file);
  await writeFile(file, withModels(1000));
  expect(await store.read(identity)).toHaveLength(1000);
  await writeFile(file, withModels(1001));
  expect(await store.read(identity)).toBeUndefined();
});

test('the caller changing its models or identity after write is called changes nothing that is saved', async () => {
  const store = createCodexModelStore(file);
  const models = [{ model: 'gpt-alpha', displayName: 'Alpha' }];
  const mutable: { -readonly [Key in keyof CodexCatalogIdentity]: CodexCatalogIdentity[Key] } = {
    ...identity,
  };
  const writing = store.write(mutable, models);
  models[0] = { model: 'gpt-other', displayName: 'Other' };
  models.push({ model: 'gpt-extra', displayName: 'Extra' });
  mutable.account = 'account-beta';
  expect(await writing).toBe(true);
  expect(await store.read(identity)).toEqual([{ model: 'gpt-alpha', displayName: 'Alpha' }]);
  expect(await store.read({ ...identity, account: 'account-beta' })).toBeUndefined();
});

/** An identify that holds its `gatedCall`th call until released, and counts every call. */
function gatedIdentify(gatedCall: number) {
  const gate = Promise.withResolvers<void>();
  const state = { calls: 0 };
  return {
    gate,
    state,
    identify: async (): Promise<CodexCatalogIdentity> => {
      state.calls += 1;
      if (state.calls === gatedCall) await gate.promise;
      return identity;
    },
  };
}

test('cancelling while the identity is first read connects nothing, however late the read finishes', async () => {
  const held = gatedIdentify(1);
  const connected: unknown[] = [];
  const catalog = createCodexModelCatalog({
    file,
    identify: held.identify,
    connect: async (resolved) => {
      connected.push(resolved);
      return new FakeSource({ clients: [], connected: [], current: identity, gate: undefined }, []);
    },
  });
  const controller = new AbortController();
  const refreshing = rejectionOf(catalog.refresh({ signal: controller.signal }));
  await waitUntil(() => held.state.calls === 1, { message: 'the identity read to begin' });
  controller.abort();
  held.gate.resolve();
  expect(((await refreshing) as Error).name).toBe('AbortError');
  expect(connected).toEqual([]);
});

test('cancelling while the identity is re-read after listing saves nothing', async () => {
  const held = gatedIdentify(2);
  const fixture: Fixture = { clients: [], connected: [], current: identity, gate: undefined };
  const catalog = createCodexModelCatalog({
    file,
    identify: held.identify,
    connect: async () => {
      const source = new FakeSource(fixture, ['gpt-alpha']);
      fixture.clients.push(source);
      return source;
    },
  });
  const controller = new AbortController();
  const refreshing = rejectionOf(catalog.refresh({ signal: controller.signal }));
  await waitUntil(() => held.state.calls === 2, { message: 'the second identity read to begin' });
  controller.abort();
  held.gate.resolve();
  expect(((await refreshing) as Error).name).toBe('AbortError');
  await waitUntil(() => fixture.clients[0]?.closes !== 0, { message: 'the client to close' });
  expect(await readdir(directory)).toEqual([]);
});

test('a refresh cancelled before it starts connects nothing', async () => {
  const { fixture, catalog } = catalogFixture();
  const controller = new AbortController();
  controller.abort();
  expect(
    (await rejectionOf(catalog.refresh({ signal: controller.signal }))) as Error,
  ).toBeInstanceOf(Error);
  expect(fixture.connected).toEqual([]);
});

test('a client that fails while listing is closed and the failure reaches the caller', async () => {
  const fixture: Fixture = { clients: [], connected: [], current: identity, gate: undefined };
  const failure = new Error('the child exited');
  const catalog = createCodexModelCatalog({
    file,
    identify: async () => identity,
    connect: async () => {
      const source = new FakeSource(fixture, []);
      source.listModels = async () => {
        throw failure;
      };
      fixture.clients.push(source);
      return source;
    },
  });
  expect(await rejectionOf(catalog.refresh())).toBe(failure);
  expect(fixture.clients[0]?.closes).toBe(1);
  expect(await readdir(directory)).toEqual([]);
  expect((await rejectionOf(catalog.refresh())) as Error).toBe(failure);
});
