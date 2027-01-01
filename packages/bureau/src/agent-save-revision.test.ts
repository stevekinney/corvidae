/**
 * COR-3748 — what a save names and when the host refuses it. Beside the hash of the content it was
 * made over, a save can name the revision recorded for it (`expectedRevision`), and it is written only
 * while that is still the file's revision. Each save gets a revision of its own, also one that brings
 * earlier content back, one over a file a hand changed, and one of a file that waits for its setup.
 */
import {
  type ConditionalTextValueStore,
  MemoryStorage,
  textValueStore,
} from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import {
  createTemporaryDirectory,
  removeTemporaryPath,
} from '@lostgradient/testing/temporary-path';
import { quietFor } from '@lostgradient/testing/wait-until';
import { afterEach, describe, expect, it } from 'bun:test';

import { AgentFileConflictError } from './agent-file';
import { createAgentOverrideStore, hashAgentOverrides } from './agent-override-store';
import { createAgentRevisionStore } from './agent-revision-store';
import {
  type AgentFileFixture,
  agentFileText,
  createAgentFileFixture,
  KNOWN_MODEL,
} from './testing/agent-file-fixtures.test-support';

const ALICE = 'person:alice';
const fixtures: AgentFileFixture[] = [];
const directories: string[] = [];

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await fixture.dispose();
  for (const directory of directories.splice(0)) removeTemporaryPath(directory);
});

function newStore(): ConditionalTextValueStore {
  return textValueStore(new MemoryStorage());
}

async function start(options: Parameters<typeof createAgentFileFixture>[0] = {}) {
  const fixture = await createAgentFileFixture({ watch: false, ...options });
  fixtures.push(fixture);
  return fixture;
}

/** A definition of the agent `helper` that may use `tools`. */
function using(...tools: string[]) {
  return { name: 'Helper', model: KNOWN_MODEL, instructions: 'Help.\n', tools };
}

/** The file as a page reads it: what a save of it names. */
async function readOf({ catalog }: AgentFileFixture) {
  const detail = await catalog.detail('helper');
  if (detail?.definitionHash === undefined) throw new Error('expected the agent "helper"');
  return { expectedHash: detail.definitionHash, expectedRevision: detail.savedRevision };
}

/** A save over the file as it is now, naming its revision. */
async function save(fixture: AgentFileFixture, ...tools: string[]) {
  return fixture.catalog.update('helper', using(...tools), {
    ...(await readOf(fixture)),
    savedBy: ALICE,
  });
}

/** An agent with no tool, read once. */
async function seeded(options: Parameters<typeof createAgentFileFixture>[0] = {}) {
  const fixture = await start(options);
  await fixture.catalog.create('helper', using(), { savedBy: ALICE });
  return { fixture, read: await readOf(fixture) };
}

async function expectRefused(saving: Promise<unknown>, currentHash: string): Promise<void> {
  const error = await rejectionOf(saving);
  expect(error).toBeInstanceOf(AgentFileConflictError);
  expect(error).toMatchObject({ code: 'agent-file-changed', currentHash });
}

describe('a save that names the revision of an agent file', () => {
  it('is written over that revision, and answers the one the next save names', async () => {
    const { fixture, read } = await seeded();
    expect(read.expectedRevision).toBe(1);

    const first = await fixture.catalog.update('helper', using('lookup-order'), read);
    expect(first.savedRevision).toBe(2);
    const second = await fixture.catalog.update('helper', using(), {
      expectedHash: first.hash,
      expectedRevision: first.savedRevision,
    });

    expect(second).toEqual({ id: 'helper', hash: read.expectedHash, savedRevision: 3 });
    expect(await readOf(fixture)).toEqual({ ...read, expectedRevision: 3 });
  });

  it('is refused over the same content at a later revision, and nothing is written', async () => {
    const { fixture, read } = await seeded();
    await save(fixture, 'lookup-order');
    await save(fixture);
    expect(await readOf(fixture)).toEqual({ ...read, expectedRevision: 3 });

    await expectRefused(
      fixture.catalog.update('helper', using('lookup-order'), read),
      read.expectedHash,
    );

    expect(await readOf(fixture)).toEqual({ ...read, expectedRevision: 3 });
  });

  it('is refused also when it would change nothing', async () => {
    const { fixture, read } = await seeded();
    await save(fixture, 'lookup-order');
    await save(fixture);

    await expectRefused(fixture.catalog.update('helper', using(), read), read.expectedHash);
    const current = await readOf(fixture);
    expect(await fixture.catalog.update('helper', using(), current)).toEqual({
      id: 'helper',
      hash: read.expectedHash,
      savedRevision: 3,
    });
  });

  it('is refused when another host on the same store and files saved since, whose read then has the revision', async () => {
    const directory = createTemporaryDirectory('bureau-agent-save-revision');
    directories.push(directory);
    const revisionStore = newStore();
    const { fixture: here, read } = await seeded({ directory, revisionStore });
    const there = await start({ directory, revisionStore });
    await there.catalog.refresh();
    await save(there, 'lookup-order');
    await save(there);

    await expectRefused(
      here.catalog.update('helper', using('lookup-order'), read),
      read.expectedHash,
    );

    expect(await readOf(here)).toEqual({ ...read, expectedRevision: 3 });
  });

  it('is refused for an agent that was deleted and created again with the same content', async () => {
    const { fixture, read } = await seeded();
    await fixture.catalog.delete('helper', { expectedHash: read.expectedHash });
    await fixture.catalog.create('helper', using(), { savedBy: 'person:bob' });
    expect(await readOf(fixture)).toEqual({ ...read, expectedRevision: 2 });

    await expectRefused(
      fixture.catalog.update('helper', using('lookup-order'), read),
      read.expectedHash,
    );
    const versions = await fixture.catalog.versions.list('helper');
    expect(versions.map(({ revision, savedBy }) => [revision, savedBy])).toEqual([
      [2, 'person:bob'],
      [1, ALICE],
    ]);
  });
});

