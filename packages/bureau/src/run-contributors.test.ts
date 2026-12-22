/**
 * COR-3422 — the contributor record: its golden vectors, every value that must read as not fully
 * known, and writers that race.
 */
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { describe, expect, it } from 'bun:test';

import {
  createRunContributorStore,
  type RunContributors,
  type RunContributorStore,
} from './run-contributors.ts';

const PREFIX = 'bureau-run-contributors:v1:';
const UNKNOWN = { known: false } satisfies RunContributors;
const known = (...people: string[]): RunContributors => ({ known: true, people });
const person = (principal: string) => ({ by: 'person', principal }) as const;

function open() {
  const kv = textValueStore(new MemoryStorage());
  const reported: string[] = [];
  const diagnose = (diagnostic: { readonly message: string }) => {
    reported.push(diagnostic.message);
  };
  return { kv, reported, store: createRunContributorStore(kv, diagnose) };
}

const answer = (store: RunContributorStore, runId: string) => store.contributorsOf(runId);

describe('the stored form', () => {
  it('has these golden vectors', async () => {
    const { kv, store } = open();
    await store.begin('a:b/c', ['api-key:bob', 'api-key:alice']);
    expect(await kv.get(`${PREFIX}a%3Ab%2Fc`)).toBe(
      '{"version":1,"state":"complete","people":["api-key:alice","api-key:bob"],"generation":0}',
    );
    await store.begin('child', [], 'a:b/c');
    expect(await kv.get(`${PREFIX}child`)).toBe(
      '{"version":1,"state":"complete","people":["api-key:alice","api-key:bob"],"generation":0,"ancestors":[{"runId":"a:b/c","generation":0}]}',
    );
    await store.beginPending('instance', ['api-key:alice']);
    expect(await kv.get(`${PREFIX}instance`)).toBe(
      '{"version":1,"state":"pending","people":["api-key:alice"],"generation":0}',
    );
    await store.begin('nobody', undefined);
    expect(await kv.get(`${PREFIX}nobody`)).toBe('{"version":1,"state":"unknown","generation":0}');
    await store.extend('a:b/c', ['api-key:carol']);
    await store.forget('a:b/c');
    expect(await kv.get(`${PREFIX}a%3Ab%2Fc`)).toBe(
      '{"version":1,"state":"removed","generation":1}',
    );
    await store.beginGoal('g:1', ['api-key:alice']);
    expect(await kv.get(`${PREFIX}goal:g%3A1`)).toBe(
      '{"version":1,"state":"complete","people":["api-key:alice"],"generation":0}',
    );
  });

  const valid = { version: 1, state: 'complete', people: ['api-key:a'], generation: 0 };

  it.each([
    ['truncated text', JSON.stringify(valid).slice(0, 30)],
    ['not an object', '"api-key:a"'],
    ['an array', '[1]'],
    ['a newer version', JSON.stringify({ ...valid, version: 2 })],
    ['no version', JSON.stringify({ ...valid, version: undefined })],
    ['a state this release does not know', JSON.stringify({ ...valid, state: 'partial' })],
    ['a key this release does not know', JSON.stringify({ ...valid, more: 1 })],
    ['no people', JSON.stringify({ ...valid, people: undefined })],
    ['a person who is not text', JSON.stringify({ ...valid, people: [1] })],
    ['an empty name', JSON.stringify({ ...valid, people: [''] })],
    ['a person twice', JSON.stringify({ ...valid, people: ['a', 'a'] })],
    [
      'too many people',
      JSON.stringify({ ...valid, people: Array.from({ length: 65 }, (_, i) => `p${i}`) }),
    ],
    ['no generation', JSON.stringify({ ...valid, generation: undefined })],
    ['a negative generation', JSON.stringify({ ...valid, generation: -1 })],
    ['no ancestors in a list of them', JSON.stringify({ ...valid, ancestors: [] })],
    ['an ancestor with no run', JSON.stringify({ ...valid, ancestors: [{ generation: 0 }] })],
    [
      'an ancestor with another key',
      JSON.stringify({ ...valid, ancestors: [{ runId: 'x', generation: 0, more: 1 }] }),
    ],
    ['an unknown record that names people', JSON.stringify({ ...valid, state: 'unknown' })],
    ['a pending record', JSON.stringify({ ...valid, state: 'pending' })],
    [
      'a chain that refers to itself',
      JSON.stringify({ ...valid, ancestors: [{ runId: 'run', generation: 0 }] }),
    ],
  ])('reads %s as not fully known', async (_name, text) => {
    const { kv, store } = open();
    await kv.set(`${PREFIX}run`, text);
    expect(await answer(store, 'run')).toEqual(UNKNOWN);
    // A later write never turns it into a list.
    await store.begin('run', ['api-key:b']);
    await store.begin('child', [], 'run');
    expect(await answer(store, 'child')).toEqual(UNKNOWN);
  });

  it('reads the valid value, so each case above differs from it in one thing', async () => {
    const { kv, store } = open();
    await kv.set(`${PREFIX}run`, JSON.stringify(valid));
    expect(await answer(store, 'run')).toEqual(known('api-key:a'));
  });

  it('reads no record as not fully known', async () => {
    const { store } = open();
    expect(await answer(store, 'run')).toEqual(UNKNOWN);
    expect(await store.goalContribution('goal')).toBeUndefined();
  });
});

