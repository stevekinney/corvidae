import type { HTMLTextareaAttributes } from 'svelte/elements';

/** Visual style of the textarea. `"code"` applies the shared monospace metric set (font-family, font-size, line-height, tab-size) used for source-like values such as raw JSON, YAML, or configuration text. */
export type TextareaVariant = 'default' | 'code';

export type TextareaProps = Omit<HTMLTextareaAttributes, 'class'> & {
  /** Unique identifier — required for label association and ARIA wiring. */
  id: string;
  /** Bound value of the textarea. */
  value?: string;
  /** Called with the new text when a person edits it, before `oninput`. Not called when the parent sets `value` or a form resets. */
  onValueChange?: (value: string) => void;
  /** Visible label rendered in a `<label>` element associated via `for`. */
  label?: string;
  /** Helper text displayed below the textarea; wired via `aria-describedby`. */
  description?: string;
  /** Validation error message; sets `aria-invalid="true"` and `aria-describedby`. */
  error?: string;
  /** Number of visible text rows. Defaults to 4. */
  rows?: number;
  // `required` and `maxlength` redeclare inherited `HTMLTextareaAttributes` keys,
  // deliberately narrowing them from `… | null` to clean `boolean` / `number`. The
  // native "remove the attribute" `null` is noise in the documented prop surface
  // (this mirrors how `rows` above narrows its inherited type). Both props are
  // explicitly destructured in textarea.svelte, so the narrowed type is the only
  // accepted shape — there is no `...rest` escape hatch. textarea.test.ts pins this.
  /** Marks the field as required. Passed through to the native `required` attribute. */
  required?: boolean;
  /** Appends "Optional" to the visible label. Do not combine with `required`; required wins. */
  optional?: boolean;
  /** Maximum character count. Passed through to the native `maxlength` attribute and shown as the limit in the `countVisible` counter. */
  maxlength?: number;
  /** Disables the textarea. */
  disabled?: boolean;
  /**
   * Size step shared with the other fields. A textarea is taller than one line, so `size`
   * sets only its block padding: `sm` 6px, `md` 8px, `lg` 10px, matching the inset of the
   * fields beside it rather than their height.
   * @default "md"
   */
  size?: 'sm' | 'md' | 'lg';
  /** Extra class names merged with `.cinder-textarea`. */
  class?: string;
  /**
   * Visual style. `"code"` applies a shared monospace metric set (font-family, font-size,
   * line-height, tab-size) for source-like values such as raw JSON, YAML, or configuration text.
   * @default "default"
   */
  variant?: TextareaVariant;
  /**
   * How the field is drawn. `"outlined"` is the control fill inside a 1px edge. `"filled"` is an
   * inset fill inside the same 1px `--cinder-control-border` edge, which keeps the 3:1 boundary
   * the fill alone would lose, with a 12px radius and the 2px focus ring. Left unset, the field
   * follows its density: `filled` under `data-density="comfortable"`, `outlined` otherwise.
   */
  appearance?: 'outlined' | 'filled' | undefined;
  /**
   * When `true` AND `maxlength` is set, renders a live character counter
   * (`{value.length}/{maxlength}`) below the textarea. The counter element
   * is wired into `aria-describedby` so screen readers announce it as part
   * of the field's description, and it is also placed inside an
   * `aria-live="polite"` region so updates are announced as the user types.
   */
  countVisible?: boolean;
};
