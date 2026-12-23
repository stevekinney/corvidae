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
    await store.complete('fired', async () => ['api-key:alice'], {
      instance: 1_700_000_000_000,
      createIfAbsent: true,
    });
    expect(await kv.get(`${PREFIX}fired`)).toBe(
      '{"version":1,"state":"complete","people":["api-key:alice"],"generation":0,"instance":1700000000000}',
    );
    await store.join('a:b/c', ['api-key:carol']);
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
    await store.join('full', ['one-more']);
    expect(await answer(store, 'full')).toEqual(UNKNOWN);
    await store.join('full', []);
    expect(await answer(store, 'full')).toEqual(UNKNOWN);
  });

  it('adds to what is recorded and never takes anybody off', async () => {
    const { store } = open();
    await store.begin('run', ['a']);
    await store.begin('run', ['b']);
    await store.begin('run', []);
    expect(await answer(store, 'run')).toEqual(known('a', 'b'));
    await store.join('run', ['c']);
    expect(await answer(store, 'run')).toEqual(known('a', 'b', 'c'));
    await store.join('none', ['c']);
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
    // Two processes on one store: a single process writes one record one write at a time.
    const other = createRunContributorStore(kv, () => {});
    await Promise.all([store.join('run', ['b']), other.join('run', ['c'])]);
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
    await store.join('a', ['dan']);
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
    await store.complete('instance', async () => ['carol'], { instance: 1 });
    await store.complete('instance', async () => ['dan'], { instance: 1 });
    expect(await answer(store, 'instance')).toEqual(known('alice', 'bob', 'carol'));
  });

  it('holds both of two starts that took the instance for their own, in either order', async () => {
    const { store } = open();
    await store.beginPending('pending', ['alice'], 1);
    await store.beginPending('pending', ['dan'], 1);
    await store.complete('pending', async () => [], { instance: 1 });
    expect(await answer(store, 'pending')).toEqual(known('alice', 'dan'));
    await store.beginPending('pending', ['eve'], 1);
    expect(await answer(store, 'pending')).toEqual(known('alice', 'dan', 'eve'));
  });

  it('is waited for by the host’s read, and by no other record', async () => {
    const { store } = open();
    const people = Promise.withResolvers<readonly string[]>();
    const begun = store.begin('parent', people.promise);
    // Ends while the parent's editors are still unread.
    await store.begin('child', ['bob'], 'parent');
    const read = store.contributorsOf('parent');
    people.resolve(['alice']);
    expect(await read).toEqual(known('alice'));
    await begun;
    expect(await answer(store, 'child')).toEqual(UNKNOWN);
  });

  it('keeps a run’s children known when recovery adds nobody to it', async () => {
    const { store } = open();
    await store.begin('parent', ['alice']);
    await store.begin('child', ['bob'], 'parent');
    await store.join('parent', ['alice']);
    await store.join('parent', []);
    expect(await answer(store, 'child')).toEqual(known('alice', 'bob'));
  });

  it('is made by completion only for a run no start recorded', async () => {
    const { store } = open();
    await store.complete('fired', async () => ['alice'], { instance: 1 });
    expect(await answer(store, 'fired')).toEqual(UNKNOWN);
    await store.complete('fired', async () => ['alice'], { instance: 1, createIfAbsent: true });
    expect(await answer(store, 'fired')).toEqual(known('alice'));
  });
});

describe('a change that comes before a run’s first record', () => {
  it('leaves the run not fully known', async () => {
    const { store } = open();
    await store.join('run', ['dan']);
    await store.begin('run', ['alice']);
    expect(await answer(store, 'run')).toEqual(UNKNOWN);
  });

  it('writes nothing for recovery, which reaches a run that is only starting', async () => {
    const { store } = open();
    await store.join('run', ['dan'], { existingOnly: true });
    await store.begin('run', ['alice']);
    expect(await answer(store, 'run')).toEqual(known('alice'));
  });
});

describe('records that would wait for each other', () => {
  it('do not, when a run begins from the run it changes', async () => {
    const { store } = open();
    await store.begin('instance', ['alice']);
    const editors = Promise.withResolvers<readonly string[]>();
    // The step's record is still being made, from the instance, as the step signals it.
    const begun = store.begin('step', editors.promise, 'instance');
    await store.join('instance', store.changeContribution('agent-run:step', 'instance'));
    expect(await answer(store, 'instance')).toEqual(UNKNOWN);
    editors.resolve(['bob']);
    await begun;
    expect(await answer(store, 'step')).toEqual(UNKNOWN);
  });

  it('do not, through a child run', async () => {
    const { store } = open();
    await store.begin('parent', ['alice']);
    const editors = Promise.withResolvers<readonly string[]>();
    const child = store.begin('child', editors.promise, 'parent');
    const grandchild = store.begin('grandchild', ['carol'], 'child');
    await store.join('parent', store.changeContribution('agent-run:grandchild', 'parent'));
    await store.join('child', store.changeContribution('agent-run:parent', 'child'));
    await grandchild;
    editors.resolve(['bob']);
    await child;
    for (const runId of ['parent', 'child', 'grandchild']) {
      expect(await answer(store, runId)).toEqual(UNKNOWN);
    }
  });
});

