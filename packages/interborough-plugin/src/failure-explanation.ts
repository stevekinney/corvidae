/**
 * Why a run failed, drawn once (COR-2533, COR-2543): the words of the answer `bureau.tasks.explain`
 * gives, which the Run page and the failure explanation panel both draw, with the one component
 * that draws them (`failure-explanation.svelte`). The Bureau's sentence leads, the facts follow
 * (the cause, the step, how often it was tried, the guardrails that fired), and what to do next
 * comes last, with the same labels and the same guardrail wording on both surfaces.
 *
 * Nothing here words a cause: the sentence and the remediation are the server's. This module only
 * names the facts and the kind of failure. It imports nothing, so a panel's bundle takes none of
 * this package's server code.
 *
 * @module failure-explanation
 */

/** One guardrail that fired in the run. */
export interface ExplanationVerdict {
  /** The guardrail's name. */
  readonly name: string;
  /** Whether a guardrail's own check or a tripwire raised it. */
  readonly kind: 'guardrail' | 'tripwire';
  /** What the verdict did to the run: stop it as a tripwire, block, warn, sanitize or redact. */
  readonly outcome: 'tripwire' | 'block' | 'warn' | 'sanitize' | 'redact';
  /** The step it fired at, counted from zero, or `null`. */
  readonly step: number | null;
}

/** What `bureau.tasks.explain` answers for a failed run. */
export interface Explanation {
  /** The Bureau's sentence about why the run failed, which leads. */
  readonly summary: string;
  /** What the Bureau knows of the error, each part `null` when it recorded none. */
  readonly cause: {
    /** The failure category the engine classified the error as, or `null` when none fits. */
    readonly category: string | null;
    /** The error's code; `UNKNOWN` is the engine saying it has none. */
    readonly code: string | null;
    /** The kind of error, such as its class name. */
    readonly kind: string | null;
  };
  /** The step the run failed at, counted from zero, or `null` when none was recorded. */
  readonly step: {
    readonly index: number;
    /** The engine's own label (`agent`, `model`), which is never shown to a person. */
    readonly label: string;
    /** What to call the step; absent from an answer a chat kept from before the Bureau gave one. */
    readonly name?: string | null | undefined;
  } | null;
  /** How many times the engine tried that step, or `null` when it kept no history. */
  readonly tries: number | null;
  /** The guardrails that fired in the run, in the order read. */
  readonly verdicts: readonly ExplanationVerdict[];
  /** The Bureau's next step, in a sentence. */
  readonly remediation: string;
  /** Commands that carry out the next step, each ready to run; empty when there are none. */
  readonly nextCommands: readonly string[];
}

/** A badge's tone, in the words Cinder's `Badge` uses. */
export type FailureCategoryTone = 'neutral' | 'warning' | 'danger';

/** The labels both surfaces draw the answer under. */
export const FAILURE_EXPLANATION_LABELS = {
  region: 'Why this run failed',
  cause: 'Cause',
  code: 'Code',
  step: 'Step',
  tries: 'Tries',
  guardrails: 'Guardrails',
  next: 'What to do next',
  /** What the page says for a run that did not fail, in place of the Bureau's message. */
  notFailed: 'This run didn’t fail, so there’s nothing to explain.',
  /** The heading above the page for a run that did not fail, which must not claim a failure. */
  notFailedRegion: 'Run explanation',
} as const;

/**
 * The heading a failure explanation page carries for what it shows. A run that did not fail is not
 * a failure to be explained, so its page is headed `notFailedRegion`; every other state is headed
 * `region`. `refusalReason` is the Bureau's `data.reason` for a refusal, or `undefined` when the
 * page shows no refusal.
 */
export function failureExplanationHeading(refusalReason: string | null | undefined): string {
  return refusalReason === 'run-not-failed'
    ? FAILURE_EXPLANATION_LABELS.notFailedRegion
    : FAILURE_EXPLANATION_LABELS.region;
}

/** What the Bureau says when it will not explain a run, as the panel reads it from the fault. */
export interface ExplanationRefusal {
  /** The fault's `data.reason`, or `null` when it sent none. */
  readonly reason: string | null;
  /** The fault's message, in the Bureau's words. */
  readonly message: string;
  /** What the fault says to do about it, or `null` when it said nothing. */
  readonly remediation: string | null;
}

/**
 * The sentence a refusal is drawn as. A run that did not fail is worded here, from the fault's
 * reason alone, so the sentence carries no run identifier and no quoted status; any other
 * refusal is the Bureau's own message.
 */
export function refusalSentence(refusal: ExplanationRefusal): string {
  return refusal.reason === 'run-not-failed'
    ? FAILURE_EXPLANATION_LABELS.notFailed
    : refusal.message;
}

/** Each category the engine sorts a failure into, as the kind of failure a person reads. */
const CATEGORY_WORDS: ReadonlyMap<string, string> = new Map([
  ['application', 'Error during the run'],
  ['timeout', 'Ran out of time'],
  ['cancellation', 'Canceled'],
  ['resource', 'Limit reached'],
  ['system', 'Server problem'],
]);

/**
 * A failure category in plain words, for the Cause on the page, the panel and the command line. A
 * failure nothing classifies, or a category this version has no words for, is `Unknown`: the raw
 * value is never shown. Empty for a run that never failed.
 */
export function failureCategoryLabel(category: string | null | undefined): string {
  if (category === undefined) return '';
  return (category === null ? undefined : CATEGORY_WORDS.get(category)) ?? 'Unknown';
}

/**
 * The badge's tone. A cancellation is a person's doing and reads quietly; a deadline or a spent
 * limit is a warning; a fault in the code or the server, and a failure nothing classifies, is
 * danger.
 */
export function failureCategoryTone(category: string | null | undefined): FailureCategoryTone {
  switch (category) {
    case 'cancellation':
      return 'neutral';
    case 'timeout':
    case 'resource':
      return 'warning';
    default:
      return 'danger';
  }
}

const OUTCOME_WORDS = {
  tripwire: 'stopped the run',
  block: 'blocked the step',
  warn: 'warned',
  sanitize: 'sanitized the step',
  redact: 'redacted the step',
} as const;

/** What the component draws of an explanation: each part as the words a person reads. */
export interface ExplanationModel {
  /** The Bureau's sentence, which leads. */
  readonly summary: string;
  /** The category, in the badge's words. */
  readonly category: string | null;
  /**
   * The error's code, only when it names something a person can act on. `UNKNOWN` is the engine
   * saying it has no code, so that is `null`, and the kind of error is already in the sentence.
   */
  readonly code: string | null;
  /** The step the run failed at, by the Bureau's name for it, never by the engine's label. */
  readonly step: string | null;
  /** How many times the engine tried that step, or `null` when it kept no history. */
  readonly tries: string | null;
  /** One line for each guardrail that fired, in the order read. */
  readonly verdicts: readonly string[];
  /** The Bureau's next step. */
  readonly remediation: string;
}

/** The lines the component draws for `explanation`. */
export function buildExplanationModel(explanation: Explanation): ExplanationModel {
  const { cause, step } = explanation;
  return {
    summary: explanation.summary,
    category: cause.category,
    code: cause.code === 'UNKNOWN' ? null : cause.code,
    step: step?.name ?? null,
    tries: explanation.tries === null ? null : String(explanation.tries),
    verdicts: explanation.verdicts.map(
      (verdict) => `${verdict.name} ${OUTCOME_WORDS[verdict.outcome]}`,
    ),
    remediation: explanation.remediation,
  };
}
