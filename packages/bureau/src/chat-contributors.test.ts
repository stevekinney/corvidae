/**
 * COR-3235: who shaped a chat. A request made for one run carries the earlier messages of others, so
 * a chat answers only when everyone who wrote in it is on its record, and every doubt is unknown.
 */
import {
  type ConditionalTextValueStore,
  MemoryStorage,
  textValueStore,
} from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, test } from 'bun:test';

import { createRunContributorStore } from './run-contributors';

const PREFIX = 'bureau-run-contributors:v1:context:';
const UNKNOWN = { known: false } as const;
const known = (...people: string[]) => ({ known: true, people }) as const;

function setUp(storage: ConditionalTextValueStore = textValueStore(new MemoryStorage())) {
  const records = createRunContributorStore(storage, () => {});
  /** The chat as the session store would answer for it. */
  const chat: { incarnation: string | undefined } = { incarnation: undefined };
  const current = async () => chat.incarnation;
  /** A chat made by `people`'s first run: opened, saved, sealed. */
  const make = async (people: string[], incarnation = 'first') => {
    await records.chats.open('chat', people, current);
    chat.incarnation = incarnation;
    await records.chats.seal('chat', incarnation);
  };
  const add = (people: string[] | undefined, writer = chat.incarnation) =>
    records.chats.add('chat', people, writer, current);
  const read = (incarnation = chat.incarnation ?? 'first') =>
    records.chats.contributorsOf('chat', incarnation);
  return { records, storage, chat, current, make, add, read };
}

/** Storage whose conditional writes wait for `release` while `held` says so. */
function barrier() {
  const inner = textValueStore(new MemoryStorage());
  const gate = Promise.withResolvers<void>();
  const state = { hold: 0, waiting: 0 };
  const storage: ConditionalTextValueStore = {
    ...inner,
    get: (key) => inner.get(key),
    list: (prefix) => inner.list(prefix),
    set: (key, value) => inner.set(key, value),
    delete: (key) => inner.delete(key),
    async conditionalBatch(conditions, operations) {
      if (state.hold > 0) {
        state.hold -= 1;
        state.waiting += 1;
        await gate.promise;
      }
      return inner.conditionalBatch(conditions, operations);
    },
  };
  return { storage, state, release: () => gate.resolve() };
}

/** Storage that refuses every write while `down`. */
function refusing() {
  const inner = textValueStore(new MemoryStorage());
  const state = { down: false };
  const refused = () => Promise.reject(new Error('storage is down'));
  const storage: ConditionalTextValueStore = {
    ...inner,
    get: (key) => inner.get(key),
    list: (prefix) => inner.list(prefix),
    set: (key, value) => (state.down ? refused() : inner.set(key, value)),
    delete: (key) => inner.delete(key),
    conditionalBatch: (conditions, operations) =>
      state.down ? refused() : inner.conditionalBatch(conditions, operations),
  };
  return { storage, state };
}

