/**
 * COR-3421 — a schedule a plugin’s `start` creates is the deployment’s. Only the host `start` is
 * handed says so, only until that `start` settles, and nothing a caller sends can.
 */
import { definePlugin, type PluginHost } from '@lostgradient/interborough-plugin';
import { MemoryStorage } from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { afterEach, describe, expect, it } from 'bun:test';

import {
  ALICE,
  DEPLOYMENT,
  EDITOR_KEYS,
  type EditorWorld,
  openEditorWorld,
  person,
  UNKNOWN,
} from './testing/definition-editor-bureau.test-support.ts';
import { listedPlugins } from './testing/plugin-listing.test-support.ts';

const worlds: EditorWorld[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.dispose();
});

const schedule = { agentName: 'writer', input: 'Tick.', spec: '1h' };

interface Hosts {
  /** The host of the setup context, which a tool or callback holds. */
  readonly context: PluginHost;
  /** The host `start` is handed. */
  readonly start: PluginHost;
}

/** A Bureau with plugin `p`, whose `start` runs `during`, once it has settled. */
async function boot(
  during: (hosts: Hosts) => Promise<void> = async () => {},
  storage = new MemoryStorage(),
) {
  let context: PluginHost | undefined;
  let started: PluginHost | undefined;
  const plugin = definePlugin({
    name: 'p',
    version: '1.0.0',
    description: 'Creates schedules.',
    setup: async ({ host }) => {
      context = host;
      return {
        start: async (given) => {
          started = given;
          await during({ context: host, start: given });
        },
      };
    },
  });
  const world = await openEditorWorld({
    storage,
    overrides: {
      plugins: [{ descriptor: plugin, source: 'package', location: '@example/p' }],
    },
  });
  worlds.push(world);
  await world.bureau.plugins.ready();
  const hosts: Hosts = { context: context!, start: started! };
  const editorOf = (id: string) => world.editorOf({ kind: 'schedule', id });
  return { world, storage, hosts, editorOf };
}

const scheduleRecords = async (world: EditorWorld) =>
  Array.fromAsync(world.storage.scan(`${EDITOR_KEYS}schedule:`), ([, bytes]) =>
    new TextDecoder().decode(bytes),
  );