describe('a run above that could be neither written nor marked', () => {
  /** A store whose writes all fail until `restore` is called. */
  async function broken() {
    const opened = open();
    const { kv, store } = opened;
    await store.begin('parent', ['alice']);
    await store.begin('child', ['bob'], 'parent');
    const commit = kv.conditionalBatch.bind(kv);
    const set = kv.set.bind(kv);
    kv.conditionalBatch = () => Promise.reject(new Error('full'));
    kv.set = () => Promise.reject(new Error('full'));
    await store.join('parent', ['dan']);
    const restore = () => {
      kv.conditionalBatch = commit;
      kv.set = set;
    };
    return { ...opened, restore };
  }

  it('leaves what was started from it not fully known, and nothing new inherits it', async () => {
    const { store, restore } = await broken();
    expect(await answer(store, 'parent')).toEqual(UNKNOWN);
    expect(await answer(store, 'child')).toEqual(UNKNOWN);
    restore();
    await store.begin('later', [], 'parent');
    expect(await answer(store, 'later')).toEqual(UNKNOWN);
  });

  it('is marked once the storage answers, so another process reads it too', async () => {
    const { kv, store, restore } = await broken();
    restore();
    expect(await answer(store, 'child')).toEqual(UNKNOWN);
    const restarted = createRunContributorStore(kv, () => {});
    expect(await answer(restarted, 'parent')).toEqual(UNKNOWN);
    expect(await answer(restarted, 'child')).toEqual(UNKNOWN);
  });
});

describe('a goal changed while its first record is being made', () => {
  async function two() {
    const { kv, store } = open();
    return { kv, first: store, other: createRunContributorStore(kv, () => {}) };
  }

  it('is not fully known when the change comes first', async () => {
    const { first, other } = await two();
    await other.joinGoal('goal', ['dan']);
    await first.beginGoal('goal', ['alice']);
    expect(await first.goalContribution('goal')).toBeUndefined();
  });

  it('is not fully known when the change lands while the first record is being written', async () => {
    const { kv, first, other } = await two();
    const commit = kv.conditionalBatch.bind(kv);
    let changed = false;
    // The first write has read that there is no record, and has not stored its own yet.
    kv.conditionalBatch = async (...parameters) => {
      if (!changed) {
        changed = true;
        await other.joinGoal('goal', ['dan']);
      }
      return commit(...parameters);
    };
    await first.beginGoal('goal', ['alice']);
    expect(await first.goalContribution('goal')).toBeUndefined();
  });

  it('holds both when the first record lands as the change is writing', async () => {
    const { kv, first, other } = await two();
    const commit = kv.conditionalBatch.bind(kv);
    let landed = false;
    // The first record is stored between the change's read and its write.
    kv.conditionalBatch = async (...parameters) => {
      if (!landed) {
        landed = true;
        await first.beginGoal('goal', ['alice']);
      }
      return commit(...parameters);
    };
    await other.joinGoal('goal', ['dan']);
    expect(await first.goalContribution('goal')).toEqual(['alice', 'dan']);
  });

  it('holds both when the first record is made first', async () => {
    const { first, other } = await two();
    await first.beginGoal('goal', ['alice']);
    await other.joinGoal('goal', ['dan']);
    expect(await first.goalContribution('goal')).toEqual(['alice', 'dan']);
  });
});

describe('a second start that adds to a record already complete', () => {
  it('leaves the run started before then not fully known', async () => {
    const { kv, store } = open();
    const other = createRunContributorStore(kv, () => {});
    const addable = Promise.withResolvers<void>();
    await store.beginPending('instance', ['alice'], 1);
    await store.complete('instance', async () => [], { instance: 1 });
    // The other process's start of the same instance lands after the child has read its parent.
    const second = addable.promise.then(() => other.beginPending('instance', ['dan'], 1));
    await store.begin('child', [], 'instance');
    expect(await answer(store, 'child')).toEqual(known('alice'));
    addable.resolve();
    await second;
    expect(await answer(store, 'instance')).toEqual(known('alice', 'dan'));
    expect(await answer(store, 'child')).toEqual(UNKNOWN);
  });

  it('does the same when the run is begun again, and not when nobody is added', async () => {
    const { store } = open();
    await store.begin('run', ['alice']);
    await store.begin('child', [], 'run');
    await store.begin('run', ['alice']);
    expect(await answer(store, 'child')).toEqual(known('alice'));
    await store.begin('run', ['dan']);
    expect(await answer(store, 'child')).toEqual(UNKNOWN);
  });
});

