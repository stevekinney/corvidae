/**
 * COR-3729 — a store given a `creationFence` creates no session under an ID whose fence key holds a
 * record, however the write arrives: the key is a condition of the batch that would create the body.
 * A session that is there is saved as ever.
 */
import {
  type ConditionalTextValueStore,
  MemoryStorage,
  textValueStore,
} from '@lostgradient/storage';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, it } from 'bun:test';
import { createConversationHistory } from 'conversationalist';

import { createAgentSession } from '../agent-session';
import { createSessionStore } from './create-session-store';

class IdentifierTaken extends Error {}

const keyOf = (id: string) => `taken:${id}`;

function open(kv: ConditionalTextValueStore = textValueStore(new MemoryStorage())) {
  const refused: string[] = [];
  const sessions = createSessionStore(kv, {
    creationFence: {
      keyOf,
      refusal: (session, stored) => {
        refused.push(`${session.id}: ${stored}`);
        return new IdentifierTaken(session.id);
      },
    },
  });
  return { kv, sessions, refused };
}

const sessionOf = (id: string) =>
  createAgentSession({
    id,
    agentName: 'default',
    conversationHistory: createConversationHistory({ id }),
  });

describe('a session store with a creation fence', () => {
  it('creates a session whose fence key is absent', async () => {
    const { sessions, refused } = open();
    await sessions.save(sessionOf('free'));
    await sessions.update('other', () => sessionOf('other'));

    expect(await sessions.exists('free')).toBe(true);
    expect(await sessions.exists('other')).toBe(true);
    expect(refused).toEqual([]);
  });

  it('refuses to create one whose fence key holds a record, and writes nothing', async () => {
    const { kv, sessions, refused } = open();
    await kv.set(keyOf('gone'), 'the record');

    expect(await rejectionOf(sessions.save(sessionOf('gone')))).toBeInstanceOf(IdentifierTaken);
    expect(await rejectionOf(sessions.update('gone', () => sessionOf('gone')))).toBeInstanceOf(
      IdentifierTaken,
    );

    expect(refused).toEqual(['gone: the record', 'gone: the record']);
    expect(await sessions.exists('gone')).toBe(false);
    expect(await sessions.outbox.pending()).toEqual([]);
  });

  it('refuses one whose record arrives after the update decided to create it', async () => {
    const { kv, sessions } = open();
    const raced = sessions.update('raced', async () => {
      await kv.set(keyOf('raced'), 'the record');
      return sessionOf('raced');
    });

    expect(await rejectionOf(raced)).toBeInstanceOf(IdentifierTaken);
    expect(await sessions.exists('raced')).toBe(false);
  });

  it('goes on saving a session that is there', async () => {
    const { kv, sessions } = open();
    await sessions.save(sessionOf('kept'));
    await kv.set(keyOf('kept'), 'the record');

    await sessions.update('kept', (current) => ({
      ...current!,
      metadata: { ...current!.metadata, note: 'still here' },
    }));

    const kept = await sessions.load('kept');
    expect(kept?.metadata['note']).toBe('still here');
  });
});
