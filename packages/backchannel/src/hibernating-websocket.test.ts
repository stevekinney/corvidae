import { describe, expect, it } from 'bun:test';

import {
  readSocketAttachment,
  SOCKET_ATTACHMENT_LIMIT_BYTES,
  storeSocketAttachment,
  type SocketAttachment,
} from './hibernating-websocket.ts';

const attachment: SocketAttachment = {
  backchannel: 1,
  session: { sessionId: 'session-a' },
  subscriptions: [
    { id: 'sub_1', operation: 'probe.events', input: {}, after: -1, caughtUp: false },
  ],
};

/** A socket that enforces the limit the way workerd does: it throws and keeps what it had. */
function socket() {
  const state: { stored?: unknown } = {};
  return {
    state,
    serializeAttachment(value: unknown) {
      if (JSON.stringify(value).length > SOCKET_ATTACHMENT_LIMIT_BYTES) {
        throw new Error('attachment too large');
      }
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
    const held = socket();

    expect(storeSocketAttachment(held, attachment)).toBe(true);
    const tooLarge = { ...attachment, session: 'x'.repeat(SOCKET_ATTACHMENT_LIMIT_BYTES) };
    expect(storeSocketAttachment(held, tooLarge)).toBe(false);
    expect(held.state.stored).toEqual(attachment);
  });
});
