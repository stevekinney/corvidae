/**
 * COR-3421 — the caller who is named is the one whose write committed, as they were when they
 * called: a lost race, a changed options object, a refused write and an unreadable record name
 * nobody else.
 */
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { hashDefinitionBytes } from './sources/definition-source.ts';
import { afterEach, describe, expect, it } from 'bun:test';

import type { DefinitionReference } from './definition-editor.ts';
import {
  agentDefinition,
  ALICE,
  BOB,
  EDITOR_KEYS,
  type EditorWorld,
  openEditorWorld,
  person,
  UNKNOWN,
  workflowDefinition,
} from './testing/definition-editor-bureau.test-support.ts';
import { createMemoryDefinitionSource } from './testing/memory-definition-source.test-support.ts';
import { layeredAgentSource } from './sources/layered-source.ts';
import { pluginLayer } from './sources/plugin-layer.ts';

const worlds: EditorWorld[] = [];
async function start(...options: Parameters<typeof openEditorWorld>) {
  const world = await openEditorWorld(...options);
  worlds.push(world);
  return world;
}
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.dispose();
});

const hookInput = {
  action: { type: 'webhook' as const, url: 'https://receiver.example/hook' },
  events: ['run.settled'],
};
const renaming = {
  overrides: { savedAgentRenameRecovery: { exclusiveSourceAndScheduleOwner: true as const } },
};
const journalKey = 'bureau-agent-id-rename:v1:researcher';
const renamerKey = `${EDITOR_KEYS}rename:researcher`;
const text = (bytes: Uint8Array | null | undefined) =>
  bytes === null || bytes === undefined ? undefined : new TextDecoder().decode(bytes);

/**
 * Holds the first caller’s reservation of the journal until the second has asked for one, and the
 * second’s until the first has committed: both saw no journal, and the first one made it. `stored`
 * is the renamer after each of the two batches, and `asked` settles when the first has asked.
 */
function reserveInOrder(world: EditorWorld) {
  const stored: (string | undefined)[] = [];
  const { storage } = world;
  const batch = storage.conditionalBatch.bind(storage);
  const asked = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const committed = Promise.withResolvers<void>();
  let reservations = 0;
  const look = async () => void stored.push(text(await storage.get(renamerKey)));
  storage.conditionalBatch = async (...parameters) => {
    const [conditions] = parameters;
    const reserves = conditions.length === 4 && conditions.some(({ key }) => key === journalKey);
    if (!reserves || reservations > 1) return batch(...parameters);
    reservations += 1;
    if (reservations === 2) {
      second.resolve();
      await committed.promise;
      const refused = await batch(...parameters);
      await look();
      return refused;
    }
    asked.resolve();
    await second.promise;
    const done = await batch(...parameters);
    await look();
    committed.resolve();
    return done;
  };
  return { stored, asked: asked.promise };
}

describe('two renames that both saw no journal', () => {
  it.each([
    ['identical', undefined, undefined],
    ['the first one edited', 'By alice.\n', undefined],
    ['the second one edited', undefined, 'By bob.\n'],
    ['both edited', 'By alice.\n', 'By bob.\n'],
  ])('name the one who made the journal, %s', async (_name, first, second) => {
    const world = await start(renaming);
    const { agents } = world.bureau;
    await agents.create('researcher', agentDefinition(), { savedBy: 'api-key:carol' });
    const expectedHash = (await agents.detail('researcher'))!.definitionHash!;
    const { stored, asked } = reserveInOrder(world);
    const rename = (actor: string, instructions: string | undefined) =>
      agents.rename('researcher', 'scholar', {
        expectedHash,
        actor,
        ...(instructions === undefined ? {} : { definition: agentDefinition(instructions) }),
      });
    const alice = rename(ALICE, first);
    // Bob starts only once Alice has asked to reserve, so hers is the one that makes the journal.
    await Promise.race([asked, alice]);
    await Promise.allSettled([alice, rename(BOB, second)]);
    expect(stored).toHaveLength(2);
    for (const record of stored) expect(record).toContain(`"principal":"${ALICE}"`);
    expect(await world.editorOf({ kind: 'agent', id: 'scholar' })).toEqual(person(ALICE));
  });
});

