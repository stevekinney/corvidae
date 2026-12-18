import type { ChartTheme, ChartThemeSchema } from '@lostgradient/chart/components/chart.types.ts';
import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';
/** Direction of a stat change indicator. */
export type StatisticChangeDirection = 'up' | 'down' | 'neutral';
/** Whether a change is good news, bad news or neither for the metric it measures. */
type StatisticChangeSentiment = 'good' | 'bad' | 'neutral';
/** Data for the optional change indicator rendered below the stat value. */
export type StatisticChange = {
  /** The change magnitude as a display string, e.g. "4.75%", "+$120", "12". */
  value: string;
  /** Direction of change. It sets the arrow glyph and the accessible wording, never the colour. */
  direction: StatisticChangeDirection;
  /**
   * Whether the change is good or bad for this metric, which sets the colour: `good` is green and
   * `bad` is red. A falling churn rate is `direction: 'down'` with `sentiment: 'good'`. Defaults to
   * `neutral` (muted), so a metric where down is better is never painted red by its arrow alone.
   */
  sentiment?: StatisticChangeSentiment;
  /** Optional visible description, e.g. "from last month". Rendered aria-hidden. */
  description?: string;
  /**
   * Optional fully-worded accessible label for the change indicator.
   * When omitted, a phrase is synthesized from `direction` + `value` (+ optional `description`).
   * When provided, used verbatim — the caller owns the full wording.
   */
  label?: string;
};
export type StatisticProps = Omit<HTMLAttributes<HTMLDivElement>, 'class'> & {
  /** Short label describing the metric, e.g. "Monthly Revenue". */
  label: string;
  /** The statistic. Strings rendered verbatim; numbers formatted via formatNumber. */
  value: string | number;
  /**
   * Whether the figure is still being read. The label stays real text, a placeholder block stands
   * where the value will be and the caption is left out, so a count never reads as zero while it
   * waits for its data. The group is marked busy and says nothing of a value.
   */
  loading?: boolean;
  /**
   * While `loading`, keeps a placeholder line where the caption will be, so a statistic whose loaded
   * form has a caption is as tall while it loads and nothing moves when the data arrives. Set it when
   * the loaded statistic will show a caption. It has no effect when `loading` is false.
   * @default false
   */
  loadingCaption?: boolean;
  /**
   * While `loading`, the width of the placeholder bar that stands where the value will be, as a CSS
   * length (`'6ch'`, `'5rem'`), so the bar matches the figure it stands in for. It has no effect
   * when `loading` is false.
   * @default '3rem'
   */
  loadingValueWidth?: string;
  /** Draws an amber attention dot before the label. Set it only when the value is a non-zero bad count (such as missed runs or items waiting on you), never on a zero or a healthy count. The dot is decorative: the label wording carries the meaning. */
  attention?: boolean;
  /** A short muted line under the value that says what it means in words, such as "Nothing is running", "An approval and a question" or "3 done, 2 waiting on you". It describes the group for assistive technology, so state it as a sentence fragment that stands on its own. */
  caption?: string;
  /** Takes its label, value and caption rows from the parent grid, so statistics side by side in one row line up their labels, figures and captions however a label wraps. The parent must be a grid; give each row of statistics its own track (the statistic spans three). */
  aligned?: boolean;
  /** Optional change indicator with direction and accessible wording. */
  change?: StatisticChange;
  /** A short series drawn as a small decorative sparkline beside or under the value, coloured by the sentiment of `change`. It needs at least two finite points (other entries are dropped first) and draws nothing with fewer. It is hidden from assistive technology, so state the movement in `change` and `caption`. */
  trend?: number[];
  /** Partial visual theme override. Omitted fields inherit the surrounding application. */
  theme?: ChartTheme;
  /** Optional leading icon snippet (decorative — wrapper is aria-hidden). */
  icon?: Snippet;
  /** Intl.NumberFormat options applied only when `value` is a number. */
  valueFormatOptions?: Intl.NumberFormatOptions;
  /** Locale forwarded to formatNumber. Defaults to the nearest LocaleProvider locale, then en-US. */
  valueLocale?: string;
  /** Additional class names merged with `.cinder-statistic`. */
  class?: string;
};

/** Schema generator surface for Statistic — excludes native attributes except supported styling hooks. */
export interface StatisticSchemaProps {
  /** Short label describing the metric, e.g. "Monthly Revenue". */
  label: string;
  /** The statistic. Strings rendered verbatim; numbers formatted via formatNumber. */
  value: string | number;
  /**
   * Whether the figure is still being read. The label stays real text, a placeholder block stands
   * where the value will be and the caption is left out, so a count never reads as zero while it
   * waits for its data. The group is marked busy and says nothing of a value.
   */
  loading?: boolean;
  /**
   * While `loading`, keeps a placeholder line where the caption will be, so a statistic whose loaded
   * form has a caption is as tall while it loads and nothing moves when the data arrives. Set it when
   * the loaded statistic will show a caption. It has no effect when `loading` is false.
   * @default false
   */
  loadingCaption?: boolean;
  /**
   * While `loading`, the width of the placeholder bar that stands where the value will be, as a CSS
   * length (`'6ch'`, `'5rem'`), so the bar matches the figure it stands in for. It has no effect
   * when `loading` is false.
   * @default '3rem'
   */
  loadingValueWidth?: string;
  /** Draws an amber attention dot before the label. Set it only when the value is a non-zero bad count (such as missed runs or items waiting on you), never on a zero or a healthy count. The dot is decorative: the label wording carries the meaning. */
  attention?: boolean;
  /** A short muted line under the value that says what it means in words, such as "Nothing is running", "An approval and a question" or "3 done, 2 waiting on you". It describes the group for assistive technology, so state it as a sentence fragment that stands on its own. */
  caption?: string;
  /** Takes its label, value and caption rows from the parent grid, so statistics side by side in one row line up their labels, figures and captions however a label wraps. The parent must be a grid; give each row of statistics its own track (the statistic spans three). */
  aligned?: boolean;
  /** Optional change indicator with direction and accessible wording. */
  change?: StatisticChange;
  /** A short series drawn as a small decorative sparkline beside or under the value, coloured by the sentiment of `change`. It needs at least two finite points (other entries are dropped first) and draws nothing with fewer. It is hidden from assistive technology, so state the movement in `change` and `caption`. */
  trend?: number[];
  /** Partial visual theme override. Omitted fields inherit the surrounding application. */
  theme?: ChartThemeSchema;
  /** Optional leading icon snippet (decorative — wrapper is aria-hidden). */
  icon?: Snippet;
  /** Intl.NumberFormat options applied only when `value` is a number. */
  valueFormatOptions?: Intl.NumberFormatOptions;
  /** Locale forwarded to formatNumber. Defaults to the nearest LocaleProvider locale, then en-US. */
  valueLocale?: string;
  /** Additional class names merged with `.cinder-statistic`. */
  class?: string;
  /** Inline style string applied to the `.cinder-statistic` root. */
  style?: string;
}
