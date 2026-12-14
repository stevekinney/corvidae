/** One part of what fills the window, such as the instructions or the messages. */
export type ChatContextCategory = {
  /** A stable key for the part. */
  readonly id: string;
  /** The part's name as a person reads it. */
  readonly label: string;
  /** The tokens the part holds, estimated. */
  readonly tokens: number;
};

/** What a host knows of the window the next prompt would fill. */
export type ChatContextReport = {
  /** The tokens the next prompt would send, estimated. */
  readonly usedTokens: number;
  /** The window of the model that would answer; `null` when that model is not known. */
  readonly maxTokens: number | null;
  /** The count the provider reported for the latest step; `null` when it has not reported one. */
  readonly reportedTokens: number | null;
  /** What fills the window, one segment of the bar each, in order; free capacity follows them. */
  readonly categories: readonly ChatContextCategory[];
  /**
   * What the chat's runs have used in all, for the footer; `undefined` leaves the footer out (a
   * chat that has not run, or a total still being read).
   */
  readonly total?: ChatContextTotal | undefined;
};

/** The footer's figures: the tokens the chat's runs used and what they cost. */
export type ChatContextTotal = {
  /** The tokens the chat's runs used in all. */
  readonly tokens: number;
  /**
   * The cost as the host says it, such as `$0.31` or `at least $0.31`; `null` when no run of the
   * chat was priced, which the footer says in words and never as `$0.00`.
   */
  readonly cost: string | null;
};

/** The words the meter prints; a host translates them. Counts arrive already formatted. */
export type ChatContextMeterLabels = {
  /** The accessible name of the popover that opens the breakdown. */
  readonly window: string;
  /** The trigger's accessible name; `percent` is `null` when the window is not known. */
  readonly trigger: (percent: number | null, used: string, max: string | null) => string;
  /** The first line of the breakdown. */
  readonly summary: (used: string, max: string | null) => string;
  /** The note saying the figure is an estimate. */
  readonly estimate: string;
  /** The line that gives the provider's own count. */
  readonly reported: (tokens: string) => string;
  /** The line shown while the provider has not reported a count. */
  readonly notReported: string;
  /** The accessible name of the legend. */
  readonly breakdown: string;
  /** The name of the free capacity, the last part of the bar. */
  readonly free: string;
  /** A part's name, its tokens and its share of the window as the legend reads them. */
  readonly category: (name: string, tokens: string, share: string) => string;
  /** The bar's text alternative: every part, as {@link category} reads it, in order. */
  readonly barDescription: (parts: readonly string[]) => string;
  /** A part's share of the window: `<1%` for a part too small to round to a percent. */
  readonly share: (percent: number, tokens: number) => string;
  /** The footer: tokens in all and the cost, or why there is none. */
  readonly total: (tokens: string, cost: string | null) => string;
  /** What stands where the meter would be when the report could not be read. */
  readonly unavailable: string;
  /** The bar's own name. */
  readonly barLabel: (percent: number | null, used: string) => string;
  /** The visible reading beside the bar. */
  readonly reading: (percent: number | null, used: string) => string;
  /** The tooltip: the tokens in use of the window, as short numbers. */
  readonly tooltip: (used: string, max: string | null) => string;
};

/** The English words of the meter. */
export const DEFAULT_CONTEXT_METER_LABELS: ChatContextMeterLabels = {
  window: 'Context window',
  trigger: (percent, used, max) =>
    percent === null || max === null
      ? `Context window: about ${used} tokens in use, window size unknown. Opens the breakdown`
      : `Context window: ${String(percent)}% used, about ${used} of ${max} tokens. Opens the breakdown`,
  summary: (used, max) =>
    max === null
      ? `About ${used} tokens, in a window of unknown size.`
      : `About ${used} of ${max} tokens.`,
  estimate: 'An estimate of the next prompt this chat would send.',
  reported: (tokens) => `The provider counted ${tokens} input tokens for the latest step.`,
  notReported: 'The provider has not reported a count for this chat yet.',
  breakdown: 'What fills it',
  free: 'Free',
  category: (name, tokens, share) => `${name}, ${tokens} tokens, ${share}`,
  barDescription: (parts) => `What fills the window: ${parts.join('; ')}`,
  share: (percent, tokens) => (percent === 0 && tokens > 0 ? '<1%' : `${String(percent)}%`),
  total: (tokens, cost) =>
    cost === null
      ? `Used in total: ${tokens} tokens, cost unknown because no price is known for this model`
      : `Used in total: ${tokens} tokens, ${cost}`,
  unavailable: 'Context window unavailable',
  barLabel: (percent, used) =>
    percent === null ? `Context ${used} tokens` : `Context ${String(percent)}%`,
  // Some tokens in a large window round to 0%, which would read as an empty chat: say "<1%".
  reading: (percent, used) =>
    percent === null
      ? `${used} tokens`
      : percent === 0 && used !== '0'
        ? '<1%'
        : `${String(percent)}%`,
  tooltip: (used, max) => (max === null ? `About ${used} tokens` : `${used} of ${max} tokens`),
};

/** Props for the ChatContextMeter component. */
export type ChatContextMeterProps = {
  /** The report, `undefined` until it is read or when it could not be. */
  report: ChatContextReport | undefined;
  /** Whether the report could not be read. */
  failed?: boolean;
  /** The words the meter prints. Default English. */
  labels?: ChatContextMeterLabels;
};
