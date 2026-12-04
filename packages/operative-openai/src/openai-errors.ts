import {
  isProviderContractError,
  ProviderContractError,
  type GenerateResponse,
} from '@lostgradient/operative/provider-kit';

const PROVIDER = 'openai';

/** The Chat Completions finish reason for a response cut off at the output-token limit. */
export const OUTPUT_LIMIT_FINISH_REASON = 'length';

/**
 * Thrown when a Chat Completions response stopped at the output-token limit
 * (`finish_reason: "length"`), whole or streamed. The response is discarded: its text is cut short
 * and any tool call in it may carry cut-off arguments, so nothing in it is returned or executed. A
 * run over this provider ends with `finishReason: 'error'` and this error.
 *
 * It is a {@link ProviderContractError} with the `truncated-stream` reason and keeps that class's
 * `name`, so Operative's loop treats it as one wherever it checks, across package copies included:
 * it is never retried, because the same request would stop at the same limit, and `usage`, the
 * billed usage of the discarded response, still counts toward the run.
 */
export class OpenAIOutputLimitError extends ProviderContractError {
  /** The Chat Completions finish reason. */
  readonly finishReason = OUTPUT_LIMIT_FINISH_REASON;
  /** The completion identifier of the discarded response, when reported. */
  readonly responseId: string | undefined;

  constructor(options: {
    usage: GenerateResponse['usage'];
    responseId?: string | undefined;
    toolCallCount: number;
  }) {
    super({
      provider: PROVIDER,
      reason: 'truncated-stream',
      blockType: options.toolCallCount > 0 ? 'tool_call' : 'text',
      partIndex: 0,
      usage: options.usage,
    });
    const discarded =
      options.toolCallCount > 0
        ? `its text and ${options.toolCallCount} tool call(s) were discarded unexecuted`
        : 'its text was discarded';
    this.message = `[provider:${PROVIDER}] the response stopped at the output-token limit; ${discarded}.`;
    this.responseId = options.responseId;
  }
}

/** Structural guard for {@link OpenAIOutputLimitError}, for a copy loaded from another package instance. */
export function isOpenAIOutputLimitError(error: unknown): error is OpenAIOutputLimitError {
  if (error instanceof OpenAIOutputLimitError) return true;
  return (
    isProviderContractError(error) &&
    error.provider === PROVIDER &&
    (error as unknown as Record<string, unknown>)['finishReason'] === OUTPUT_LIMIT_FINISH_REASON
  );
}
