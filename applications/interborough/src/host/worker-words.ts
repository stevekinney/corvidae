/**
 * What a run on a paired Worker says about that Worker (COR-3671): while it waits, and when it ended
 * without an answer.
 *
 * Each code has one text for everybody, which names nobody and is the only one ever stored. Whoever
 * paired the Worker reads the other, which is made from the Worker's label at each read, so a renamed
 * Worker has its new name on old runs too. Nobody else is given a label to read it with.
 *
 * @module worker-words
 */

const LOST =
  'The provider may have answered this, but the answer was lost. Trying again may be charged again.';
const NOT_PAIRED = "This Worker isn't paired.";
const DISCONNECTED = 'disconnected during this step. The request may have been sent.';
const START = "Start the Worker on Interborough's computer.";

/** The text for everybody, and the one for whoever paired the Worker, where it has one. */
type Words = {
  readonly everyone: string;
  readonly owner?: (label: string) => string;
};

/**
 * Why a step failed. Three codes share one text, so a reader who didn't pair the Worker learns
 * nothing about it.
 */
const FAILURES = {
  'worker-wait-expired': {
    everyone: "Its Worker didn't connect within 10 minutes. Nothing was sent.",
    owner: (label) => `${label} didn't connect within 10 minutes. Nothing was sent.`,
  },
  'worker-paired-again': {
    everyone: 'This Worker was paired again. Run the agent again.',
    owner: (label) => `${label} was paired again. Run the agent again.`,
  },
  'worker-not-paired': {
    everyone: NOT_PAIRED,
    owner: (label) => `${label} isn't paired.`,
  },
  'worker-owner-unconfirmed': {
    everyone: NOT_PAIRED,
    owner: (label) => `Couldn't confirm who ${label} belongs to.`,
  },
  'worker-not-only-yours': {
    everyone: NOT_PAIRED,
    owner: (label) => `Only you can use ${label}, and somebody else's work is in this run.`,
  },
  'worker-choice-not-offered': {
    everyone: "This Worker doesn't offer that model on that connection.",
    owner: (label) => `${label} doesn't offer that model on that connection.`,
  },
  'worker-text-only': {
    everyone: 'This Worker can only answer with text.',
    owner: (label) => `${label} can only answer with text.`,
  },
  'worker-refused': {
    everyone: 'The Worker refused this. Nothing was sent.',
    owner: (label) => `${label} refused this. Nothing was sent.`,
  },
  'worker-sign-in': {
    everyone: "Sign in again on the Worker's computer. Nothing was sent.",
    owner: (label) => `Sign in again on ${label}. Nothing was sent.`,
  },
  'worker-credential-rejected': {
    everyone: "The provider rejected the Worker's sign-in or key.",
    owner: (label) => `The provider rejected the sign-in or key on ${label}.`,
  },
  'worker-quota': {
    everyone: "The Worker's account has reached its limit.",
    owner: (label) => `The account on ${label} has reached its limit.`,
  },
  'worker-key-run': {
    everyone: "An API key can't use a paired Worker. Start this from Interborough.",
  },
  ambiguous: { everyone: LOST },
  'worker-content-changed': {
    everyone:
      'This step was already sent with different content. The earlier request may have been charged. Run the agent again.',
  },
} as const satisfies Record<string, Words>;

/** Why a step on a paired Worker ended without an answer. */
export type WorkerFailureCode = keyof typeof FAILURES;

const WAITS = {
  'waiting-offline': {
    everyone: 'Waiting for its Worker to start. Nothing has been sent.',
    owner: (label) => `Waiting for ${label}. ${START} Nothing has been sent.`,
  },
  'waiting-busy': {
    everyone: 'Waiting for its Worker to finish other work. Nothing has been sent.',
    owner: (label) => `Waiting for ${label} to finish other work. Nothing has been sent.`,
  },
  'waiting-lost': {
    everyone: `Its Worker ${DISCONNECTED}`,
    owner: (label) => `${label} ${DISCONNECTED}`,
  },
} as const satisfies Record<string, Words>;

/** What a step waits for, as its dispatcher and its task say at one moment. */
export type WorkerWait = {
  /** Whether the Worker is away or draining, or is there and has other work. */
  readonly reason: 'worker-offline' | 'worker-busy';
  /** Which text says it. `waiting-lost` for a step that a Worker had before. */
  readonly code: keyof typeof WAITS;
  /** Whether starting the Worker is what would help. */
  readonly startable: boolean;
};

/** What everybody is told of `code`, which is also what is stored. */
export const failureText = (code: WorkerFailureCode): string => FAILURES[code].everyone;

/** What whoever paired the Worker is told of `code`, or `undefined` for a code of no such text. */
export function ownersFailureText(code: string, label: string): string | undefined {
  if (!isWorkerFailureCode(code)) return undefined;
  const words: Words = FAILURES[code];
  return words.owner?.(label);
}

/** Whether a stored `code` is one of {@link WorkerFailureCode}. */
export const isWorkerFailureCode = (code: string): code is WorkerFailureCode =>
  Object.hasOwn(FAILURES, code);

/** What a reader is told of a wait. `label` is given only for whoever paired the Worker. */
export function waitText({ code, startable }: WorkerWait, label: string | undefined): string {
  const { everyone, owner } = WAITS[code];
  if (label === undefined) return everyone;
  // The other text that tells its reader to start the Worker has the advice in the middle.
  return code === 'waiting-lost' && startable ? `${owner(label)} ${START}` : owner(label);
}
