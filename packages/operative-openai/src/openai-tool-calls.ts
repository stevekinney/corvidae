import type { ToolCallInput } from 'armorer/protocol';

import type { GenerateResponse, ProviderName } from '@lostgradient/operative/provider-kit';
import { ToolCallParseError } from '@lostgradient/operative/provider-kit';

/** A function tool call as a Chat Completions response carries it. */
export interface FunctionToolCallEntry {
  /** Provider-assigned call identifier. */
  readonly id: string;
  /** Function name and its serialized arguments. */
  readonly function: { readonly name: string; readonly arguments: string };
}

/**
 * Parses a whole response's function tool calls, strictly. Armorer's `parseOpenAIToolCalls`
 * swallows a parse failure into `{}`, so a call with cut-off or malformed arguments would run a
 * tool whose parameters are all optional with defaults the model never chose. This throws the same
 * {@link ToolCallParseError} the streamed paths throw for the same input, carrying the response's
 * usage. Empty arguments are no arguments, as they are for a tool with no parameters.
 */
export function parseFunctionToolCalls(
  toolCalls: readonly FunctionToolCallEntry[] | undefined,
  context: { provider: ProviderName; usage: GenerateResponse['usage'] },
): ToolCallInput[] {
  return (toolCalls ?? []).map((call) => {
    const raw = call.function.arguments;
    let parsed: unknown = {};
    if (raw !== '') {
      try {
        parsed = JSON.parse(raw) as unknown;
      } catch (cause) {
        throw new ToolCallParseError({
          provider: context.provider,
          toolName: call.function.name,
          toolCallId: call.id,
          rawArguments: raw,
          cause,
          usage: context.usage,
        });
      }
    }
    return { id: call.id, name: call.function.name, arguments: parsed };
  });
}
