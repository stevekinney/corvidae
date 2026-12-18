import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

/**
 * Where the content of a divider with `children` sits along the line.
 * - `center` draws a line segment on each side of the content.
 * - `start` puts the content first and runs the line to the end.
 * - `end` runs the line first and puts the content last.
 * Values are logical, so they flip in right-to-left layouts.
 */
export type DividerLabelAlign = 'center' | 'start' | 'end';

/**
 * Visual tone of the divider line.
 * - `subtle` uses the muted border token (lighter, less prominent).
 * - `strong` uses the strong border token (darker, more prominent).
 */
export type DividerTone = 'subtle' | 'strong';

/**
 * Layout axis the divider spans.
 * - `horizontal` renders a full-width rule (block).
 * - `vertical` renders a full-height rule (inline).
 */
export type DividerOrientation = 'horizontal' | 'vertical';

/**
 * Props for the Divider component.
 *
 * Renders a thin 1px rule to visually separate content. Decorative by default
 * (hidden from assistive technology). Set `decorative={false}` for structural
 * separators that should appear in the accessibility tree.
 */
export type DividerProps = HTMLAttributes<HTMLElement> & {
  /**
   * Layout axis the rule spans.
   * @default "horizontal"
   */
  orientation?: DividerOrientation;
  /**
   * Shortens the rule by `--cinder-space-2` on the perpendicular axis,
   * creating visual breathing room at either end.
   * @default false
   */
  inset?: boolean;
  /**
   * Visual weight of the divider line.
   * @default "subtle"
   */
  tone?: DividerTone;
  /**
   * When `true` the element is hidden from assistive technology (`aria-hidden="true"`).
   * When `false` the element carries an explicit separator role.
   * @default true
   */
  decorative?: boolean;
  /**
   * Content drawn in the line, such as a text label ("Today") or a Button ("Add"). Horizontal
   * only: it is ignored when `orientation` is `"vertical"`. When present the divider renders a
   * labelled wrapper that is not a separator, and `decorative` has no effect. The caller owns the
   * semantics of the content.
   */
  children?: Snippet;
  /**
   * Where the content sits along the line. Only used with `children`.
   * @default "center"
   */
  labelAlign?: DividerLabelAlign;
  /** Additional class names merged with `.cinder-divider`. */
  class?: string;
};

/** Cinder-specific props for the Divider component, used by the schema generator. */
export interface DividerSchemaProps {
  /**
   * Layout axis the rule spans.
   * @default "horizontal"
   */
  orientation?: DividerOrientation;
  /**
   * Shortens the rule by `--cinder-space-2` on the perpendicular axis.
   * @default false
   */
  inset?: boolean;
  /**
   * Visual weight of the divider line.
   * @default "subtle"
   */
  tone?: DividerTone;
  /**
   * When `true` the element is hidden from assistive technology.
   * @default true
   */
  decorative?: boolean;
  /**
   * Content drawn in the line, such as a text label or a Button. Horizontal only.
   */
  children?: Snippet;
  /**
   * Where the content sits along the line. Only used with `children`.
   * @default "center"
   */
  labelAlign?: DividerLabelAlign;
  /** Additional class names merged with `.cinder-divider`. */
  class?: string;
}