describe('the stored record of a chat', () => {
  test('is pinned in each of its three states', async () => {
    const { records, storage, make, add, current } = setUp();
    await records.chats.open('new', ['bob'], current);
    await make(['alice']);
    await add(['bob']);
    await records.chats.open('nobody-knows', undefined, current);

    expect(await storage.get(`${PREFIX}new`)).toBe(
      '{"version":1,"state":"pending","people":["bob"],"generation":0}',
    );
    expect(await storage.get(`${PREFIX}chat`)).toBe(
      '{"version":1,"state":"complete","people":["alice","bob"],"generation":1,"incarnation":"first"}',
    );
    expect(await storage.get(`${PREFIX}nobody-knows`)).toBe(
      '{"version":1,"state":"unknown","generation":0}',
    );
  });

  test.each([
    ['damaged text', '{'],
    ['a newer version', '{"version":2,"state":"complete","people":["a"],"generation":0}'],
    [
      'an unknown field',
      '{"version":1,"state":"complete","people":["a"],"generation":0,"incarnation":"first","x":1}',
    ],
    ['no incarnation', '{"version":1,"state":"complete","people":["a"],"generation":0}'],
    [
      'a pending record with an incarnation',
      '{"version":1,"state":"pending","people":["a"],"generation":0,"incarnation":"first"}',
    ],
    [
      'more than 64 people',
      JSON.stringify({
        version: 1,
        state: 'complete',
        people: Array.from({ length: 65 }, (_, index) => `p${index}`),
        generation: 0,
        incarnation: 'first',
      }),
    ],
  ])('reads as not known with %s, and no write makes it known', async (_, text) => {
    const { storage, chat, add, read, make } = setUp();
    await storage.set(`${PREFIX}chat`, text);
    chat.incarnation = 'first';
    expect(await read()).toEqual(UNKNOWN);

    await add(['alice']);
    await make(['alice']);
    expect(await read()).toEqual(UNKNOWN);
  });

  test('is not a run’s, so the sweep of records of gone runs leaves it', async () => {
    const { records, make, read } = setUp();
    await make(['alice']);
    const asked: string[] = [];
    const sweep = (now: number) =>
      records.reconcile({
        now,
        graceMilliseconds: 1,
        exists: async (runId) => {
          asked.push(runId);
          return false;
        },
      });
    await sweep(0);
    await sweep(10);
    expect(asked).toEqual([]);
    expect(await read()).toEqual(known('alice'));
  });
});

describe('a chat', () => {
  test('gains everyone who writes in it and never loses one', async () => {
    const { make, add, read } = setUp();
    await make(['alice']);
    await add(['bob']);
    await add(['alice']);
    await add([]);
    expect(await read()).toEqual(known('alice', 'bob'));
  });

  test('is not known once someone unnamed writes in it', async () => {
    const { make, add, read } = setUp();
    await make(['alice']);
    await add(undefined);
    await add(['alice']);
    expect(await read()).toEqual(UNKNOWN);
  });

  test('is not known past 64 people', async () => {
    const { make, add, read } = setUp();
    await make(['alice']);
    await add(Array.from({ length: 64 }, (_, index) => `p${index}`));
    expect(await read()).toEqual(UNKNOWN);
  });

  test('that has words and no record stays not known', async () => {
    const { chat, add, read, make } = setUp();
    chat.incarnation = 'imported';
    await add(['alice']);
    expect(await read()).toEqual(UNKNOWN);
    await make(['alice'], 'imported');
    expect(await read()).toEqual(UNKNOWN);
  });

  test('made again under its id answers nothing from before', async () => {
    const { chat, make, add, read, records, current } = setUp();
    await make(['mallory']);
    chat.incarnation = undefined;
    await records.chats.open('chat', ['alice'], current);
    chat.incarnation = 'second';
    expect(await read()).toEqual(UNKNOWN);
    // Someone joins before the creator seals: they are on the record the creator seals.
    await add(['bob']);
    await records.chats.seal('chat', 'second');
    expect(await read()).toEqual(known('alice', 'bob'));
    // A late write for the body that is gone touches nothing.
    await add(['mallory'], 'first');
    await add(undefined, 'first');
    expect(await read()).toEqual(known('alice', 'bob'));
    expect(await read('first')).toEqual(UNKNOWN);
  });

  test('that was deleted takes no late write', async () => {
    const { chat, make, add, records, current, storage } = setUp();
    await make(['alice']);
    await records.chats.forget('chat', 'first');
    chat.incarnation = undefined;
    await add(['mallory'], 'first');
    await records.chats.add('chat', ['mallory'], undefined, current);
    expect(await storage.get(`${PREFIX}chat`)).toBeNull();
  });

  test('forgets only the body that was deleted', async () => {
    const { make, read, records } = setUp();
    await make(['alice'], 'second');
    await records.chats.forget('chat', 'first');
    expect(await read()).toEqual(known('alice'));
  });

  test('copied by a fork holds its source’s people, and is not known otherwise', async () => {
    const { records, make } = setUp();
    await make(['alice']);
    const source = { chatId: 'chat', incarnation: 'first' };
    await records.chats.copy(source, { chatId: 'fork', incarnation: 'f' });
    expect(await records.chats.contributorsOf('fork', 'f')).toEqual(known('alice'));

    await records.chats.copy(
      { chatId: 'chat', incarnation: 'gone' },
      { chatId: 'other', incarnation: 'o' },
    );
    expect(await records.chats.contributorsOf('other', 'o')).toEqual(UNKNOWN);
  });
});

