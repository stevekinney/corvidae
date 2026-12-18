import type { Snippet } from 'svelte';
import type { HTMLSelectAttributes } from 'svelte/elements';

/**
 * One choice in a Select.
 *
 * Every field after `disabled` is drawn only by the `listbox` presentation, which has room for
 * it; the native presentation shows the label alone.
 */
export type SelectOption<T extends string = string> = {
  /** Submitted value. */
  value: T;
  /** Visible label (primary line). */
  label: string;
  /**
   * When true the option cannot be chosen. In the listbox it is still shown, and the keyboard
   * cursor can stand on it, so its reason (`description`) can be read.
   */
  disabled?: boolean;
  /**
   * Listbox only: muted words on the label's own line, after a comma ("Nightly archiver,
   * no description"). Use it for a fact that belongs beside the name; a sentence goes in
   * `description`.
   */
  suffix?: string;
  /**
   * Listbox only: muted words drawn after the value in the trigger when this option is the
   * current one ("Claude Sonnet 5.5, Anthropic"), while the option row keeps its plain label.
   * Use it when a group heading names what the trigger no longer has beside it.
   */
  triggerSuffix?: string;
  /** Listbox only: a muted sentence under the label ("Answers every message with the same scripted reply."). */
  description?: string;
  /** Listbox only: a muted line under the description ("Needs a provider"). */
  note?: string;
  /**
   * Listbox only: the label is an identifier (a key, a path). It is drawn in monospace and, when it
   * does not fit, cut in its middle so its start and end both show, with the whole label in a
   * tooltip (`Text truncate="middle"`). The option's accessible name is still the whole label.
   */
  code?: boolean;
  /**
   * Listbox only: group name. Options that share a name render together under a heading.
   * Ungrouped options render first, without a heading, and groups follow in the order `groups`
   * lists them (then in order of first appearance for any `groups` does not list).
   */
  group?: string;
};

/**
 * Settings for one named group of a listbox Select. A group is created by `SelectOption.group`;
 * list it in `groups` to give it a heading that differs from its name, a divider, a message,
 * or a place in the order, or to show a heading that has no options at all.
 */
export type SelectGroup = {
  /** The name `SelectOption.group` refers to. */
  name: string;
  /** Heading text. Defaults to `name`. */
  heading?: string;
  /** Draw a divider above the group, as the design does above "Unavailable". */
  divided?: boolean;
  /**
   * Non-selectable text drawn under the heading ("Connect in Settings › Models to choose a GPT
   * model."). It is not an option: the cursor and typeahead skip it. A link inside it is a
   * keyboard stop of its own, reached with Tab from the trigger.
   */
  message?: Snippet;
};

/** Colour of the select's value: `accent` is for the one select that names what its surface is about to do. */
export type SelectTone = 'default' | 'accent';

/** Visual style of the select: bordered for forms and filter bars, ghost inside a bordered container, inline inside a sentence. */
export type SelectVariant = 'default' | 'ghost' | 'inline';

/** How wide the bordered select is: `fill` stretches to its container, `auto` fits its content. */
export type SelectWidth = 'fill' | 'auto';

/**
 * How the select is drawn. `native` is the platform `<select>`: right for forms, and the phone's
 * own picker. `listbox` is a button that opens a drawn listbox, which can show descriptions,
 * group headings with messages, a check on the current option and a footer.
 */
export type SelectPresentation = 'native' | 'listbox';

export type SelectProps<T extends string = string> = Omit<
  HTMLSelectAttributes,
  'class' | 'size'
