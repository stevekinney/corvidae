/**
 * The identifiers the sample world's records carry (COR-2952). The world is seeded again on every
 * start and in every capture, and a record's id is shown on its page (the Run ID cell of the run
 * page is the worst of them), so an id minted at random made each seeding differ from the last.
 * Here an id is derived from where the story is when it is minted: the step the seed is on, the kind
 * of record, and how many of that kind the step has minted so far. Adding a step to the story moves
 * no other step's ids.
 *
 * Only the sample world's own runtime and host take these; a host anywhere else keeps random ids.
 *
 * @module sample-world-identifiers
 */

import type { RuntimeIdentifiers } from '@lostgradient/operative';

/**
 * The kinds that name a process, a lease or a one-off exchange rather than a record the world shows:
 * two processes on one home must not share them, so they stay random.
 */
const RANDOM_KIND = /lease|process|drainer|conflict|recovery|subscription|token/;

/** `text` as lowercase words joined by one hyphen each, for an id that is read in a URL. */
function slug(text: string): string {
  return text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-|-$/g, '');
}

/** The id sources of one story. */
export interface SampleWorldIdentifiers {
  /** The runtime's `identifiers`: derived from the story, except for the kinds that stay random. */
  readonly identifiers: RuntimeIdentifiers;
  /** The id of a run that is started without one (`HostOptions.generateWorkflowId`). */
  readonly generateWorkflowId: () => string;
}

/**
 * The id sources of a story, minting from the step `currentStep` names at the moment of each call.
 * Every id is unique within the story: the ordinal counts per step and kind across every host the
 * story starts, so a step that starts a host twice does not repeat itself.
 */
export function createSampleWorldIdentifiers(currentStep: () => string): SampleWorldIdentifiers {
  const counts = new Map<string, number>();
  const derive = (kind: string): string => {
    const step = slug(currentStep());
    const key = `${step}/${kind}`;
    const ordinal = (counts.get(key) ?? 0) + 1;
    counts.set(key, ordinal);
    return `${step}-${slug(kind)}-${String(ordinal)}`;
  };
  return {
    identifiers: {
      next: (kind) => (RANDOM_KIND.test(kind) ? `${kind}-${crypto.randomUUID()}` : derive(kind)),
    },
    generateWorkflowId: () => derive('workflow-run'),
  };
}
