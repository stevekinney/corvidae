import type { GenerateResponse, ProviderStop } from '@lostgradient/operative/provider-kit';
import { assertProviderStop } from '@lostgradient/operative/provider-kit';

/**
 * Maps a Messages `stop_reason` to the shared classification. `end_turn`, `stop_sequence` and
 * `tool_use` are normal ends. `max_tokens` and `model_context_window_exceeded` are the output
 * limit's siblings: the response was cut short. `refusal` is the model declining. `pause_turn` is a
 * turn the model paused for a server tool, which the loop has no way to resume, so ending the run
 * on it would present half an answer as complete. A value the table does not list is unrecognized;
 * a missing one is no terminal signal when a stream never sent it and unrecognized on a whole
 * response, which always carries the field.
 */
export function classifyAnthropicStopReason(
  stopReason: string | null | undefined,
  missing: 'no-terminal-signal' | 'unrecognized',
): ProviderStop {
  switch (stopReason) {
    case 'end_turn':
    case 'stop_sequence':
      return 'stop';
    case 'tool_use':
      return 'tool-calls';
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'output-limit';
    case 'refusal':
      return 'refusal';
    case 'pause_turn':
      return 'paused';
    case undefined:
    case null:
      return missing;
    default:
      return 'unrecognized';
  }
}

/**
 * Fails typed unless a Messages response ended normally, before any of its text or tool calls is
 * returned. A refusal's category and explanation, when the response carries them, go in the error.
 */
export function assertAnthropicStop(options: {
  stopReason: string | null | undefined;
  /** `unrecognized` for a whole response, `no-terminal-signal` for a stream. */
  missing: 'no-terminal-signal' | 'unrecognized';
  usage: GenerateResponse['usage'];
  toolCallCount: number;
  stopDetails?: { category?: string | null; explanation?: string | null } | null | undefined;
}): void {
  const { stopReason, usage, toolCallCount, stopDetails } = options;
  const said = [stopDetails?.category, stopDetails?.explanation].filter(
    (value): value is string => typeof value === 'string' && value !== '',
  );
  assertProviderStop({
    provider: 'anthropic',
    stop: classifyAnthropicStopReason(stopReason, options.missing),
    rawStop: stopReason ?? undefined,
    usage,
    toolCallCount,
    ...(said.length > 0 ? { detail: said.join(': ') } : {}),
  });
}