describe('what a run records', () => {
  it('keeps at most 64 people, and names none past them', async () => {
    const { store } = open();
    const people = Array.from({ length: 64 }, (_, i) => `p${i}`);
    await store.begin('full', people);
    expect(await answer(store, 'full')).toMatchObject({ known: true });
    await store.begin('child', ['one-more'], 'full');
    expect(await answer(store, 'child')).toEqual(UNKNOWN);
    await store.extend('full', ['one-more']);
    expect(await answer(store, 'full')).toEqual(UNKNOWN);
    await store.extend('full', []);
    expect(await answer(store, 'full')).toEqual(UNKNOWN);
  });

  it('adds to what is recorded and never takes anybody off', async () => {
    const { store } = open();
    await store.begin('run', ['a']);
    await store.begin('run', ['b']);
    await store.begin('run', []);
    expect(await answer(store, 'run')).toEqual(known('a', 'b'));
    await store.extend('run', ['c']);
    expect(await answer(store, 'run')).toEqual(known('a', 'b', 'c'));
    await store.extend('none', ['c']);
    expect(await answer(store, 'none')).toEqual(UNKNOWN);
  });

  it('keeps both of two writers that read the same record', async () => {
    const { kv, store } = open();
    await store.begin('run', ['a']);
    const commit = kv.conditionalBatch.bind(kv);
    const read = Promise.withResolvers<void>();
    let waiting = 0;
    kv.conditionalBatch = async (...parameters) => {
      // Neither commits until both have read.
      if (++waiting === 2) read.resolve();
      await read.promise;
      return commit(...parameters);
    };
    await Promise.all([store.extend('run', ['b']), store.extend('run', ['c'])]);
    expect(await answer(store, 'run')).toEqual(known('a', 'b', 'c'));
  });

  it('reads the caller’s list before its first wait', async () => {
    const { store } = open();
    const people = ['a'];
    const begun = store.begin('run', people);
    people.push('later');
    await begun;
    expect(await answer(store, 'run')).toEqual(known('a'));
  });

  it('is not fully known when it cannot be written, and nor is a run started from it', async () => {
    const { kv, reported, store } = open();
    await store.begin('run', ['a']);
    const commit = kv.conditionalBatch.bind(kv);
    kv.conditionalBatch = () => Promise.reject(new Error('full'));
    await store.begin('run', ['b']);
    await store.begin('new', ['b']);
    kv.conditionalBatch = commit;
    expect(await answer(store, 'run')).toEqual(UNKNOWN);
    expect(await answer(store, 'new')).toEqual(UNKNOWN);
    expect(reported).toHaveLength(2);
    expect(reported.join()).not.toContain('api-key');
  });

  it('is not fully known when it cannot be read', async () => {
    const { kv, store } = open();
    await store.begin('run', ['a']);
    kv.get = () => Promise.reject(new Error('gone'));
    expect(await answer(store, 'run')).toEqual(UNKNOWN);
  });
});

describe('a run another run started', () => {
  async function chain() {
    const opened = open();
    await opened.store.begin('a', ['alice']);
    await opened.store.begin('b', ['bob'], 'a');
    await opened.store.begin('c', ['carol'], 'b');
    return opened;
  }

  it('holds everyone on the runs above it, and keeps them when those are removed', async () => {
    const { store } = await chain();
    expect(await answer(store, 'c')).toEqual(known('alice', 'bob', 'carol'));
    await store.forget('a');
    await store.forget('b');
    expect(await answer(store, 'c')).toEqual(known('alice', 'bob', 'carol'));
    expect(await answer(store, 'a')).toEqual(UNKNOWN);
  });

  it('is not fully known once a run far above it is added to, whatever is removed', async () => {
    const { store } = await chain();
    await store.extend('a', ['dan']);
    expect(await answer(store, 'b')).toEqual(UNKNOWN);
    expect(await answer(store, 'c')).toEqual(UNKNOWN);
    await store.forget('b');
    expect(await answer(store, 'c')).toEqual(UNKNOWN);
    await store.forget('a');
    expect(await answer(store, 'c')).toEqual(UNKNOWN);
  });

  it('starts over when a removed id is used again, without changing what its children hold', async () => {
    const { store } = await chain();
    await store.forget('a');
    await store.begin('a', ['eve']);
    expect(await answer(store, 'a')).toEqual(known('eve'));
    expect(await answer(store, 'c')).toEqual(known('alice', 'bob', 'carol'));
  });

  it('is not fully known when the run above it is not', async () => {
    const { store } = open();
    await store.begin('child', ['bob'], 'none');
    expect(await answer(store, 'child')).toEqual(UNKNOWN);
    await store.begin('self', ['bob'], 'self');
    expect(await answer(store, 'self')).toEqual(UNKNOWN);
  });
});

