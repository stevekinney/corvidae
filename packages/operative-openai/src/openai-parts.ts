import type { JSONValue, MultiModalContent } from 'conversationalist';

import type { GenerateResponse } from '@lostgradient/operative/provider-kit';
import { defineOwn, ProviderContractError } from '@lostgradient/operative/provider-kit';

/** Message fields the OpenAI Chat Completions mapping table lists. Anything else is an extension. */
const KNOWN_MESSAGE_FIELDS: ReadonlySet<string> = new Set([
  'content',
  'role',
  'tool_calls',
  'refusal',
  'annotations',
  'audio',
  'function_call',
]);

/** Fields whose presence is output the adapter cannot map; the request never asks for either. */
const UNMAPPED_MESSAGE_FIELDS = ['audio', 'function_call'] as const;

/** What {@link mapOpenAIMessage} returns for one assistant message: the ordered parts and the metadata that did not fit a part. */
export interface OpenAIMessageMapping {
  /** The message's content as ordered parts: one text part, or none when the content is empty or `null`. */
  readonly parts: MultiModalContent[];
  /** The refusal, annotations and unmodeled fields the message carried; `undefined` when none. */
  readonly metadata: Record<string, JSONValue> | undefined;
}

function jsonSafe(value: unknown): JSONValue | undefined {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? undefined : (JSON.parse(serialized) as JSONValue);
  } catch {
    return undefined;
  }
}

/**
 * Maps one OpenAI assistant message (a whole completion's, or a stream's accumulation of deltas) to
 * ordered parts and metadata. Every field lands somewhere or fails loudly:
 *
 * - `content` becomes one text part (none when empty or `null`); tool calls are the caller's.
 * - `refusal` and `annotations` are model output that used to vanish; they go to `metadata`.
 *   Annotations are not text-part `citations`: that field is Anthropic's replay format, and it
 *   would be replayed to Anthropic on a fallover.
 * - `audio` and `function_call` throw a {@link ProviderContractError}: audio output is unadvertised
 *   and the factory never asks for it, and the deprecated function call has no mapping.
 * - A field the SDK does not declare (`reasoning_content` on DeepSeek, Groq, LM Studio, and others
 *   `baseURL` documents) is kept in `metadata.providerExtensions` when it is JSON-safe.
 */
export function mapOpenAIMessage(
  message: Record<string, unknown>,
  usage: GenerateResponse['usage'],
): OpenAIMessageMapping {
  for (const field of UNMAPPED_MESSAGE_FIELDS) {
    const value = message[field];
    if (value !== undefined && value !== null) {
      throw new ProviderContractError({
        provider: 'openai',
        reason: 'unlisted-block',
        blockType: field,
        partIndex: 0,
        usage,
        // Callers map a message only after its finish reason was checked, or when canceled.
        stopSeen: true,
      });
    }
  }

  const parts: MultiModalContent[] = [];
  const content = message['content'];
  if (typeof content === 'string' && content !== '') parts.push({ type: 'text', text: content });

  const metadata: Record<string, JSONValue> = {};
  const refusal = message['refusal'];
  if (typeof refusal === 'string' && refusal !== '') metadata['refusal'] = refusal;
  const annotations = message['annotations'];
  if (annotations !== undefined && annotations !== null) {
    const safe = jsonSafe(annotations);
    if (safe !== undefined) metadata['annotations'] = safe;
  }

  const extensions: Record<string, JSONValue> = {};
  for (const [field, value] of Object.entries(message)) {
    if (KNOWN_MESSAGE_FIELDS.has(field) || value === undefined || value === null) continue;
    const safe = jsonSafe(value);
    if (safe !== undefined) extensions[field] = safe;
  }
  if (Object.keys(extensions).length > 0) metadata['providerExtensions'] = extensions;

  return { parts, metadata: Object.keys(metadata).length > 0 ? metadata : undefined };
}

/**
 * Folds one streamed delta field into the assembled message: strings concatenate across deltas,
 * arrays accumulate (entries that share a numeric `index` are one entry in pieces, as OpenRouter
 * documents for `reasoning_details`), anything else keeps its latest value. A provider chooses the
 * field name, so it is stored as an own entry even when it is `__proto__`.
 */
export function mergeAssembledField(
  assembled: Record<string, unknown>,
  field: string,
  value: unknown,
): void {
  const previous = Object.hasOwn(assembled, field) ? assembled[field] : undefined;
  if (Array.isArray(value) && Array.isArray(previous)) {
    defineOwn(assembled, field, mergeEntries(previous as unknown[], value as unknown[]));
    return;
  }
  defineOwn(
    assembled,
    field,
    typeof value === 'string' && typeof previous === 'string' ? previous + value : value,
  );
}

/** The fields of an indexed array entry whose pieces concatenate; every other field is the latest. */
const PIECEWISE_FIELDS: ReadonlySet<string> = new Set(['text', 'summary', 'data']);

function indexOf(entry: unknown): number | undefined {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return undefined;
  const index = (entry as { index?: unknown }).index;
  return typeof index === 'number' ? index : undefined;
}

function mergeEntries(previous: readonly unknown[], incoming: readonly unknown[]): unknown[] {
  const merged = [...previous];
  for (const entry of incoming) {
    const index = indexOf(entry);
    const at = index === undefined ? -1 : merged.findIndex((held) => indexOf(held) === index);
    if (at === -1) {
      merged.push(entry);
      continue;
    }
    const held = merged[at] as Record<string, unknown>;
    const next: Record<string, unknown> = { ...held };
    for (const [key, piece] of Object.entries(entry as Record<string, unknown>)) {
      if (piece === undefined || piece === null) continue;
      const before = Object.hasOwn(held, key) ? held[key] : undefined;
      defineOwn(
        next,
        key,
        PIECEWISE_FIELDS.has(key) && typeof piece === 'string' && typeof before === 'string'
          ? before + piece
          : piece,
      );
    }
    merged[at] = next;
  }
  return merged;
}
