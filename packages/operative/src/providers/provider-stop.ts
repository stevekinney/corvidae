import type { TokenUsage } from 'conversationalist';

import { ProviderContractError, type ProviderContractReason } from './errors.ts';
import type { ProviderName } from './types.ts';

/**
 * Why a provider response ended, normalized across vendors. Each adapter maps its vendor's own
 * values to one of these and hands the result to {@link assertProviderStop}.
 *
 * - `stop` and `tool-calls` are the two normal ends.
 * - `output-limit`: the response hit the output-token limit, so its text is cut short and any
 *   tool-call arguments may be cut off.
 * - `content-filter`: the provider withheld or cut the response for safety or content policy.
 * - `refusal`: the model declined to answer.
 * - `paused`: the provider paused the turn (for example to continue a server-side tool) and the
 *   adapter cannot resume it.
 * - `provider-error`: the provider reported a failure inside an otherwise successful response.
 *   A transient one is a retryable `ProviderError` instead and never reaches this type.
 * - `no-terminal-signal`: the response or stream ended with no stop signal at all.
 * - `unrecognized`: the vendor sent a value the adapter's table does not list.
 */
export type ProviderStop =
  | 'stop'
  | 'tool-calls'
  | 'output-limit'
  | 'content-filter'
  | 'refusal'
  | 'paused'
  | 'provider-error'
  | 'no-terminal-signal'
  | 'unrecognized';

/** The stops that are not normal ends: each one makes {@link assertProviderStop} throw. */
export type AbnormalProviderStop = Exclude<ProviderStop, 'stop' | 'tool-calls'>;

const REASON_BY_STOP: Record<AbnormalProviderStop, ProviderContractReason> = {
  // The output limit keeps the reason COR-3028 gave it, so a caller that matched it still does.
  'output-limit': 'truncated-stream',
  'content-filter': 'content-filtered',
  refusal: 'refused',
  paused: 'paused-turn',
  'provider-error': 'provider-reported-error',
  'no-terminal-signal': 'no-terminal-signal',
  unrecognized: 'unrecognized-stop',
};

const DESCRIPTION_BY_STOP: Record<AbnormalProviderStop, string> = {
  'output-limit': 'stopped at the output-token limit',
  'content-filter': 'was stopped by the provider content filter',
  refusal: 'was a refusal',
  paused: 'paused the turn, which the adapter cannot resume',
  'provider-error': 'ended with an error the provider reported',
  'no-terminal-signal': 'ended with no terminal stop signal',
  unrecognized: 'ended with a stop value the adapter does not recognize',
};

/**
 * Thrown by {@link assertProviderStop} when a provider response ended abnormally. The response is
 * discarded: nothing in it is returned or executed, because its text may be cut short and a tool
 * call in it may carry cut-off arguments.
 *
 * It is a {@link ProviderContractError} and keeps that class's `name`, so Operative's loop treats
 * it as one wherever it checks, across package copies included: it is never retried, because the
 * same request would end the same way, and `usage`, the billed usage of the discarded response,
 * still counts toward the run.
 */
export class ProviderStopError extends ProviderContractError {
  /** The normalized stop. */
  readonly stop: AbnormalProviderStop;
  /** The vendor's own value, or `undefined` when the response carried none. */
  readonly rawStop: string | undefined;
  /** How many tool calls the discarded response carried. */
  readonly toolCallCount: number;
  /** What the vendor said about the stop, such as a refusal's text; `undefined` when nothing. */
  readonly detail: string | undefined;

  constructor(options: {
    provider: ProviderName;
    stop: AbnormalProviderStop;
    rawStop: string | undefined;
    usage: TokenUsage | undefined;
    toolCallCount: number;
    detail?: string | undefined;
  }) {
    super({
      provider: options.provider,
      reason: REASON_BY_STOP[options.stop],
      blockType: options.toolCallCount > 0 ? 'tool_call' : 'text',
      partIndex: 0,
      usage: options.usage,
    });
    const raw = options.rawStop === undefined ? '' : ` (provider value "${options.rawStop}")`;
    const discarded =
      options.toolCallCount > 0
        ? `its text and ${options.toolCallCount} tool call(s) were discarded unexecuted`
        : 'its text was discarded';
    this.message = `[provider:${options.provider}] the response ${DESCRIPTION_BY_STOP[options.stop]}${raw}; ${discarded}.${options.detail === undefined || options.detail === '' ? '' : ` ${options.detail}`}`;
    this.detail = options.detail;
    this.stop = options.stop;
    this.rawStop = options.rawStop;
    this.toolCallCount = options.toolCallCount;
  }
}

/**
 * Throws a {@link ProviderStopError} unless the response ended normally. Every adapter calls it
 * once per whole response and once per drained stream, before it returns any text or tool call,
 * so an abnormal end is never mistaken for an answer. An unrecognized stop fails closed too: a
 * wrong success costs more than a failed run.
 *
 * A transient failure the provider reports (a 502 inside the body, say) is not this error: the
 * adapter throws a retryable `ProviderError` for it.
 */
export function assertProviderStop(options: {
  provider: ProviderName;
  stop: ProviderStop;
  rawStop: string | undefined;
  usage: TokenUsage | undefined;
  toolCallCount: number;
  /** What the vendor said about the stop (a refusal's text, say); it joins the error's message. */
  detail?: string | undefined;
}): void {
  const { stop } = options;
  if (stop === 'stop' || stop === 'tool-calls') return;
  throw new ProviderStopError({ ...options, stop });
}