interface Attributed {
  /** Calls the entry point with ALICE, and changes the caller’s object to BOB before it awaits. */
  readonly run: () => Promise<unknown>;
  readonly reference: () => DefinitionReference;
}

/** Calls with `options`, then forges them in the same synchronous stretch. */
function forged<T>(options: T, call: (given: T) => Promise<unknown>, forge: (given: T) => void) {
  const pending = call(options);
  forge(options);
  return pending;
}

const bySaver = (call: (given: { savedBy: string }) => Promise<unknown>) =>
  forged({ savedBy: ALICE }, call, (given) => (given.savedBy = BOB));
const byActor = (call: (given: { actor: { principal: string } }) => Promise<unknown>) =>
  forged({ actor: { principal: ALICE } }, call, (given) => (given.actor.principal = BOB));
const byName = (call: (given: { actor: string }) => Promise<unknown>) =>
  forged({ actor: ALICE }, call, (given) => (given.actor = BOB));
const byPrincipal = (call: (given: { principal: string }) => Promise<unknown>) =>
  forged({ principal: ALICE }, call, (given) => (given.principal = BOB));

const schedule = { agentName: 'writer', input: 'x', spec: '1h' };

/** A file agent `researcher` with a second saved version, and its current hash. */
async function twoVersions(world: EditorWorld) {
  const { agents } = world.bureau;
  await agents.create('researcher', agentDefinition(), { savedBy: 'api-key:carol' });
  const hash = async () => (await agents.detail('researcher'))!.definitionHash!;
  await agents.update('researcher', agentDefinition('Second.\n'), { expectedHash: await hash() });
  return hash();
}

const researcher = () => ({ kind: 'agent' as const, id: 'researcher' });
const writer = () => ({ kind: 'agent' as const, id: 'writer' });
const digest = () => ({ kind: 'workflow' as const, id: 'digest' });

