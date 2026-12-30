/** A listing narrowed by what a caller looks for in a session's summary. */
import { MemoryStorage, textValueStore } from '@lostgradient/storage';
import { describe, expect, it, spyOn } from 'bun:test';
import { createConversationHistory } from 'conversationalist';

import { createAgentSession } from '../agent-session';
import { createSessionStore } from './create-session-store';

async function seededStore() {
  const values = textValueStore(new MemoryStorage());
  const store = createSessionStore(values);
  for (const [id, waits] of [
    ['a', true],
    ['b', false],
    ['c', true],
    ['d', false],
    ['e', true],
  ] as const) {
    const conversationHistory = createConversationHistory();
    await store.save(
      createAgentSession({ id, agentName: 'agent', conversationHistory, metadata: { waits } }),
    );
  }
  return { values, store };
}

const waiting = {
  matches: ({ metadata }: { metadata: object }) => 'waits' in metadata && metadata.waits === true,
};

describe('listing the sessions whose summary matches', () => {
  it('filters before it pages, so every page is full of matches', async () => {
    const { store } = await seededStore();

    const first = await store.list({ ...waiting, limit: 2 });
    const second = await store.list({ ...waiting, limit: 2, offset: 2 });

    expect(first).toHaveLength(2);
    expect([...first, ...second].map(({ id }) => id).toSorted()).toEqual(['a', 'c', 'e']);
  });

  it('reads the body of no session it turns down', async () => {
    const { values, store } = await seededStore();
    const read = spyOn(values, 'get');

    await store.list({ matches: () => false });

    expect(read.mock.calls).toEqual([['agent-session:summary-index']]);
  });
});
