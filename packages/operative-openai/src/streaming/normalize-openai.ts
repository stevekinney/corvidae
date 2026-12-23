import type {
  NormalizerState,
  StreamBlock,
  StreamEvent,
  StreamState,
} from '@lostgradient/operative/provider-kit';
import {
  buildState,
  findBlock,
  ProviderContractError,
  ProviderError,
  unstatedCounts,
} from '@lostgradient/operative/provider-kit';
import type { OpenAIChatCompletionChunk } from '../openai-types';

/** Tracked state for an in-progress OpenAI tool call. */
type ToolCallTracker = {
  blockId: string;
  toolName: string;
  arguments: string;
};

type NormalizeOpenAIStreamDependencies = {
  buildState: typeof buildState;
  findBlock: typeof findBlock;
};

/**
 * Normalizes an OpenAI Chat Completions streaming response into a
 * provider-agnostic AsyncIterable of StreamEvents.
 *
 * Handles `delta.content` for text, `delta.tool_calls` for tool calls,
 * `finish_reason` for completion, and `usage` for token tracking.
 */
export async function* normalizeOpenAIStream(
  stream: AsyncIterable<OpenAIChatCompletionChunk>,
  dependencies: NormalizeOpenAIStreamDependencies = {
    buildState,
    findBlock,
  },
  options: { readonly messageId?: string } = {},
): AsyncIterable<StreamEvent> {
  const messageId = options.messageId ?? 'message';
  let textPartSequence = 0;
  let textPartComplete = false;
  const { buildState: dependencyBuildState, findBlock: dependencyFindBlock } = dependencies;
  const state: NormalizerState = {
    blocks: [],
    hasUsageData: false,
    promptTokens: undefined,
    completionTokens: undefined,
  };
  const { blocks } = state;
  /** Map from OpenAI tool call index → our tracker */
  const toolTrackers = new Map<number, ToolCallTracker>();

  let accumulatedText = '';
  let textBlockId: string | undefined;

  for await (const chunk of stream) {
    // Handle usage before checking for choices — OpenAI sends a final
    // usage-only chunk with choices: [] when stream_options.include_usage
    // is enabled.
    if (chunk.usage) {
      state.hasUsageData = true;
      const { prompt_tokens, completion_tokens, total_tokens } = chunk.usage;
      state.promptTokens = prompt_tokens;
      state.completionTokens = completion_tokens;
      yield {
        type: 'stream:usage',
        usage: {
          prompt: prompt_tokens ?? 0,
          completion: completion_tokens ?? 0,
          total: total_tokens ?? (prompt_tokens ?? 0) + (completion_tokens ?? 0),
          ...unstatedCounts(prompt_tokens, completion_tokens, total_tokens),
        },
      };
    }

    // A provider failure ends the stream at its error: nothing follows it, not even
    // `stream:complete`.
    if (chunk.error) {
      const code = Number(chunk.error.code ?? Number.NaN);
      const prompt = state.promptTokens ?? 0;
      const completion = state.completionTokens ?? 0;
      yield {
        type: 'stream:error',
        error: new ProviderError({
          provider: 'openai',
          cause: chunk.error,
          message: `[provider:openai] ${chunk.error.message ?? 'The stream reported an error'}`,
          statusCode: Number.isInteger(code) ? code : undefined,
          usage: state.hasUsageData
            ? {
                prompt,
                completion,
                total: prompt + completion,
                ...unstatedCounts(state.promptTokens, state.completionTokens),
              }
            : undefined,
        }),
      };
      return;
    }

    const choice = chunk.choices[0];
    if (!choice) continue;

    const { delta, finish_reason } = choice;

    for (const field of ['audio', 'function_call'] as const) {
      if (delta[field] !== undefined && delta[field] !== null) {
        // The stream ends at its error: nothing follows it, not even `stream:complete`.
        yield {
          type: 'stream:error',
          error: new ProviderContractError({
            provider: 'openai',
            reason: 'unlisted-block',
            blockType: field,
            partIndex: 0,
            usage: undefined,
          }),
        };
        return;
      }
    }

    // Handle text content
    if (delta.content !== undefined && delta.content !== null && delta.content !== '') {
      // Lazily create a text block
      if (!textBlockId) {
        textBlockId = `text-${blocks.length}`;
        const block: StreamBlock = {
          id: textBlockId,
          type: 'text',
          index: blocks.length,
          content: '',
          complete: false,
        };
        blocks.push(block);
        yield { type: 'stream:block-start', block: { ...block } };
      }

      if (textPartSequence === 0)
        yield { type: 'stream:part-start', messageId, partIndex: 0, kind: 'text' };
      textPartSequence += 1;
      yield {
        type: 'stream:part-delta',
        messageId,
        partIndex: 0,
        sequence: textPartSequence,
        delta: { kind: 'text', text: delta.content },
      };

      const block = dependencyFindBlock(blocks, textBlockId);
      if (block) {
        block.content += delta.content;
        accumulatedText += delta.content;

        yield {
          type: 'stream:block-delta',
          block: { ...block },
          delta: delta.content,
        };
        yield {
          type: 'stream:text-delta',
          content: delta.content,
          accumulated: accumulatedText,
        };
      }
    }

    // Handle tool calls
    if (delta.tool_calls) {
      for (const toolCall of delta.tool_calls) {
        const { index } = toolCall;
        let tracker = toolTrackers.get(index);

        if (!tracker && toolCall.id && toolCall.function?.name) {
          // New tool call
          const blockId = toolCall.id;
          const toolName = toolCall.function.name;

          tracker = { blockId, toolName, arguments: '' };
          toolTrackers.set(index, tracker);

          const block: StreamBlock = {
            id: blockId,
            type: 'tool-call',
            index: blocks.length,
            content: '',
            complete: false,
            toolName,
            partialArguments: '',
          };
          blocks.push(block);

          yield { type: 'stream:block-start', block: { ...block } };
          yield { type: 'stream:tool-call-start', toolName, blockId };
        }

        if (tracker && toolCall.function?.arguments) {
          const args = toolCall.function.arguments;
          tracker.arguments += args;

          const block = dependencyFindBlock(blocks, tracker.blockId);
          if (block) {
            block.content += args;
            block.partialArguments = tracker.arguments;
          }

          yield {
            type: 'stream:block-delta',
            block: block
              ? { ...block }
              : {
                  id: tracker.blockId,
                  type: 'tool-call',
                  index: 0,
                  content: tracker.arguments,
                  complete: false,
                  toolName: tracker.toolName,
                  partialArguments: tracker.arguments,
                },
            delta: args,
          };
          yield {
            type: 'stream:tool-call-delta',
            toolName: tracker.toolName,
            blockId: tracker.blockId,
            partialArguments: tracker.arguments,
          };
        }
      }
    }

    // Handle finish — complete blocks immediately but defer the
    // stream:complete event until after the loop so that a trailing
    // usage-only chunk (OpenAI's stream_options.include_usage) is captured.
    if (finish_reason) {
      if (textPartSequence > 0 && !textPartComplete) {
        textPartComplete = true;
        yield {
          type: 'stream:part-complete',
          messageId,
          partIndex: 0,
          part: { type: 'text', text: accumulatedText },
        };
      }
      // Complete the text block if one exists
      if (textBlockId) {
        const textBlock = dependencyFindBlock(blocks, textBlockId);
        if (textBlock) {
          textBlock.complete = true;
          yield { type: 'stream:block-complete', block: { ...textBlock } };
        }
      }

      // Complete all tool call blocks
      for (const [, tracker] of toolTrackers) {
        const block = dependencyFindBlock(blocks, tracker.blockId);
        if (block) {
          block.complete = true;
          yield { type: 'stream:block-complete', block: { ...block } };
        }

        let parsedArgs: unknown = tracker.arguments;
        try {
          parsedArgs = JSON.parse(tracker.arguments);
        } catch {
          // Keep as string if not valid JSON
        }
        yield {
          type: 'stream:tool-call-complete',
          toolName: tracker.toolName,
          blockId: tracker.blockId,
          arguments: parsedArgs,
        };
      }
    }
  }

  // Emit stream:complete after the loop so any trailing usage-only chunk
  // has been processed and buildState() includes the final usage data.
  const finalState: StreamState = {
    ...dependencyBuildState(state),
    complete: true,
  };
  yield { type: 'stream:complete', state: finalState };
}
