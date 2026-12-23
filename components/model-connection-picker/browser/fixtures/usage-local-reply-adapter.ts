/**
 * The local consumer's own conversion from what its subscription harness reports about one reply to
 * `UsageRecord`. It imports types only: no server, provider or wire package. Everything is made up.
 */
import type { UsageQuota, UsageRecord } from '@lostgradient/model-connection-picker/usage';

type Window = {
  readonly percentLeft: string;
  readonly resetsAt: number;
  /** Left out when the harness does not say whether anything stops a call at the limit. */
  readonly enforcement?: 'enforced' | 'observed';
};

export type LocalReply = {
  readonly model: string;
  readonly inputTokens: string;
  readonly cachedTokens: string;
  /** Left out when the harness reports none, which is not zero. */
  readonly outputTokens?: string;
  readonly thinkingTokens: string;
  /** The share of the plan's five-hour window still left, when the harness says. */
  readonly allowance?: Window;
  readonly weeklyAllowance?: Window;
  /** Present while the harness is still counting the reply. */
  readonly countedSoFar?: string;
};

export function fromLocalReply(reply: LocalReply): UsageRecord {
  const counted = (value: string) => ({ quality: 'provider-reported', value }) as const;
  const quota = (label: string, window: string, share: Window): UsageQuota => ({
    label,
    window,
    enforcement: share.enforcement ?? 'unknown',
    resetsAt: share.resetsAt,
    remainingShare: { quality: 'provider-reported', percent: share.percentLeft },
  });
  const { allowance, weeklyAllowance } = reply;
  // Each allowance stands on its own: the harness may report either without the other.
  const quotas = [
    ...(allowance === undefined ? [] : [quota('Five-hour allowance', '5 hours', allowance)]),
    ...(weeklyAllowance === undefined
      ? []
      : [quota('Weekly allowance', '7 days', weeklyAllowance)]),
  ];
  return {
    model: reply.model,
    billing: 'plan',
    runtime: 'local',
    tokens: {
      input: counted(reply.inputTokens),
      cachedInput: counted(reply.cachedTokens),
      output:
        reply.outputTokens === undefined ? { quality: 'unknown' } : counted(reply.outputTokens),
      reasoning: { quality: 'estimated', value: reply.thinkingTokens },
    },
    charge: { kind: 'covered-by-plan' },
    ...(reply.countedSoFar === undefined ? {} : { partial: { covered: reply.countedSoFar } }),
    ...(quotas.length === 0 ? {} : { quotas }),
  };
}
