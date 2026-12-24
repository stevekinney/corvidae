import { describe, expect, it } from 'bun:test';

import {
  readSocketAttachment,
  storeSocketAttachment,
  type SocketAttachment,
} from './hibernating-attachment.ts';

const attachment: SocketAttachment = {
  backchannel: 1,
  session: { sessionId: 'session-a' },
  subscriptions: [
    { id: 'sub_1', operation: 'probe.events', input: {}, after: -1, caughtUp: false },
  ],
};

/** A socket that keeps what it can and throws past its limit, as the runtime's does. */
function socket(limit: number) {
  const state: { stored?: unknown } = {};
  return {
    state,
    serializeAttachment(value: unknown) {
      if (JSON.stringify(value).length > limit) throw new Error('attachment too large');
      state.stored = structuredClone(value);
    },
  };
}

describe('readSocketAttachment', () => {
  it('reads version 1 and nothing else', () => {
    expect(readSocketAttachment(structuredClone(attachment))).toEqual(attachment);
    for (const value of [
      null,
      { ...attachment, backchannel: 0 },
      { ...attachment, backchannel: 2 },
      { ...attachment, subscriptions: [{ id: 'sub_1' }] },
      { ...attachment, subscriptions: [{ ...attachment.subscriptions[0], after: 1.5 }] },
    ]) {
      expect(readSocketAttachment(value)).toBeUndefined();
    }
  });
});

describe('storeSocketAttachment', () => {
  it('keeps the previous attachment when the new one does not fit', () => {
    const held = socket(1_000);

    expect(storeSocketAttachment(held, attachment)).toBe(true);
    expect(storeSocketAttachment(held, { ...attachment, session: 'x'.repeat(1_000) })).toBe(false);
    expect(held.state.stored).toEqual(attachment);
  });

  it('refuses one that would stop fitting as its positions grow', () => {
    const held = socket(JSON.stringify(attachment).length);

    expect(storeSocketAttachment(held, attachment)).toBe(false);
    expect(held.state.stored).toBeUndefined();
  });

  it('stores what it was given, not the worst case it tried', () => {
    const held = socket(1_000);
    storeSocketAttachment(held, attachment);

    expect(held.state.stored).toEqual(attachment);
  });
});
