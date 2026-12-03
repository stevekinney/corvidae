/**
 * Cache key generation strategies for LLM response caching.
 *
 * Two built-in strategies are provided:
 * - `conversationHashKey`: hashes every message and the whole request that goes with it, the most
 *   thorough deduplication.
 * - `lastMessageKey`: hashes only the last user message and system prompt, plus the request's
 *   settings, useful when earlier history doesn't meaningfully affect the response.
 *
 * Either key covers what changes the answer: the tool definitions the model sees, the response
 * format, the generation settings and the steering route. A request that differs in any of them is
 * never served another request's answer. The key format changed with COR-3029, so an entry stored
 * under an earlier key is never read again. TTL is checked only on read, so such an entry stays in
 * the store until `maxEntries` eviction removes it as one of the oldest.
 */

import { sha256HexSync } from '@lostgradient/cryptography';
import type { Message } from 'conversationalist';

import type { GenerateContext } from '../types';

/** The part of a message that reaches the model: its role, content and tool call or result. */
function messageIdentity(message: Message): unknown {
  return [message.role, message.content, message.toolCall ?? null, message.toolResult ?? null];
}

/** The tool definitions the model is offered, in a stable order. */
function toolDefinitions(context: GenerateContext): unknown {
  return context.toolbox
    .toJSON({ format: 'json-schema' })
    .toSorted((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}

/** Everything about the request, other than its messages, that changes the answer. */
function requestSettings(context: GenerateContext): unknown {
  return [
    toolDefinitions(context),
    context.responseFormat ?? null,
    context.maximumTokens ?? null,
    context.toolChoice ?? null,
    context.steering ?? null,
  ];
}

/**
 * Generates a cache key by hashing the full conversation (every message part, including tool calls
 * and tool results), the tool definitions and the request's settings.
 */
export function conversationHashKey(context: GenerateContext): string {
  const messages = context.conversation.getMessages().map(messageIdentity);
  return sha256HexSync(JSON.stringify([messages, requestSettings(context)]));
}

/**
 * Generates a cache key by hashing only the last user message, the system prompt and the request's
 * settings. Ignores the conversation history prefix, making it suitable for stateless
 * query-response caching.
 */
export function lastMessageKey(context: GenerateContext): string {
  const messages = context.conversation.getMessages();
  const systemMessage = messages.find((message) => message.role === 'system');
  const lastUser = messages.findLast((message) => message.role === 'user');
  return sha256HexSync(
    JSON.stringify([
      systemMessage === undefined ? null : messageIdentity(systemMessage),
      lastUser === undefined ? null : messageIdentity(lastUser),
      requestSettings(context),
    ]),
  );
}
