import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

/**
 * Whether usage is under its limit, within the last tenth of it (`near`, drawn in the warning
 * tone) or at and past it. Surfaced as `data-cinder-quota-state`.
 */
export type QuotaMeterState = 'under' | 'near' | 'over' | 'unlimited';

/** Props for the QuotaMeter component. */
export type QuotaMeterProps = Omit<HTMLAttributes<HTMLDivElement>, 'class'> & {
  /** Custom class merged with `.cinder-quota-meter`. */
  class?: string;
  /** Amount used so far. Non-finite and negative values are treated as zero. */
  used: number;
  /** The quota's limit. A non-positive or non-finite limit falls back to 100. @default 100 */
  limit?: number;
  /**
   * How the limit behaves once usage reaches it. `hard` stops something, so reaching it fills the
   * bar in the danger tone. `soft` is a fair-use guide that never stops anything: the figure reads
   * "of about", and going past it fills the bar in the warning tone and says how far over it is.
   * @default "hard"
   */
  limitKind?: 'hard' | 'soft';
  /** When usage resets. Included in the accessible value text. */
  resetsAt?: Date | string | number;
  /** BCP-47 locale used for numbers and the reset date. Defaults to LocaleProvider, then the runtime locale. */
  locale?: string;
  /** IANA time zone used for the reset date. @default "UTC" */
  timeZone?: string;
  /** Usage has no limit: no track is drawn, and the label row becomes a group that reads the amount used. */
  unlimited?: boolean;
  /** What is being measured, such as "Emails sorted". @default "Quota" */
  label?: string;
  /**
   * Whether to render the label and the figure ("7,940 of about 10,000") above the bar. When
   * false the label is only the meter's accessible name.
   * @default true
   */
  labelVisible?: boolean;
  /** Supporting text under the bar, such as what happens past the limit. */
  children?: Snippet;
};