describe('an editor', () => {
  it('is replaced by the people of the run that made the edit', async () => {
    const { store } = open();
    await store.begin('writer', ['alice']);
    expect(await store.editorContribution([{ by: 'agent-run', runId: 'writer' }], 'run')).toEqual([
      'alice',
    ]);
    expect(await store.editorContribution([{ by: 'deployment' }, person('bob')], 'run')).toEqual([
      'bob',
    ]);
    // The run being recorded may already have a record, which its own edit never stands on.
    await store.begin('run', ['carol']);
    for (const editors of [
      undefined,
      [{ by: 'unknown' } as const],
      [person('bob'), { by: 'agent-run', runId: 'gone' } as const],
      [{ by: 'agent-run', runId: 'run' } as const],
    ]) {
      expect(await store.editorContribution(editors, 'run')).toBeUndefined();
    }
  });

  it('names nobody for a starter who is nobody, and a run for a run', async () => {
    const { store } = open();
    await store.begin('writer', ['alice']);
    for (const principal of [undefined, 'anonymous:local', 'system:scheduler']) {
      expect(await store.starterContribution(principal, 'run')).toEqual([]);
    }
    expect(await store.starterContribution('api-key:a', 'run')).toEqual(['api-key:a']);
    expect(await store.starterContribution('agent-run:writer', 'run')).toEqual(['alice']);
    expect(await store.starterContribution('agent-run:run', 'run')).toBeUndefined();
  });
});

describe('a workflow instance’s record', () => {
  it('waits for its revision, and takes it once', async () => {
    const { store } = open();
    await store.beginPending('instance', ['alice']);
    expect(await answer(store, 'instance')).toEqual(UNKNOWN);
    await store.begin('instance', ['bob']);
    expect(await answer(store, 'instance')).toEqual(UNKNOWN);
    await store.complete('instance', async () => ['carol']);
    await store.complete('instance', async () => ['dan']);
    expect(await answer(store, 'instance')).toEqual(known('alice', 'bob', 'carol'));
  });

  it('holds both of two starts that took the instance for their own, in either order', async () => {
    const { store } = open();
    await store.beginPending('pending', ['alice']);
    await store.beginPending('pending', ['dan']);
    await store.complete('pending', async () => []);
    expect(await answer(store, 'pending')).toEqual(known('alice', 'dan'));
    await store.beginPending('pending', ['eve']);
    expect(await answer(store, 'pending')).toEqual(known('alice', 'dan', 'eve'));
  });

  it('waits for a record still being written before it is read or inherited', async () => {
    const { store } = open();
    const people = Promise.withResolvers<readonly string[]>();
    const begun = store.begin('parent', people.promise);
    const child = store.begin('child', ['bob'], 'parent');
    const read = store.contributorsOf('parent');
    people.resolve(['alice']);
    expect(await read).toEqual(known('alice'));
    await Promise.all([begun, child]);
    expect(await answer(store, 'child')).toEqual(known('alice', 'bob'));
  });

  it('keeps a run’s children known when recovery adds nobody to it', async () => {
    const { store } = open();
    await store.begin('parent', ['alice']);
    await store.begin('child', ['bob'], 'parent');
    await store.extend('parent', ['alice']);
    await store.extend('parent', []);
    expect(await answer(store, 'child')).toEqual(known('alice', 'bob'));
  });

  it('is made by completion only for a run no start recorded', async () => {
    const { store } = open();
    await store.complete('fired', async () => ['alice']);
    expect(await answer(store, 'fired')).toEqual(UNKNOWN);
    await store.complete('fired', async () => ['alice'], { createIfAbsent: true });
    expect(await answer(store, 'fired')).toEqual(known('alice'));
  });
});