const entryPoints: Record<string, (world: EditorWorld) => Promise<Attributed>> = {
  'schedules.create': async ({ bureau }) => {
    let id = '';
    return {
      run: () =>
        byActor(async (options) => {
          id = (await bureau.schedules.create(schedule, options))!.id;
        }),
      reference: () => ({ kind: 'schedule', id }),
    };
  },
  'schedules.createWorkflow': async ({ bureau }) => {
    await bureau.workflows!.create('digest', workflowDefinition('digest'), { actor: ALICE });
    let id = '';
    return {
      run: () =>
        byActor(async (options) => {
          const target = { workflowType: 'digest', spec: '1h' };
          id = (await bureau.schedules.createWorkflow(target, options))!.id;
        }),
      reference: () => ({ kind: 'schedule', id }),
    };
  },
  'schedules.update': async ({ bureau }) => {
    const { id } = (await bureau.schedules.create(schedule))!;
    return {
      // A change of agent is checked before the schedule is written, so there is an await to cross.
      run: () =>
        byActor((options) =>
          bureau.schedules.update(id, { spec: '2h', agentName: 'helper' }, options),
        ),
      reference: () => ({ kind: 'schedule', id }),
    };
  },
  'hooks.create': async ({ bureau }) => {
    let id = '';
    return {
      run: () =>
        byPrincipal(async (options) => {
          const created = await bureau.hooks!.create(Object.assign(options, hookInput));
          id = created.id;
        }),
      reference: () => ({ kind: 'hook', id }),
    };
  },
  'hooks.update': async ({ bureau }) => {
    const { id } = await bureau.hooks!.create(hookInput);
    return {
      run: () =>
        byPrincipal((options) =>
          bureau.hooks!.update(id, Object.assign(options, { events: ['run.error'] })),
        ),
      reference: () => ({ kind: 'hook', id }),
    };
  },
  'hooks.duplicate': async ({ bureau }) => {
    const source = await bureau.hooks!.create(hookInput);
    let id = '';
    return {
      run: () =>
        byPrincipal(async (options) => {
          id = (await bureau.hooks!.duplicate(source.id, options))!.id;
        }),
      reference: () => ({ kind: 'hook', id }),
    };
  },
  'workflows.create': async ({ bureau }) => ({
    run: () =>
      byName((options) =>
        bureau.workflows!.create('digest', workflowDefinition('digest'), options),
      ),
    reference: digest,
  }),
  'workflows.update': async ({ bureau }) => {
    const workflows = bureau.workflows!;
    await workflows.create('digest', workflowDefinition('digest'));
    const expectedHash = (await workflows.get('digest'))!.hash!;
    return {
      run: () =>
        byName((options) =>
          workflows.update(
            'digest',
            workflowDefinition('digest', 'Changed'),
            Object.assign(options, { expectedHash }),
          ),
        ),
      reference: digest,
    };
  },
  'agents.create': async ({ bureau }) => ({
    run: () => bySaver((options) => bureau.agents.create('researcher', agentDefinition(), options)),
    reference: researcher,
  }),
  'agents.update': async (world) => {
    const expectedHash = await twoVersions(world);
    return {
      run: () =>
        bySaver((options) =>
          world.bureau.agents.update(
            'researcher',
            agentDefinition('Third.\n'),
            Object.assign(options, { expectedHash }),
          ),
        ),
      reference: researcher,
    };
  },
  // Only a plugin’s agent can be copied, so this world has a plugin layer.
  'agents.duplicate': async (world) => {
    let id = '';
    return {
      run: () =>
        bySaver(async (options) => {
          const copy = await world.bureau.agents.duplicate('linear:triager', options);
          id = copy.id;
        }),
      reference: () => ({ kind: 'agent', id }),
    };
  },
  'agents.versions.restore': async (world) => {
    const expectedHash = await twoVersions(world);
    return {
      run: () =>
        bySaver((options) =>
          world.bureau.agents.versions.restore(
            'researcher',
            1,
            Object.assign(options, { expectedHash }),
          ),
        ),
      reference: researcher,
    };
  },
  'agents.overrides.save': async ({ bureau }) => {
    const { hash } = (await bureau.agents.overrides.get('writer'))!;
    return {
      run: () =>
        bySaver((options) =>
          bureau.agents.overrides.save(
            'writer',
            { instructions: 'Be bold.' },
            Object.assign(options, { expectedHash: hash }),
          ),
        ),
      reference: writer,
    };
  },
  'agents.overrides.restore': async ({ bureau }) => {
    const { overrides } = bureau.agents;
    const save = async (instructions: string) => {
      const { hash } = (await overrides.get('writer'))!;
      await overrides.save('writer', { instructions }, { expectedHash: hash });
    };
    await save('One.');
    await save('Two.');
    const { hash } = (await overrides.get('writer'))!;
    return {
      run: () =>
        bySaver((options) =>
          overrides.restore('writer', 1, Object.assign(options, { expectedHash: hash })),
        ),
      reference: writer,
    };
  },
  'agents.rename': async ({ bureau }) => {
    await bureau.agents.create('researcher', agentDefinition(), { savedBy: 'api-key:carol' });
    const expectedHash = (await bureau.agents.detail('researcher'))!.definitionHash!;
    return {
      run: () =>
        byName((options) =>
          bureau.agents.rename('researcher', 'scholar', Object.assign(options, { expectedHash })),
        ),
      reference: () => ({ kind: 'agent', id: 'scholar' }),
    };
  },
};

/** An agent source whose plugin layer holds `linear:triager`. */
function withPluginAgent() {
  const owner = createMemoryDefinitionSource('agent', { tools: {} });
  const plugin = createMemoryDefinitionSource('agent', { tools: {} });
  plugin.set('triager', `---\nmodel: ${agentDefinition().model}\n---\nSort them.\n`);
  const source = layeredAgentSource([owner.source, pluginLayer(plugin.source, 'linear')]);
  return { ...owner, source };
}