describe('a schedule a plugin creates', () => {
  it('is the deployment’s when its start creates it, and stored as that', async () => {
    let id = '';
    const { world, editorOf } = await boot(async ({ start }) => {
      id = (await start.schedules.create(schedule))!.id;
    });
    expect(await editorOf(id)).toEqual(DEPLOYMENT);
    const [record, ...others] = await scheduleRecords(world);
    expect(others).toEqual([]);
    expect(record).toContain('"editor":{"by":"deployment"}');
  });

  it('is nobody’s through the context host during start, as a tool or timer creates it', async () => {
    let id = '';
    const { editorOf } = await boot(async ({ context }) => {
      // What a callback the plugin set up during `start` holds, run while `start` still waits.
      const later = Promise.withResolvers<void>();
      const callback = later.promise.then(() => context.schedules.create(schedule));
      later.resolve();
      id = (await callback)!.id;
    });
    expect(await editorOf(id)).toEqual(UNKNOWN);
  });

  // The limit: what holds the host `start` was handed cannot be told from `start` while it runs.
  it('is the deployment’s when a callback holding start’s host runs before start settles', async () => {
    let id = '';
    const { editorOf } = await boot(async ({ start }) => {
      const later = Promise.withResolvers<void>();
      const callback = later.promise.then(() => start.schedules.create(schedule));
      later.resolve();
      id = (await callback)!.id;
    });
    expect(await editorOf(id)).toEqual(DEPLOYMENT);
  });

  it('is nobody’s through either host once start has settled', async () => {
    const { hosts, editorOf } = await boot();
    for (const host of [hosts.start, hosts.context]) {
      expect(await editorOf((await host.schedules.create(schedule))!.id)).toEqual(UNKNOWN);
    }
  });

  it('is nobody’s once another plugin’s start is the one running', async () => {
    let first: PluginHost | undefined;
    let id = '';
    const earlier = definePlugin({
      name: 'earlier',
      version: '1.0.0',
      description: 'Keeps the host its start was handed.',
      setup: async () => ({
        start: async (given) => {
          first = given;
        },
      }),
    });
    const later = definePlugin({
      name: 'later',
      version: '1.0.0',
      description: 'Creates with the earlier one.',
      setup: async () => ({
        start: async () => {
          id = (await first!.schedules.create(schedule))!.id;
        },
      }),
    });
    const world = await openEditorWorld({
      overrides: {
        plugins: [earlier, later].map((descriptor) => ({
          descriptor,
          source: 'package' as const,
          location: `@example/${descriptor.name}`,
        })),
      },
    });
    worlds.push(world);
    await world.bureau.plugins.ready();
    expect(await world.editorOf({ kind: 'schedule', id })).toEqual(UNKNOWN);
  });

  it('keeps the deployment when a start fails after it committed', async () => {
    let id = '';
    const { world, editorOf } = await boot(async ({ start }) => {
      id = (await start.schedules.create(schedule))!.id;
      throw new Error('the start failed');
    });
    const [listed] = await listedPlugins(world.bureau);
    expect(listed!.problems[0]!.code).toBe('start-failed');
    expect(await editorOf(id)).toEqual(DEPLOYMENT);
  });

  it('leaves no record for a schedule a failed start did not commit', async () => {
    const storage = new MemoryStorage();
    const { world } = await boot(async ({ start }) => {
      // The engine's own write is refused and every other write goes through, the editor's
      // included, so a record made ahead of the commit would stay.
      const batch = storage.batch.bind(storage);
      const conditional = storage.conditionalBatch.bind(storage);
      const put = storage.put.bind(storage);
      const aborted = () => Promise.reject(new Error('the start was aborted'));
      const ofSchedule = (operations: readonly { readonly key: string }[]) =>
        operations.some(({ key }) => key.startsWith('sch'));
      storage.batch = (operations) => (ofSchedule(operations) ? aborted() : batch(operations));
      storage.conditionalBatch = (conditions, operations) =>
        ofSchedule(operations) ? aborted() : conditional(conditions, operations);
      storage.put = (key, value) => (key.startsWith('sch') ? aborted() : put(key, value));
      const refused = await rejectionOf(start.schedules.create(schedule));
      Object.assign(storage, { batch, conditionalBatch: conditional, put });
      throw refused;
    }, storage);
    const [listed] = await listedPlugins(world.bureau);
    expect(listed!.problems[0]!.code).toBe('start-failed');
    expect((await world.bureau.schedules.list())!.items).toEqual([]);
    expect(await scheduleRecords(world)).toEqual([]);
  });

  it('becomes the editor’s who changes it, and the next start names only what it creates', async () => {
    const created: string[] = [];
    const create = async ({ start }: Hosts) => {
      created.push((await start.schedules.create(schedule))!.id);
    };
    const storage = new MemoryStorage();
    const first = await boot(create, storage);
    const [id] = created;
    await first.world.bureau.schedules.update(id!, { spec: '2h' }, { actor: { principal: ALICE } });
    expect(await first.editorOf(id!)).toEqual(person(ALICE));
    await first.world.dispose();

    const next = await boot(create, storage);
    expect(created).toHaveLength(2);
    expect(await next.editorOf(created[1]!)).toEqual(DEPLOYMENT);
    expect(await next.editorOf(id!)).toEqual(person(ALICE));
  });
});

describe('what a caller sends', () => {
  it('cannot name the deployment, by an actor or a field of the definition', async () => {
    const { world, editorOf } = await boot();
    const forged = {
      ...schedule,
      editor: { by: 'deployment' },
      by: 'deployment',
      atStartup: true,
      source: 'p',
    };
    const options = { actor: { principal: 'deployment' }, atStartup: true, source: 'p' };
    const { id } = (await world.bureau.schedules.create(forged, options))!;
    expect(await editorOf(id)).toEqual(person('deployment'));
    const anonymous = (await world.bureau.schedules.create(forged))!;
    expect(await editorOf(anonymous.id)).toEqual(UNKNOWN);
  });

  it('cannot name it through the plugin host’s own create after start', async () => {
    const { hosts, editorOf } = await boot();
    const forged = { ...schedule, editor: { by: 'deployment' }, atStartup: true };
    const create = hosts.start.schedules.create as (...given: unknown[]) => Promise<{ id: string }>;
    const created = await create(forged, { atStartup: true }, true);
    expect(await editorOf(created.id)).toEqual(UNKNOWN);
  });
});
