import { describe, expect, test } from 'bun:test';

import {
  appendMessages,
  createConversationHistory,
  markMessageFollowUp,
} from '../components/chat/builders.ts';
import type { ConversationHistory } from '../components/chat/conversation-model.ts';
import { createDelivery } from './session-controller-delivery.ts';

/** One message the person sent, and the facts about it. */
function sent() {
  let conversation: ConversationHistory = appendMessages(
    createConversationHistory({ id: 'thread' }),
    {
      role: 'user',
      content: 'Check order 4476.',
    },
  );
  const id = conversation.ids[0]!;
  conversation = markMessageFollowUp(conversation, id);
  const delivery = createDelivery(
    () => conversation,
    (next) => {
      conversation = next;
    },
  );
  const says = () => conversation.messages[id]?.metadata['_deliveryStatus'];
  const present = () => conversation.messages[id] !== undefined;
  return { delivery, id, says, present, history: () => conversation };
}

describe('what a row says of its message', () => {
  test('is being sent while it waits for a run, and not sent once nothing could send it', () => {
    const { delivery, id, says } = sent();
    delivery.wait(id);
    expect(says()).toBe('sending');
    delivery.release(id);
    expect(says()).toBe('failed');
  });

  test('is sent once the thread holds it, whatever else is said of it after', () => {
    const { delivery, id, says } = sent();
    delivery.take(id);
    delivery.release(id);
    delivery.carry(id);
    delivery.endTurn();
    expect(says()).toBeUndefined();
  });

  test('is sent while a request carries it, and a turn that ends does not end the request', () => {
    const { delivery, id, says } = sent();
    delivery.announce(id);
    expect(says()).toBeUndefined();
    delivery.endTurn();
    expect(delivery.carries(id)).toBe(true);
    expect(says()).toBeUndefined();
    delivery.settle(id);
    expect(says()).toBe('failed');
  });

  test('waits for the last of the requests that carry it', () => {
    const { delivery, id, says } = sent();
    delivery.announce(id);
    delivery.announce(id);
    delivery.settle(id);
    delivery.endTurn();
    expect(says()).toBeUndefined();
    delivery.settle(id);
    expect(says()).toBe('failed');
  });

  test('keeps a removed message out of a conversation written from before the removal', () => {
    const { delivery, id, present, history } = sent();
    const before = history();
    delivery.remove(id);
    expect(present()).toBe(false);
    expect(delivery.settleAll(before).messages[id]).toBeUndefined();
  });

  test('gives a removed message its row back, as sent, when the thread holds it', () => {
    const { delivery, id, says, history } = sent();
    const before = history();
    delivery.remove(id);
    delivery.take(id);
    expect(delivery.removed(id)).toBe(false);
    expect(delivery.settleAll(before).messages[id]).toBeDefined();
    delivery.remove(id);
    expect(delivery.removed(id)).toBe(false);
    expect(says()).toBeUndefined();
  });
});
