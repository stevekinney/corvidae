import {
  clearMessageDeliveryStatus,
  markMessageDeliveryFailed,
  markMessageDeliveryPending,
  removeMessage,
} from '../components/chat/builders.ts';
import type { ConversationHistory } from '../components/chat/conversation-model.ts';
import { getOwn } from '../utilities/get-own.ts';

/** The facts about one message the person sent, each kept once. */
type DeliveryFacts = {
  /** The host's thread holds it: the host said so, or a read of the thread showed it. */
  held: boolean;
  /** A request that starts a turn carries it, and has had no answer. */
  carried: boolean;
  /** It is on its way to a run that is going, or waits for the page to read one. */
  waiting: boolean;
  /**
   * A host that cannot take a message back accepted it. It reads as sent, and may still be sent
   * again if its run ends without it.
   */
  accepted: boolean;
  /** The person took it away. */
  removed: boolean;
};

/**
 * What a message's row says: nothing (it reads as sent), being sent, not sent, or that it has no
 * row. The thread holding it outranks everything, the person's removal included.
 */
function deliveryOf(facts: DeliveryFacts): 'sending' | 'failed' | 'gone' | undefined {
  const { held, carried, waiting, accepted, removed } = facts;
  if (held) return undefined;
  if (removed) return 'gone';
  // A message a turn's own request carries reads as the message that opened the turn does.
  if (carried || accepted) return undefined;
  return waiting ? 'sending' : 'failed';
}

/**
 * The one place a row's delivery status is written. Every other part of the session changes a
 * fact here, and the status follows from the facts, so a row the thread holds never reads as not
 * sent, and none reads as being sent with nothing left that could send it.
 */
export function createDelivery(
  getConversation: () => ConversationHistory,
  update: (conversation: ConversationHistory) => void,
) {
  const held = new Set<string>();
  const carried = new Set<string>();
  const waiting = new Set<string>();
  const accepted = new Set<string>();
  /** The carried messages whose request the host said it has not had an answer to. */
  const unanswered = new Set<string>();
  /**
   * How many of the host's requests carrying each message are still out. A Stop ends the turn
   * and not its request, which the host may yet take.
   */
  const out = new Map<string, number>();
  /** The messages there is a fact about. A row with none is left as it is. */
  const known = new Set<string>();
  /** The messages the person took away. */
  const removed = new Set<string>();

  /** `conversation` with the row saying what its facts say. */
  const settled = (conversation: ConversationHistory, id: string): ConversationHistory => {
    const row = getOwn(conversation.messages, id);
    if (row === undefined) return conversation;
    if (!known.has(id)) return conversation;
    const status = deliveryOf({
      held: held.has(id),
      carried: carried.has(id) || out.has(id),
      waiting: waiting.has(id),
      accepted: accepted.has(id),
      removed: removed.has(id),
    });
    // A turn that rewrites the conversation from before the removal does not bring it back.
    if (status === 'gone') return removeMessage(conversation, id);
    if (row.metadata['_deliveryStatus'] === status) return conversation;
    if (status === 'sending') return markMessageDeliveryPending(conversation, id);
    if (status === 'failed') return markMessageDeliveryFailed(conversation, id);
    return clearMessageDeliveryStatus(conversation, id);
  };
  const write = (id: string): void => {
    known.add(id);
    const conversation = getConversation();
    const next = settled(conversation, id);
    if (next !== conversation) update(next);
  };
  const forget = (id: string): void => {
    carried.delete(id);
    waiting.delete(id);
    unanswered.delete(id);
    accepted.delete(id);
  };

  return {
    /** `conversation` with every row there is a fact about saying what its facts say. */
    settleAll: (conversation: ConversationHistory): ConversationHistory =>
      conversation.ids.reduce(settled, conversation),
    holds: (id: string): boolean => held.has(id),
    waits: (id: string): boolean => waiting.has(id),
    /** Whether the host said a request carried it, and has not said it was taken. */
    unanswered: (id: string): boolean => unanswered.has(id),
    /** Whether the person removed it, and the thread has not been seen to hold it. */
    removed: (id: string): boolean => removed.has(id) && !held.has(id),
    /** The person took it away, and it is never sent. */
    remove(id: string): void {
      removed.add(id);
      forget(id);
      write(id);
    },
    /** The thread holds it. */
    take(id: string): void {
      held.add(id);
      out.delete(id);
      forget(id);
      write(id);
    },
    /** A host that cannot take it back accepted it. */
    accept(id: string): void {
      accepted.add(id);
      write(id);
    },
    /** A turn that starts now takes it along. */
    carry(id: string): void {
      waiting.delete(id);
      accepted.delete(id);
      if (!held.has(id)) carried.add(id);
      write(id);
    },
    /** The host's word that a request carries it, and has had no answer. */
    announce(id: string): void {
      if (held.has(id)) return;
      unanswered.add(id);
      carried.add(id);
      out.set(id, (out.get(id) ?? 0) + 1);
      write(id);
    },
    /** The host's word that such a request is over, and did not say the message was taken. */
    settle(id: string): void {
      const left = (out.get(id) ?? 0) - 1;
      if (left > 0) out.set(id, left);
      else if (out.delete(id)) write(id);
    },
    /** It is on its way to a run, or waits for one to be read. */
    wait(id: string): void {
      carried.delete(id);
      accepted.delete(id);
      waiting.add(id);
      write(id);
    },
    /** Nothing that could send it is left. */
    release(id: string): void {
      forget(id);
      write(id);
    },
    carries: (id: string): boolean => carried.has(id) || out.has(id),
    /** As `release`, for a turn that rewrites the whole conversation as it fails. */
    failTurn(conversation: ConversationHistory, id: string): ConversationHistory {
      // Whether its request was answered is still to be asked, until `endTurn`.
      carried.delete(id);
      waiting.delete(id);
      accepted.delete(id);
      known.add(id);
      return conversation.ids.reduce(settled, conversation);
    },
    /**
     * A turn's request is over. A message the host announced and never said was taken was not;
     * one only the turn itself took along keeps the row the turn left it.
     */
    endTurn(): void {
      const ids = [...carried];
      for (const id of ids) {
        const lost = unanswered.has(id);
        forget(id);
        if (lost) write(id);
      }
      unanswered.clear();
    },
    clear(): void {
      out.clear();
      for (const facts of [held, carried, waiting, accepted, unanswered, known, removed])
        facts.clear();
    },
  };
}

export type Delivery = ReturnType<typeof createDelivery>;