describe('a save that names only the hash', () => {
  it('is written over the same content at any revision, and answers no revision', async () => {
    const { fixture, read } = await seeded();
    await save(fixture, 'lookup-order');
    await save(fixture);

    const { expectedHash } = read;
    const saved = await fixture.catalog.update('helper', using('lookup-order'), { expectedHash });

    expect(Object.keys(saved)).toEqual(['id', 'hash']);
    expect(await readOf(fixture)).toMatchObject({ expectedRevision: 4 });
  });
});

describe('the revision of the file a save replaces', () => {
  it('is recorded before the save is judged, as nobody’s for a file a hand changed', async () => {
    const { fixture } = await seeded();
    await fixture.put(
      'helper.md',
      agentFileText({ name: 'Helper', model: KNOWN_MODEL }, 'By hand.\n'),
    );
    const byHand = await fixture.catalog.read('helper');

    await fixture.catalog.update('helper', using(), {
      expectedHash: byHand?.hash ?? '',
      savedBy: ALICE,
    });

    expect(await readOf(fixture)).toMatchObject({ expectedRevision: 3 });
    const versions = await fixture.catalog.versions.list('helper');
    expect(versions.map(({ revision, savedBy }) => [revision, savedBy])).toEqual([
      [3, ALICE],
      [2, null],
      [1, ALICE],
    ]);
  });

  /** A store whose writes fail while `down` is set. */
  function failingStore() {
    const store = newStore();
    const state = { down: false };
    const revisionStore: ConditionalTextValueStore = {
      ...store,
      conditionalBatch: (...batch) =>
        state.down
          ? Promise.reject(new Error('the store is down'))
          : store.conditionalBatch(...batch),
    };
    return { state, revisionStore };
  }

  it('is the one found in the step that records it, also when another host saved and put it back just before', async () => {
    const store = newStore();
    const state = { down: false, before: async (): Promise<void> => {} };
    const revisionStore: ConditionalTextValueStore = {
      ...store,
      conditionalBatch: async (...batch) => {
        if (state.down) throw new Error('the store is down');
        const { before } = state;
        state.before = async () => {};
        await before();
        return store.conditionalBatch(...batch);
      },
    };
    const { fixture, read } = await seeded({ revisionStore, diagnose: () => {} });
    // The file is one no host could record, which is what the page then names.
    state.down = true;
    const unrecorded = await fixture.catalog.update('helper', using('lookup-order'), read);
    state.down = false;
    const unrecordedRead = { expectedHash: unrecorded.hash, expectedRevision: null };
    expect(await readOf(fixture)).toEqual(unrecordedRead);
    const there = createAgentRevisionStore({ store });
    state.before = async () => {
      await there.advance('helper', 'f'.repeat(64));
      await there.advance('helper', unrecorded.hash);
    };

    await expectRefused(fixture.catalog.update('helper', using(), unrecordedRead), unrecorded.hash);

    expect(await readOf(fixture)).toEqual({ ...unrecordedRead, expectedRevision: 3 });
  });

  it('is recorded by the next save when the one that made it could not', async () => {
    const { state, revisionStore } = failingStore();
    const { fixture, read } = await seeded({ revisionStore, diagnose: () => {} });
    state.down = true;
    const unrecorded = await fixture.catalog.update('helper', using('lookup-order'), {
      expectedHash: read.expectedHash,
      savedBy: ALICE,
    });
    expect(await readOf(fixture)).toMatchObject({ expectedRevision: null });
    state.down = false;

    const back = await fixture.catalog.update('helper', using(), {
      expectedHash: unrecorded.hash,
      expectedRevision: null,
    });

    expect(back).toEqual({ id: 'helper', hash: read.expectedHash, savedRevision: 3 });
    await expectRefused(
      fixture.catalog.update('helper', using('lookup-order'), read),
      read.expectedHash,
    );
  });

  it('refuses a save that names a revision while it cannot be recorded, and lets any other through', async () => {
    const { state, revisionStore } = failingStore();
    const { fixture, read } = await seeded({ revisionStore, diagnose: () => {} });
    state.down = true;
    const { hash: expectedHash } = await fixture.catalog.update('helper', using('lookup-order'), {
      expectedHash: read.expectedHash,
    });

    const error = await rejectionOf(
      fixture.catalog.update('helper', using(), { expectedHash, expectedRevision: null }),
    );
    expect(String(error)).toContain('the store is down');
    expect(await readOf(fixture)).toMatchObject({ expectedHash });

    const saved = await fixture.catalog.update('helper', using(), { expectedHash });
    expect(saved.hash).toBe(read.expectedHash);
  });

  it('is waited for when the catalog closes while it is read, and not read after that', async () => {
    const store = newStore();
    const answer = Promise.withResolvers<void>();
    const asked = Promise.withResolvers<void>();
    const state = { held: false, reads: 0 };
    const revisionStore: ConditionalTextValueStore = {
      ...store,
      get: async (...key) => {
        if (!state.held) return store.get(...key);
        state.reads += 1;
        asked.resolve();
        await answer.promise;
        return store.get(...key);
      },
    };
    const fixture = await start({ revisionStore, unavailableTools: new Set(['notes:add']) });
    await fixture.catalog.create('helper', using('notes:add'));
    state.held = true;
    const reading = readOf(fixture);
    await asked.promise;

    const order: string[] = [];
    const closing = fixture.catalog.close().then(() => order.push('closed'));
    const read = reading.then(({ expectedRevision }) => order.push(`read ${expectedRevision}`));
    await quietFor(20);
    expect(order).toEqual([]);
    answer.resolve();
    await Promise.all([closing, read]);
    const reads = state.reads;

    expect(order).toContain('read 1');
    expect(await readOf(fixture)).toMatchObject({ expectedRevision: null });
    expect(state.reads).toBe(reads);
  });

  it('is recorded for a file that waits for its setup, with who saved it', async () => {
    const unavailableTools = new Set(['notes:add', 'notes:find']);
    const written = await start({ unavailableTools });
    await written.catalog.create('helper', using('notes:add'));
    const file = await written.catalog.read('helper');
    const fixture = await start({ unavailableTools });
    await fixture.put('helper.md', file?.text ?? '');
    await fixture.catalog.refresh();
    const byHand = await readOf(fixture);
    expect(byHand.expectedRevision).toBeNull();

    const first = await fixture.catalog.update('helper', using('notes:add', 'notes:find'), {
      ...byHand,
      savedBy: ALICE,
    });
    const back = await fixture.catalog.update('helper', using('notes:add'), {
      expectedHash: first.hash,
      expectedRevision: first.savedRevision,
      savedBy: ALICE,
    });

    expect(fixture.catalog.list()[0]).toMatchObject({ state: 'invalid' });
    expect([first.savedRevision, back.savedRevision]).toEqual([2, 3]);
    expect(await readOf(fixture)).toEqual({ ...byHand, expectedRevision: 3 });
    const versions = await fixture.catalog.versions.list('helper');
    expect(versions.map(({ savedBy }) => savedBy)).toEqual([ALICE, ALICE, null]);
    await expectRefused(
      fixture.catalog.update('helper', using('notes:find'), byHand),
      byHand.expectedHash,
    );
  });
});

