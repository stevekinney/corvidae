import { expect, test } from 'bun:test';

import { waitUntil } from '@lostgradient/testing/wait-until';

import { withWorker, type WorkerBindings } from './workerd.ts';

const entry = new URL('./fixtures/hibernating-room-worker.ts', import.meta.url).pathname;
const durableObjects = { ROOM: 'Room' };

/** Open a socket into the room, recording what it receives and whether it closed. */
async function join({ dispatchFetch }: WorkerBindings, room: string) {
  const response = await dispatchFetch(`https://rooms.test/${room}`, {
    headers: { upgrade: 'websocket' },
  });
  const socket = response.webSocket;
  if (socket === null) throw new Error(`The room ${room} did not answer with a socket`);
  const received: string[] = [];
  let closed = false;
  socket.addEventListener('message', ({ data }) => void received.push(data as string));
  socket.addEventListener('close', () => void (closed = true));
  socket.accept();
  /** Send one message and resolve to the room's reply. */
  const say = async (message: string): Promise<string | undefined> => {
    const heard = received.length;
    socket.send(message);
    await waitUntil(() => received.length > heard, { message: `a reply to ${message}` });
    return received.at(-1);
  };
  return { say, isClosed: () => closed };
}

test('keeps a hibernatable socket open while a new instance takes over', async () => {
  await withWorker({ entry, durableObjects }, async (bindings) => {
    const member = await join(bindings, 'lobby');
    expect(await member.say('first')).toBe('first:1');
    expect(await member.say('second')).toBe('second:2');

    await bindings.evictDurableObject('ROOM', { name: 'lobby' });

    // The count starts again, so a new instance heard this on the same socket.
    expect(await member.say('third')).toBe('third:1');
    expect(member.isClosed()).toBe(false);
  });
});

test("closes the sockets of an object named by id when webSockets is 'close'", async () => {
  const sqlite = { ROOM: { className: 'Room', useSQLite: true } };
  await withWorker({ entry, durableObjects: sqlite }, async (bindings) => {
    const member = await join(bindings, 'lobby');
    // Miniflare's type for the namespace does not resolve without the Workers types.
    const namespace = (await bindings.getDurableObjectNamespace('ROOM')) as unknown as {
      idFromName(name: string): { toString(): string };
    };
    const id = namespace.idFromName('lobby').toString();

    await bindings.evictDurableObject('ROOM', { id }, { webSockets: 'close' });

    await waitUntil(member.isClosed, { message: 'the socket to close' });
  });
});

test('evicts what its arguments said when it was called', async () => {
  await withWorker({ entry, durableObjects }, async (bindings) => {
    const member = await join(bindings, 'lobby');
    expect(await member.say('before')).toBe('before:1');
    const object = { name: 'lobby' };
    const options: { webSockets: 'hibernate' | 'close' } = { webSockets: 'hibernate' };

    const eviction = bindings.evictDurableObject('ROOM', object, options);
    object.name = 'never-started';
    options.webSockets = 'close';
    await eviction;

    expect(await member.say('after')).toBe('after:1');
  });
});

// An undefined id or name reaches Miniflare as `idFromName(undefined)`, the object "undefined".
test('evicts the named object when the id beside the name is undefined', async () => {
  await withWorker({ entry, durableObjects }, async (bindings) => {
    const member = await join(bindings, 'lobby');
    const bystander = await join(bindings, 'undefined');
    expect(await member.say('before')).toBe('before:1');
    expect(await bystander.say('before')).toBe('before:1');
    const object: { name: string; id: string | undefined } = { name: 'lobby', id: undefined };

    await bindings.evictDurableObject('ROOM', object);

    expect(await member.say('after')).toBe('after:1');
    expect(await bystander.say('after')).toBe('after:2');
  });
});

test('rejects an object without a string id or name, and evicts nothing', async () => {
  await withWorker({ entry, durableObjects }, async (bindings) => {
    const bystander = await join(bindings, 'undefined');
    expect(await bystander.say('before')).toBe('before:1');
    // What a JavaScript caller can pass.
    const invalid: unknown[] = [{}, { id: undefined }, { name: 5 }, { id: null, name: 'lobby' }];

    for (const object of invalid) {
      const failure = await bindings.evictDurableObject('ROOM', object as { name: string }).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(TypeError);
      expect(failure).toHaveProperty('message', 'A Durable Object needs a string id or name');
    }

    expect(await bystander.say('after')).toBe('after:2');
  });
});

test('evicts a binding that only a wrangler file declares', async () => {
  const wrangler = new URL('./fixtures/wrangler/room.jsonc', import.meta.url).pathname;
  await withWorker({ entry, wrangler }, async (bindings) => {
    const member = await join(bindings, 'lobby');
    expect(await member.say('before')).toBe('before:1');

    await bindings.evictDurableObject('ROOM', { name: 'lobby' });

    expect(await member.say('after')).toBe('after:1');
  });
});

test('evicts the class the Worker started with after the caller edits its options', async () => {
  const declared = { ROOM: { className: 'Room' } };
  await withWorker({ entry, durableObjects: declared }, async (bindings) => {
    const member = await join(bindings, 'lobby');
    expect(await member.say('before')).toBe('before:1');
    declared.ROOM.className = 'Renamed';

    await bindings.evictDurableObject('ROOM', { name: 'lobby' });

    expect(await member.say('after')).toBe('after:1');
  });
});

test('rejects an unknown binding with a TypeError', async () => {
  await withWorker({ entry, durableObjects }, async ({ evictDurableObject }) => {
    // `constructor` is a name every plain object inherits.
    for (const binding of ['MISSING', 'constructor']) {
      const failure = await evictDurableObject(binding, { name: 'lobby' }).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(TypeError);
      expect(failure).toHaveProperty('message', `No Durable Object binding named "${binding}"`);
    }
  });
});
