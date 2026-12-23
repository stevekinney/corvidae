/**
 * The local consumer's own conversion from what its subscription harness reports about one reply to
 * `UsageRecord`. It imports types only: no server, provider or wire package. Everything is made up.
 */
import type { UsageRecord } from '@lostgradient/model-connection-picker/usage';

export type LocalReply = {
  readonly model: string;
  readonly inputTokens: string;
  readonly cachedTokens: string;
  /** Left out when the harness reports none, which is not zero. */
  readonly outputTokens?: string;
  readonly thinkingTokens: string;
  /** The share of the plan's window still left, when the harness says. */
  readonly allowance?: {
    readonly percentLeft: string;
    readonly resetsAt: number;
    /** The harness only reports the limit; nothing stops a call at it. */
    readonly reportedOnly?: boolean;
  };
  /** Present while the harness is still counting the reply. */
  readonly countedSoFar?: string;
};

export function fromLocalReply(reply: LocalReply): UsageRecord {
  const counted = (value: string) => ({ quality: 'measured', value }) as const;
  return {
    model: reply.model,
    billing: 'plan',
    ranOn: 'worker',
    tokens: {
      input: counted(reply.inputTokens),
      cachedInput: counted(reply.cachedTokens),
      output:
        reply.outputTokens === undefined ? { quality: 'unknown' } : counted(reply.outputTokens),
      reasoning: { quality: 'estimated', value: reply.thinkingTokens },
    },
    charge: { kind: 'covered-by-plan' },
    ...(reply.countedSoFar === undefined ? {} : { partial: { covered: reply.countedSoFar } }),
    ...(reply.allowance === undefined
      ? {}
      : {
          quota: [
            {
              id: 'five-hour',
              label: 'Five-hour allowance',
              window: '5 hours',
              resetsAt: reply.allowance.resetsAt,
              enforcement: reply.allowance.reportedOnly === true ? 'observed' : 'enforced',
              remainingShare: { quality: 'measured', percent: reply.allowance.percentLeft },
            },
          ],
        }),
  };
}
