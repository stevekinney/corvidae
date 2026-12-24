import type { GenerateResponse, ProviderStop } from '@lostgradient/operative/provider-kit';
import { assertProviderStop } from '@lostgradient/operative/provider-kit';

/** The prompt feedback a response carries when Gemini blocks the prompt before generating. */
export interface GeminiPromptFeedback {
  readonly blockReason?: string | undefined;
  readonly blockReasonMessage?: string | undefined;
}

/**
 * Maps a candidate's `finishReason` to the shared classification. `STOP` is the normal end, with or
 * without function calls. `MAX_TOKENS` is the output limit. The safety family is the filter:
 * `SAFETY`, `RECITATION`, `LANGUAGE`, `BLOCKLIST`, `PROHIBITED_CONTENT`, `SPII` and the image
 * variants of them. `MALFORMED_FUNCTION_CALL`, `UNEXPECTED_TOOL_CALL` and `TOO_MANY_TOOL_CALLS` are
 * the model producing a call the API itself rejects, which is a provider-reported error. `OTHER`,
 * `NO_IMAGE`, `IMAGE_OTHER`, `FINISH_REASON_UNSPECIFIED` and any value the table does not list say
 * nothing the adapter can act on, so they are unrecognized; a candidate with none is no terminal
 * signal.
 */
function classifyGeminiFinishReason(finishReason: string | undefined): ProviderStop {
  switch (finishReason) {
    case 'STOP':
      return 'stop';
    case 'MAX_TOKENS':
      return 'output-limit';
    case 'SAFETY':
    case 'RECITATION':
    case 'LANGUAGE':
    case 'BLOCKLIST':
    case 'PROHIBITED_CONTENT':
    case 'SPII':
    case 'IMAGE_SAFETY':
    case 'IMAGE_PROHIBITED_CONTENT':
    case 'IMAGE_RECITATION':
      return 'content-filter';
    case 'MALFORMED_FUNCTION_CALL':
    case 'UNEXPECTED_TOOL_CALL':
    case 'TOO_MANY_TOOL_CALLS':
      return 'provider-error';
    case undefined:
      return 'no-terminal-signal';
    default:
      return 'unrecognized';
  }
}

/**
 * Fails typed unless a Gemini response ended normally, before any of its text or function calls is
 * returned. A prompt Gemini blocked has no candidate and fails as the filter, with the block reason
 * and message; a response with neither a candidate nor feedback is no terminal signal. A
 * `finishMessage`, which is where Gemini explains a malformed call, goes in the error.
 */
export function assertGeminiStop(options: {
  candidate:
    | { readonly finishReason?: string | undefined; readonly finishMessage?: string | undefined }
    | undefined;
  promptFeedback: GeminiPromptFeedback | undefined;
  usage: GenerateResponse['usage'];
  toolCallCount: number;
}): void {
  const { candidate, promptFeedback, usage, toolCallCount } = options;
  if (candidate === undefined && promptFeedback?.blockReason !== undefined) {
    const message = promptFeedback.blockReasonMessage;
    assertProviderStop({
      provider: 'gemini',
      stop: 'content-filter',
      rawStop: promptFeedback.blockReason,
      usage,
      toolCallCount,
      detail: `The prompt was blocked (${promptFeedback.blockReason})${message ? `: ${message}` : ''}`,
    });
  }
  assertProviderStop({
    provider: 'gemini',
    stop: classifyGeminiFinishReason(candidate?.finishReason ?? undefined),
    // The wire can say `null`, which is no value of the provider's.
    rawStop: candidate?.finishReason ?? undefined,
    usage,
    toolCallCount,
    ...(candidate?.finishMessage ? { detail: candidate.finishMessage } : {}),
  });
}