describe('a caller who changes its object after calling', () => {
  it.each(Object.keys(entryPoints))('is still named as it called %s', async (name) => {
    const world = await start(
      name === 'agents.rename'
        ? renaming
        : name === 'agents.duplicate'
          ? { agentSource: withPluginAgent() }
          : {},
    );
    const attributed = await entryPoints[name]!(world);
    await attributed.run();
    expect(await world.editorOf(attributed.reference())).toEqual(person(ALICE));
  });
});

describe('a write the source refused because a peer published the same bytes', () => {
  /** A workflow source where a peer’s identical write lands just ahead of the next one. */
  function raced() {
    const memory = createMemoryDefinitionSource('workflow', {});
    let observe: (() => Promise<void>) | undefined;
    const source: typeof memory.source = {
      ...memory.source,
      write: async (...parameters: Parameters<typeof memory.source.write>) => {
        const seen = observe;
        observe = undefined;
        if (seen !== undefined) {
          memory.set(parameters[0], new TextDecoder().decode(parameters[1]));
          // The Bureau sees the peer’s file before its own write is refused.
          await seen();
        }
        return memory.source.write(...parameters);
      },
    };
    const raceNext = (world: EditorWorld) => (observe = () => world.bureau.workflows!.refresh());
    return { ...memory, source, raceNext };
  }
  const records = async (world: EditorWorld) =>
    Array.fromAsync(world.storage.scan(`${EDITOR_KEYS}workflow:`), ([key]) => key);

  it('names nobody for a create', async () => {
    const workflowSource = raced();
    const world = await start({ workflowSource });
    workflowSource.raceNext(world);
    const refused = world.bureau.workflows!.create('digest', workflowDefinition('digest'), {
      actor: BOB,
    });
    expect(await rejectionOf(refused)).toBeInstanceOf(Error);
    await world.bureau.workflows!.refresh();
    expect(await records(world)).toEqual([]);
    expect(await world.editorOf({ kind: 'workflow', id: 'digest' })).toEqual(UNKNOWN);
  });

  it('names nobody for an update', async () => {
    const workflowSource = raced();
    const world = await start({ workflowSource });
    const workflows = world.bureau.workflows!;
    await workflows.create('digest', workflowDefinition('digest'));
    const expectedHash = (await workflows.get('digest'))!.hash!;
    workflowSource.raceNext(world);
    const changed = workflowDefinition('digest', 'Changed');
    const refused = workflows.update('digest', changed, { expectedHash, actor: BOB });
    expect(await rejectionOf(refused)).toBeInstanceOf(Error);
    await workflows.refresh();
    expect(await records(world)).toEqual([]);
    expect(await world.editorOf({ kind: 'workflow', id: 'digest' })).toEqual(UNKNOWN);
  });

  it('names nobody for an update that found the file already saying it', async () => {
    const memory = createMemoryDefinitionSource('workflow', {});
    let observe: (() => Promise<void>) | undefined;
    const source: typeof memory.source = {
      ...memory.source,
      load: async () => {
        const seen = observe;
        observe = undefined;
        // The Bureau notices the peer’s file in the middle of this caller’s update.
        await seen?.();
        return memory.source.load();
      },
    };
    const world = await start({ workflowSource: { ...memory, source } });
    const workflows = world.bureau.workflows!;
    const changed = workflowDefinition('digest', 'Changed');
    const save = async (definition: typeof changed) => {
      const expectedHash = (await workflows.get('digest'))!.hash!;
      await workflows.update('digest', definition, { expectedHash, actor: ALICE });
    };
    await workflows.create('digest', changed, { actor: ALICE });
    const text = world.workflowSource.text('digest')!;
    await save(workflowDefinition('digest'));
    // A peer writes the same bytes the next update would, and the Bureau has not looked yet.
    world.workflowSource.set('digest', text);
    const expectedHash = hashDefinitionBytes(new TextEncoder().encode(text));
    observe = () => workflows.refresh();
    await workflows.update('digest', changed, { expectedHash, actor: BOB });
    expect(observe).toBeUndefined();
    expect(world.workflowSource.text('digest')).toBe(text);
    await workflows.refresh();
    expect(await world.editorOf({ kind: 'workflow', id: 'digest' })).toEqual(UNKNOWN);
  });

  it('still names a writer whose write committed and whose apply failed', async () => {
    const world = await start();
    const engine = world.bureau.durableEngine()!;
    const registerSource = engine.registerSource.bind(engine);
    engine.registerSource = () => {
      throw new Error('registration refused');
    };
    const failed = world.bureau.workflows!.create('digest', workflowDefinition('digest'), {
      actor: ALICE,
    });
    expect(await rejectionOf(failed)).toBeInstanceOf(Error);
    engine.registerSource = registerSource;
    expect(await world.editorOf({ kind: 'workflow', id: 'digest' })).toEqual(person(ALICE));
  });
});

