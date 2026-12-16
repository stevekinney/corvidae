import type { HTMLAttributes } from 'svelte/elements';

/**
 * How a boundary reads against the entries around it. `neutral` marks a quiet discontinuity such
 * as a reconnect that lost nothing; `warning` and `danger` mark a fault the reader should not miss,
 * such as a sequence gap or a dropped connection. The label carries the meaning; the tone adds
 * weight and colour to the rules and the text, never replacing the words.
 */
export type FeedBoundaryTone = 'neutral' | 'warning' | 'danger';

export type FeedBoundaryProps = Omit<HTMLAttributes<HTMLLIElement>, 'children' | 'class'> & {
  /**
   * How loudly the boundary reads. A boundary that marks a fault says so with `warning` or
   * `danger`.
   * @default 'neutral'
   */
  tone?: FeedBoundaryTone;
  /** Additional class merged onto the `.cinder-feed-boundary` root element. */
  class?: string;
  /**
   * Accessible and visible label for the boundary, e.g.
   * "Reconnected — 3 events replayed" or "Sequence gap — expected 12,
   * received 15". The consumer owns the wording; the boundary owns the
   * `role="separator"` semantics and the rule treatment.
   */
  label: string;
  /**
   * Optional machine-readable ISO 8601 datetime for the boundary moment.
   * Rendered as `<time datetime>` when provided.
   */
  datetime?: string;
  /**
   * Optional human-readable timestamp label. Falls back to `datetime` when
   * omitted while `datetime` is set.
   */
  timestamp?: string;
};
