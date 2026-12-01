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
  /** What fills the window, one meter each. */
  readonly categories: readonly ChatContextCategory[];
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
  /** The accessible name of the list of parts. */
  readonly breakdown: string;
  /** A part's meter name. */
  readonly category: (name: string, tokens: string) => string;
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
  category: (name, tokens) => `${name}: ${tokens} tokens`,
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