describe('an identifier used again', () => {
  /** An instance `alice` started, finished, and whose record is left behind. */
  async function leftover() {
    const opened = open();
    await opened.store.beginPending('used', ['alice']);
    await opened.store.complete('used', async () => [], { instance: 1 });
    await opened.store.begin('child', [], 'used');
    return opened;
  }

  it('is not fully known for a start under it, and its old children are not either', async () => {
    const { store } = await leftover();
    expect(await store.beginPending('used', ['dan'])).toBe(false);
    await store.complete('used', async () => ['eve'], { instance: 2 });
    expect(await answer(store, 'used')).toEqual(UNKNOWN);
    expect(await answer(store, 'child')).toEqual(UNKNOWN);
  });

  it.each([
    ['a start under a key', true],
    ['an instance no start recorded', false],
  ])('starts over, past the old generation, for %s', async (_, keyed) => {
    const { store } = await leftover();
    if (keyed) await store.beginPending('used', ['dan'], 2);
    await store.complete('used', async () => ['eve'], {
      instance: 2,
      createIfAbsent: !keyed,
    });
    expect(await answer(store, 'used')).toEqual(keyed ? known('dan', 'eve') : known('eve'));
    expect(await answer(store, 'child')).toEqual(UNKNOWN);
  });

  it('never answers from the old record when there is nothing to tell the new one from', async () => {
    const { store } = await leftover();
    await store.complete('used', async () => ['eve'], { instance: 2 });
    expect(await answer(store, 'used')).toEqual(UNKNOWN);
  });
});

describe('the records of runs that are gone', () => {
  const GRACE = 1000;

  /** One pass at `now` with the runs named in `there` still held. */
  const pass = (store: RunContributorStore, now: number, there: readonly string[] = []) =>
    store.reconcile({
      now,
      graceMilliseconds: GRACE,
      exists: async (runId) => there.includes(runId),
    });

  const keys = async (kv: ReturnType<typeof open>['kv']) => {
    const listed = await kv.list(PREFIX);
    return listed.map((key) => key.slice(PREFIX.length)).toSorted();
  };

  it('removes one only after two passes a grace period apart find no run', async () => {
    const { kv, store } = open();
    await store.begin('gone', ['alice']);
    await store.beginGoal('goal', ['alice']);
    await pass(store, 0);
    await pass(store, GRACE - 1);
    expect(await keys(kv)).toEqual(['goal:goal', 'gone']);
    await pass(store, GRACE);
    expect(await keys(kv)).toEqual(['goal:goal']);
  });

  it('keeps one whose run has appeared in between', async () => {
    const { kv, store } = open();
    // Its record is made before the run is: a start still under way.
    await store.begin('starting', ['alice']);
    await pass(store, 0);
    await pass(store, GRACE, ['starting']);
    await pass(store, GRACE + 1);
    expect(await keys(kv)).toEqual(['starting']);
  });

  it('keeps one waiting for its instance, and one a run still there was started from', async () => {
    const { kv, store } = open();
    await store.beginPending('starting', ['alice']);
    await store.begin('parent', ['alice']);
    await store.begin('child', ['bob'], 'parent');
    await store.join('parent', ['dan']);
    await pass(store, 0, ['child']);
    await pass(store, GRACE, ['child']);
    expect(await keys(kv)).toEqual(['child', 'parent', 'starting']);
    // Removing the parent's record would have made the child read as fully known.
    expect(await answer(store, 'child')).toEqual(UNKNOWN);
  });

  it('leaves a record written after it was read', async () => {
    const { kv, store } = open();
    await store.begin('gone', ['alice']);
    await pass(store, 0);
    const read = Promise.withResolvers<void>();
    const written = Promise.withResolvers<void>();
    const commit = kv.conditionalBatch.bind(kv);
    kv.conditionalBatch = async (...parameters) => {
      if (parameters[1].some((operation) => operation.type === 'delete')) {
        read.resolve();
        await written.promise;
      }
      return commit(...parameters);
    };
    const removing = pass(store, GRACE);
    await read.promise;
    await store.begin('gone', ['dan']);
    written.resolve();
    await removing;
    expect(await answer(store, 'gone')).toEqual(known('alice', 'dan'));
  });
});
