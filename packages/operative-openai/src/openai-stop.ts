import type { ProviderName, ProviderStop } from '@lostgradient/operative/provider-kit';
import { assertProviderStop } from '@lostgradient/operative/provider-kit';

/**
 * Maps a Chat Completions `finish_reason` to the shared classification. `stop`, `tool_calls` and
 * the legacy `function_call` are normal ends; `length` is the output limit; `content_filter` is the
 * filter. Anything else, and a response that carries none, is not a completion the adapter can
 * vouch for: a missing value is no terminal signal, and a value the table does not list is
 * unrecognized.
 */
export function classifyChatCompletionsFinishReason(
  finishReason: string | null | undefined,
): ProviderStop {
  switch (finishReason) {
    case 'stop':
      return 'stop';
    case 'tool_calls':
    case 'function_call':
      return 'tool-calls';
    case 'length':
      return 'output-limit';
    case 'content_filter':
      return 'content-filter';
    case undefined:
    case null:
      return 'no-terminal-signal';
    default:
      return 'unrecognized';
  }
}

/**
 * Fails typed unless a Chat Completions response ended normally, before any of its text or tool
 * calls is returned. A non-empty `refusal` with no text content is a refusal whatever the
 * `finish_reason` says (OpenAI ends a refusal with a plain `stop`), and its text goes in the error.
 * The check is shared by every adapter over this wire shape.
 *
 * @param options.finishReason - The response's `finish_reason`, or the last non-null one a stream sent.
 * @param options.refusal - The message's `refusal`, assembled across deltas for a stream.
 */
export function assertChatCompletionsStop(options: {
  provider: ProviderName;
  finishReason: string | null | undefined;
  refusal: unknown;
  /** The message's text content, assembled across deltas for a stream. */
  content: unknown;
  usage: Parameters<typeof assertProviderStop>[0]['usage'];
  toolCallCount: number;
  /** A gateway's own table for its `finish_reason` values; defaults to Chat Completions'. */
  classify?: ((finishReason: string | null | undefined) => ProviderStop) | undefined;
}): void {
  const { provider, finishReason, refusal, content, usage, toolCallCount } = options;
  const classify = options.classify ?? classifyChatCompletionsFinishReason;
  const rawStop = finishReason ?? undefined;
  const hasText = typeof content === 'string' && content !== '';
  // A refusal that comes with an answer is model output kept in metadata; one with no text is the
  // whole response, and a tool call beside it is not one to run.
  if (typeof refusal === 'string' && refusal !== '' && !hasText) {
    assertProviderStop({
      provider,
      stop: 'refusal',
      rawStop,
      usage,
      toolCallCount,
      detail: `The model said: ${refusal}`,
    });
  }
  assertProviderStop({
    provider,
    stop: classify(finishReason),
    rawStop,
    usage,
    toolCallCount,
  });
}