describe('an editor record that is not valid text', () => {
  const garbage = new Uint8Array([0xff, 0xfe, 0x00, 0xc3]);
  const corrupt = async (world: EditorWorld) => {
    const keys = await Array.fromAsync(world.storage.scan(EDITOR_KEYS), ([key]) => key);
    for (const key of keys) await world.storage.put(key, garbage);
    return keys;
  };

  it('reads unknown for every kind, and lets a hook and a schedule be updated', async () => {
    const world = await start();
    const { bureau } = world;
    await bureau.agents.create('researcher', agentDefinition(), { savedBy: ALICE });
    const { hash } = (await bureau.agents.overrides.get('writer'))!;
    await bureau.agents.overrides.save(
      'writer',
      { instructions: 'Be bold.' },
      { expectedHash: hash, savedBy: ALICE },
    );
    await bureau.workflows!.create('digest', workflowDefinition('digest'), { actor: ALICE });
    const hook = await bureau.hooks!.create({ ...hookInput, principal: ALICE });
    const { id } = (await bureau.schedules.create(schedule, { actor: { principal: ALICE } }))!;
    const references: DefinitionReference[] = [
      researcher(),
      writer(),
      digest(),
      { kind: 'hook', id: hook.id },
      { kind: 'schedule', id },
    ];
    expect(await corrupt(world)).toHaveLength(5);
    for (const reference of references) {
      expect([reference.kind, await world.editorOf(reference)]).toEqual([reference.kind, UNKNOWN]);
    }
    await bureau.hooks!.update(hook.id, { events: ['run.error'], principal: BOB });
    await corrupt(world);
    await bureau.schedules.update(id, { spec: '2h' }, { actor: { principal: BOB } });
    expect(await world.editorOf({ kind: 'schedule', id })).toEqual(person(BOB));
  });

  it('reads unknown for a renamer', async () => {
    const world = await start(renaming);
    const { agents } = world.bureau;
    await agents.create('researcher', agentDefinition(), { savedBy: ALICE });
    const expectedHash = (await agents.detail('researcher'))!.definitionHash!;
    const { storage } = world;
    const batch = storage.conditionalBatch.bind(storage);
    let broken = false;
    storage.conditionalBatch = async (...parameters) => {
      const done = await batch(...parameters);
      if (!broken && parameters[0].some(({ key }) => key === journalKey)) {
        broken = true;
        await storage.put(renamerKey, garbage);
      }
      return done;
    };
    await agents.rename('researcher', 'scholar', { expectedHash, actor: BOB });
    expect(broken).toBe(true);
    expect(await world.editorOf({ kind: 'agent', id: 'scholar' })).toEqual(UNKNOWN);
  });

  it('does not hide a storage failure an update depends on', async () => {
    const world = await start();
    const hook = await world.bureau.hooks!.create({ ...hookInput, principal: ALICE });
    const { storage } = world;
    const get = storage.get.bind(storage);
    storage.get = async (key) => {
      if (key === `${EDITOR_KEYS}hook:${hook.id}`) throw new TypeError('the network is gone');
      return get(key);
    };
    const update = world.bureau.hooks!.update(hook.id, { events: ['run.error'], principal: BOB });
    expect(await rejectionOf(update)).toBeInstanceOf(TypeError);
    storage.get = get;
    expect((await world.bureau.hooks!.get(hook.id))!.events).toEqual(hookInput.events);
  });
});
