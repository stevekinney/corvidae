import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

export type StepsOrientation = 'horizontal' | 'vertical';

/**
 * What a horizontal stepper does in a container 32rem wide or narrower:
 *
 * - `'stacked'`: it restacks into a vertical list, with every label and description visible.
 * - `'compact'`: it stays one row of markers and connectors, with only the current step's label on a
 *   line below. That label wraps and is never cut short. Other labels and every description are
 *   hidden from view but stay in each step's accessible name, and a step with an `href` or `onclick`
 *   is a round target on its marker. Suits flows of up to about eight steps on a phone.
 */
export type StepsNarrowLayout = 'stacked' | 'compact';

/**
 * What kind of list the steps render as:
 *
 * - `'stepper'`: the ordered wizard indicator, a navigation landmark with markers and connectors.
 *   Which step is current comes from `currentStep`.
 * - `'checklist'`: a grouped list of rows, each with a marker, a label, a description and an
 *   `action`, under an optional `heading` and a "N of M done" counter. Steps complete in any
 *   order: a step is done when its `done` is set, and the current step is the first one that
 *   isn't, unless its outcome is unknown.
 * - `'status'`: a borderless list of progress by step, such as a restart's "Saved your choice,
 *   Stopped the server, Starting Interborough". Each row shows a check, a spinner, a hollow
 *   circle, or a dashed ring. The list is a status live region so a change is announced.
 */
export type StepsVariant = 'stepper' | 'checklist' | 'status';

export type StepItemState = 'complete' | 'current' | 'upcoming' | 'skipped' | 'unknown';
export type StepItem = {
  /** Stable identifier used as the keyed-each key. Must be unique. */
  id: string;
  /**
   * Visible label for the step. Accepts plain text or a snippet. Snippet
   * content is rendered inside a `<span>` that may itself sit inside the
   * step's generated `<a>`/`<button>` — emit phrasing content only (text,
   * inline formatting, icons), never block or interactive elements.
   */
  label: string | Snippet;
  /**
   * Optional secondary text shown beneath the label. Accepts plain text or a
   * snippet, with the same phrasing-only, non-interactive constraint as
   * `label` — the content can end up inside the step's own control.
   */
  description?: string | Snippet;
  /**
   * Use `skipped` for a past step in the stepper that was advanced past without
   * completing. Use `unknown` in a checklist or status list when the outcome
   * cannot be observed. If the first unfinished step is unknown, the list has
   * no current step or spinner.
   */
  state?: 'skipped' | 'unknown';
  /**
   * Marks the step finished in the `'checklist'` and `'status'` variants, where steps complete
   * in any order instead of following `currentStep`. An unknown step counts as unfinished.
   * Ignored by the `'stepper'` variant.
   */
  done?: boolean;
  /**
   * Content rendered at the row's end in the `'checklist'` variant, usually a button or two. It
   * receives the step's state, so the page can give the current step the primary button and the
   * rest a secondary one. A done step normally passes none. Ignored by the other variants.
   */
  action?: Snippet<[state: StepItemState]> | undefined;
  /**
   * When set, the step body renders as a link (`<a>`) to this href. The marker
   * and connector stay decorative; only the body (label + description) is the
   * interactive target.
   */
  href?: string;
  /**
   * When set, the step body renders as a button invoking this callback. When
   * combined with `href`, the body renders as a link that also runs the
   * callback on click (the consumer decides whether to `preventDefault`).
   */
  onclick?: (event: MouseEvent) => void;
};
export type StepsProps = Omit<HTMLAttributes<HTMLElement>, 'class'> & {
  /** Ordered list of step entries from first to last. */
  steps: StepItem[];
  /**
   * Zero-based index of the active step in the `'stepper'` variant. Steps with index <
   * currentStep are "completed". Pass `steps.length` to mark every step as complete (terminal
   * "done" state). The `'checklist'` and `'status'` variants ignore it and read each step's
   * `done` instead.
   * @default 0
   */
  currentStep?: number;
  /**
   * Which list the steps render as: `'stepper'` is the ordered wizard indicator, `'checklist'` is
   * a grouped list of rows that each carry an action, and `'status'` is a list of progress by step.
   * @default "stepper"
   */
  variant?: StepsVariant;
  /**
   * Layout direction of the `'stepper'` variant. The `'checklist'` and `'status'` variants are
   * always vertical. Defaults to 'horizontal'. @default "horizontal"
   */
  orientation?: StepsOrientation;
  /**
   * What a horizontal `'stepper'` does at 32rem and narrower: `'stacked'` restacks it vertically,
   * and `'compact'` keeps it one row with the current step's label below. With `'compact'`, a snippet
   * `label` renders a second time for that line, so it must not set an `id`. Ignored by vertical
   * steppers and the other variants.
   * @default "stacked"
   */
  narrowLayout?: StepsNarrowLayout;
  /**
   * Title of the `'checklist'` list, such as "Get started". It sits at the start of the line above
   * the rows, with the counter at the end, and names the section.
   */
  heading?: string;
  /**
   * Heading level for `heading`.
   * @default 3
   */
  headingLevel?: 1 | 2 | 3 | 4 | 5 | 6;
  /**
   * Text of the counter at the end of the `'checklist'` header, from how many steps are done and
   * how many there are. Defaults to "N of M done".
   */
  progressLabel?: (done: number, total: number) => string;
  /**
   * Visually-hidden text announced for the step in progress in the `'status'` variant.
   * @default "In progress"
   */
  currentLabel?: string;
  /**
   * Visually-hidden text announced for a step that hasn't started in the `'status'` variant.
   * @default "Pending"
   */
  pendingLabel?: string;
  /**
   * Visually-hidden text prepended to an unknown step in a checklist or status list.
   * @default "Outcome unknown"
   */
  unknownLabel?: string;
  /**
   * Accessible name for the wrapper: the nav landmark of the `'stepper'`, the status region of
   * the `'status'` variant, and the section of a `'checklist'` that has no `heading`. Defaults to
   * 'Progress'.
   * @default "Progress"
   */
  label?: string;
  /**
   * Visually-hidden text prepended to completed steps so screen readers
   * announce state + label. Defaults to 'Completed'.
   * @default "Completed"
   */
  completedLabel?: string;
  /**
   * Visually-hidden text prepended to skipped steps so screen readers announce
   * state + label. Defaults to 'Skipped'.
   * @default "Skipped"
   */
  skippedLabel?: string;
  /** Additional class names merged with `.cinder-steps`. */
  class?: string;
};