> & {
  /** Unique identifier — required for label association and ARIA wiring. */
  id: string;
  /** Bound selected value. `undefined` when nothing is selected. */
  value?: NoInfer<T>;
  /** Options to render as `<option>` children. The sole inference source for T. */
  options: readonly SelectOption<T>[];
  /** Visible label rendered in a `<label>` associated via `for`. */
  label?: string;
  /**
   * Whether the label is visibly rendered. Set `false` to visually hide it
   * while keeping it available to assistive technology.
   * @default true
   */
  labelVisible?: boolean;
  /** Helper text rendered below the control; wired via `aria-describedby`. */
  description?: string;
  /** Validation error message; sets `aria-invalid="true"` and is wired via `aria-describedby`. */
  error?: string;
  /** Marks the control required and sets the native `required` attribute. */
  required?: boolean;
  /** Disables the control. */
  disabled?: boolean;
  /**
   * Height step from the shared `--cinder-control-height-*` scale: `sm` 28px, `md` 32px,
   * `lg` 40px. Replaces the native list-box `size` attribute, which Cinder does not forward.
   * @default "md"
   */
  size?: 'sm' | 'md' | 'lg';
  /**
   * Visual style. `ghost` has no border or fill at rest, a neutral tint on hover and while open,
   * the focus ring wrapping the whole control, and keeps its chevron: use it for a select inside
   * a bordered container (a composer, an inline toolbar) so the row of controls reads as one
   * surface. `inline` sits inside a sentence ("Archive messages from [sender]"): it takes the
   * surrounding text size and weight, the `sm` height and an auto width, whatever `size` says.
   * `default` is the bordered select for forms and filter bars.
   * @default "default"
   */
  variant?: SelectVariant;
  /**
   * How wide the `default` variant is. `fill` stretches to the container, as every select does
   * unless told otherwise. `auto` sizes to the content (`inline-size: fit-content`, no wider than
   * the container) and keeps the `size` height and the bordered look, so a bordered select can sit
   * in a toolbar without a width of its own. The `ghost` and `inline` variants already size to their
   * content and draw the same with either value.
   * @default "fill"
   */
  width?: SelectWidth;
  /**
   * How the bordered select is drawn. `"outlined"` is the control fill inside a 1px edge.
   * `"filled"` is an inset fill inside the same 1px `--cinder-control-border` edge, which keeps
   * the 3:1 boundary the fill alone would lose, with a 12px radius, a 48px height in the
   * comfortable density and the 2px focus ring. Left unset, the select follows its density:
   * `filled` under `data-density="comfortable"`, `outlined` otherwise. The `ghost`
   * variant has no fill and ignores it; `inline` is outlined unless `"filled"` is set. The
   * native caret never shows: the Cinder chevron is the only one.
   */
  appearance?: 'outlined' | 'filled' | undefined;
  /**
   * Uses Cinder's opt-in quiet resting boundary for an outlined control in a dense settings surface.
   * Hover, focus, invalid, disabled, and high-contrast states keep their standard treatments.
   * @default false
   */
  quietBorder?: boolean;
  /**
   * Colour of the value. `accent` draws it in the accent colour and weight, for the one select that
   * names what the container it sits in is about to do (the agent a new chat is with), beside
   * `default` controls that only set options.
   * @default "default"
   */
  tone?: SelectTone;
  /**
   * The ghost select leads a row under text, so its words line up with that text: it is pulled
   * back by its inline padding and its 1px transparent border, so its text starts at the field
   * edge, and only its hover tint and ring reach past it. Only the `ghost` variant reads it; set it
   * on the select that starts its row, never on one after another control.
   * @default false
   */
  flush?: boolean;
  /**
   * Native `<select>` or a drawn listbox; see `SelectPresentation`. The listbox-only props below
   * (`valuePrefix`, `leading`, `footer`, `groups`, and the rich option fields) do nothing in the
   * native presentation. `placeholder` works in both.
   * @default "native"
   */
  presentation?: SelectPresentation;
  /**
   * Text shown while no option is selected, such as `Loading models` or `Choose a target`. The
   * listbox draws it in the trigger; the native select draws it as a first option that cannot be
   * chosen and is not listed.
   */
  placeholder?: string;
  /**
   * Listbox only: muted text drawn before the value in the trigger ("Model" before "Claude Sonnet
   * 5.5"). It is decorative and hidden from assistive technology; the name comes from `label`.
   */
  valuePrefix?: string;
  /** Listbox only: a mark drawn before each option's label and before the selected value in the trigger, such as an avatar. Decorative. */
  leading?: Snippet<[SelectOption<T>]>;
  /** Listbox only: headings, dividers and messages for the option groups. */
  groups?: readonly SelectGroup[];
  /**
   * Listbox only: content drawn below the options, outside the `role="listbox"` element, so the
   * arrow keys never reach it. A link or button in it is a keyboard stop of its own, after the
   * last option, reached with Tab from the trigger.
   */
  footer?: Snippet;
  /**
   * The control shows its value and can be focused, but does not open and does not change.
   * Exposed as `aria-readonly` on the listbox presentation; the native presentation also blocks
   * the picker.
   */
  readonly?: boolean;
  /**
   * Marks a select that changes something. Inside a stale `<StaleRegion>` it goes inert: it can
   * be focused but not opened or changed, carries `aria-disabled`, and the region's reason
   * describes it. It returns by itself when the region stops being stale.
   * @default false
   */
  mutating?: boolean;
  /**
   * The options are still arriving. The control is disabled, carries `aria-busy`, and swaps its
   * chevron for a spinner, so a person who taps it knows why nothing opens. Pair it with a
   * `placeholder` such as "Loading models".
   * @default false
   */
  loading?: boolean;
  /** Called with the new value when the person picks an option. */
  onValueChange?: (value: T) => void;
  /**
   * Intercepts the option the person picked before the bindable value is written. Return a
   * replacement value to use instead, including the current value to refuse the pick; return
   * nothing to accept it. The control shows what the hook returned, never the refused pick.
   */
  onValueChangeRequest?: (next: T) => T | void;
  /**
   * Listbox only: viewport width below which the options dock to the bottom edge as a sheet. A
   * simple CSS length such as `'640px'`, or `false` to always anchor.
   * @default "640px"
   */
  sheetBelow?: string | false;
  /** Extra class names merged with `.cinder-select-field`. */
  class?: string;
};