describe('writes that race', () => {
  test('a run that opens a chat saved and not yet sealed keeps its first writer', async () => {
    const { records, chat, current, read } = setUp();
    await records.chats.open('chat', ['alice'], current);
    chat.incarnation = 'first';
    // The second run read the chat before the save, so it too takes itself for the first.
    await records.chats.open('chat', ['bob'], current);
    await records.chats.seal('chat', 'first');
    expect(await read()).toEqual(known('alice', 'bob'));
  });

  test('two people writing at once are both on the record', async () => {
    const held = barrier();
    const { make, add, read } = setUp(held.storage);
    await make(['alice']);
    held.state.hold = 1;
    const bob = add(['bob']);
    await add(['carol']);
    expect(held.state.waiting).toBe(1);
    held.release();
    await bob;
    expect(await read()).toEqual(known('alice', 'bob', 'carol'));
  });

  test('a fork while its source is being written takes whoever was recorded before', async () => {
    const held = barrier();
    const { make, add, records } = setUp(held.storage);
    await make(['alice']);
    held.state.hold = 1;
    // Not recorded yet, so their words cannot be in the history the fork copied.
    const bob = add(['bob']);
    await records.chats.copy(
      { chatId: 'chat', incarnation: 'first' },
      { chatId: 'fork', incarnation: 'f' },
    );
    expect(await records.chats.contributorsOf('fork', 'f')).toEqual(known('alice'));
    held.release();
    await bob;
  });

  test('a delete and a recreate while a late write is held leave the new chat alone', async () => {
    const held = barrier();
    const { make, add, read, records, chat, current } = setUp(held.storage);
    await make(['alice']);
    held.state.hold = 1;
    const late = add(['mallory'], 'first');
    await records.chats.forget('chat', 'first');
    chat.incarnation = undefined;
    await records.chats.open('chat', ['bob'], current);
    chat.incarnation = 'second';
    await records.chats.seal('chat', 'second');
    held.release();
    await late;
    expect(await read()).toEqual(known('bob'));
  });

  test('a write that cannot be recorded is refused, and leaves the chat not known', async () => {
    const failing = refusing();
    const { make, add, read } = setUp(failing.storage);
    await make(['alice']);
    failing.state.down = true;
    expect(await rejectionOf(add(['bob']))).toMatchObject({
      message: 'Who shaped the chat could not be recorded.',
      // A start that this refuses is told by it whether to try again.
      cause: { message: 'storage is down' },
    });
    expect(await read()).toEqual(UNKNOWN);
    failing.state.down = false;
    expect(await read()).toEqual(UNKNOWN);
  });

  test('a write that could not be recorded refuses none that comes once storage is back', async () => {
    const failing = refusing();
    const { make, add, read } = setUp(failing.storage);
    await make(['alice']);
    failing.state.down = true;
    await rejectionOf(add(['bob']));
    failing.state.down = false;
    // Nothing read the chat in between, which would have marked it too.
    await add(['carol']);
    expect(await read()).toEqual(UNKNOWN);
  });

  test('a crash after the record and before the words leaves a new chat not known', async () => {
    const { records, chat, current, read, add } = setUp();
    await records.chats.open('chat', ['alice'], current);
    chat.incarnation = 'first';
    // Never sealed. A later writer joins, and cannot make it complete.
    await add(['alice']);
    expect(await read()).toEqual(UNKNOWN);
  });
});
