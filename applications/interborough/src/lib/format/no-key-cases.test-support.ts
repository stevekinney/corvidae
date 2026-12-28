/**
 * The records of a run that used no API key, and what every surface says of each (COR-3266, the
 * table of the contract's second amendment). Each surface's test runs every row.
 */
import type { TaskView } from '~/src/lib/bureau-tasks.ts';

type Usage = NonNullable<TaskView['usage']>;

export type NoKeyCase = {
  readonly record: string;
  readonly usage: Usage;
  readonly cost: string;
  /** The same cost in the middle of a sentence, or `null` when the footer says it is unknown. */
  readonly inSentence: string | null;
  readonly sources: readonly string[];
};

const usage = (extra: Partial<Usage>): Usage => ({
  promptTokens: 700,
  completionTokens: 800,
  totalTokens: 1500,
  costUsd: null,
  ...extra,
});

export const NO_KEY_CASES: readonly NoKeyCase[] = [
  {
    record: 'none, no amount',
    usage: usage({ billing: ['none'], costIncomplete: true }),
    cost: 'Nothing billed',
    inSentence: 'nothing billed',
    sources: ['No key needed'],
  },
  {
    record: 'none, an estimate from a list price',
    usage: usage({ billing: ['none'], costUsd: 0.12, costBasis: 'estimated' }),
    cost: 'Nothing billed',
    inSentence: 'nothing billed',
    sources: ['No key needed'],
  },
  {
    record: 'none, a charge the provider reported',
    usage: usage({ billing: ['none'], costUsd: 0.12, costBasis: 'reported' }),
    cost: '$0.12',
    inSentence: '$0.12',
    sources: ['No key needed'],
  },
  {
    record: 'none, a zero amount',
    usage: usage({ billing: ['none'], costUsd: 0 }),
    cost: 'Nothing billed',
    inSentence: 'nothing billed',
    sources: ['No key needed'],
  },
  {
    record: 'none, a reported zero',
    usage: usage({ billing: ['none'], costUsd: 0, costBasis: 'reported' }),
    cost: 'Nothing billed',
    inSentence: 'nothing billed',
    sources: ['No key needed'],
  },
  {
    record: 'none with a plan',
    usage: usage({ billing: ['none', 'plan'], costIncomplete: true }),
    cost: 'Price unknown',
    inSentence: null,
    sources: ['Subscription plan', 'No key needed'],
  },
  {
    record: 'none with a priced key',
    usage: usage({ billing: ['api-key', 'none'], costUsd: 0.12, costBasis: 'reported' }),
    cost: '$0.12',
    inSentence: '$0.12',
    sources: ['Your API key', 'No key needed'],
  },
  {
    record: 'none with unknown',
    usage: usage({ billing: ['none', 'unknown'], costIncomplete: true }),
    cost: 'Price unknown',
    inSentence: null,
    sources: ['No key needed', 'Unknown'],
  },
  {
    record: 'none with unknown, an estimate',
    usage: usage({ billing: ['none', 'unknown'], costUsd: 0.12, costBasis: 'estimated' }),
    cost: '$0.12 (estimated)',
    inSentence: '$0.12 (estimated)',
    sources: ['No key needed', 'Unknown'],
  },
];