describe('a save that names the version of a code agent’s overrides', () => {
  const SAVED = { savedBy: ALICE, owner: 'anonymous:local' };
  const none = hashAgentOverrides({});

  it('is saved over that version, and over an agent nobody changed as `null`', async () => {
    const store = createAgentOverrideStore({ store: newStore(), nowISO: () => '2026-12-31' });
    const first = await store.save(
      'tool-runner',
      { tools: ['lookup-order'] },
      { ...SAVED, expectedHash: none, expectedVersion: null },
    );
    const second = await store.save(
      'tool-runner',
      {},
      { ...SAVED, expectedHash: first.hash, expectedVersion: first.version },
    );
    expect(second).toEqual({ id: 'tool-runner', hash: none, version: 2 });
  });

  it('is refused over the same overrides at a later version, whichever host saved it', async () => {
    const shared = newStore();
    const here = createAgentOverrideStore({ store: shared, nowISO: () => '2026-12-31' });
    const there = createAgentOverrideStore({ store: shared, nowISO: () => '2026-12-31' });
    const allowing = { tools: ['lookup-order'] };
    const first = await there.save('tool-runner', allowing, { ...SAVED, expectedHash: none });
    await there.save('tool-runner', {}, { ...SAVED, expectedHash: first.hash });

    for (const expectedVersion of [null, 1]) {
      await expectRefused(
        here.save('tool-runner', allowing, { ...SAVED, expectedHash: none, expectedVersion }),
        none,
      );
    }
    expect(await here.current('tool-runner')).toEqual({ hash: none, version: 2, overrides: {} });
    // Without a version only the overrides are compared.
    expect(
      await here.save('tool-runner', allowing, { ...SAVED, expectedHash: none }),
    ).toMatchObject({ version: 3 });
  });
});
