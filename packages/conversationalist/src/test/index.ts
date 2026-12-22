import type { InstructionContext } from '../composition/conditional-section';
import { createConversationHistory } from '../conversation';
import { type ConversationEnvironment, simpleTokenEstimator } from '../environment';
import { Conversation, type ConversationEvent } from '../history';
import type { ConversationHistory, MessagePlugin, TokenEstimator } from '../types';

/** Overrides for a deterministic test conversation environment. */
export interface TestConversationEnvironmentOptions {
  /** Identifiers returned before generated fallbacks. */
  identifiers?: readonly string[];
  /** Fixed ISO time or a clock callback. */
  now?: string | (() => string);
  /** Token estimator to use for test messages. */
  estimateTokens?: TokenEstimator;
  /** Message plugins installed in the environment. */
  plugins?: readonly MessagePlugin[];
  /** Prefix for generated fallback identifiers. */
  identifierPrefix?: string;
}

/** Create an environment with deterministic clock and identifier defaults. */
export function createTestConversationEnvironment(
  options: TestConversationEnvironmentOptions = {},
): ConversationEnvironment {
  let identifierIndex = 0;
  const identifierPrefix = options.identifierPrefix ?? 'test-id';
  const nowValue = options.now;

  return {
    now: typeof nowValue === 'function' ? nowValue : () => nowValue ?? '2024-01-01T00:00:00.000Z',
    randomId: () => {
      const identifier = options.identifiers?.[identifierIndex];
      identifierIndex += 1;
      return identifier ?? `${identifierPrefix}-${identifierIndex}`;
    },
    estimateTokens: options.estimateTokens ?? simpleTokenEstimator,
    plugins: [...(options.plugins ?? [])],
  };
}

/** Environment returned by the test factory. */
export type TestConversationEnvironment = ReturnType<typeof createTestConversationEnvironment>;

/** Create a conversation backed by a deterministic test environment. */
export function createTestConversation(
  initial?: ConversationHistory,
  options: TestConversationEnvironmentOptions = {},
): Conversation {
  const environment = createTestConversationEnvironment(options);
  return new Conversation(
    initial ?? createConversationHistory(undefined, environment),
    environment,
  );
}

/** Recorded conversation events and a way to clear or dispose the listeners. */
export type ConversationRecorder = {
  /** Events captured in delivery order. */
  events: ConversationEvent[];
  /** Remove captured events without removing listeners. */
  clear: () => void;
  [key: symbol]: () => void;
};

/** Record change, push, and undo events until the recorder is disposed. */
export function createConversationRecorder(conversation: Conversation): ConversationRecorder {
  const events: ConversationEvent[] = [];
  const changeHandler = (event: ConversationEvent) => {
    events.push(event);
  };
  const pushHandler = (event: ConversationEvent) => {
    events.push(event);
  };
  const undoHandler = (event: ConversationEvent) => {
    events.push(event);
  };

  conversation.addEventListener('change', changeHandler);
  conversation.addEventListener('push', pushHandler);
  conversation.addEventListener('undo', undoHandler);

  return {
    events,
    clear: () => {
      events.length = 0;
    },
    [Symbol.dispose]: () => {
      conversation.removeEventListener('change', changeHandler);
      conversation.removeEventListener('push', pushHandler);
      conversation.removeEventListener('undo', undoHandler);
    },
  };
}

/** Build an instruction context from the supplied test fields. */
export function createTestInstructionContext(
  options: Partial<InstructionContext> = {},
): InstructionContext {
  const context: InstructionContext = {};
  if (options.toolNames !== undefined) context.toolNames = options.toolNames;
  if (options.step !== undefined) context.step = options.step;
  if (options.metadata !== undefined) context.metadata = options.metadata;
  return context;
}
