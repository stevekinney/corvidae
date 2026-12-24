import type { Snippet } from 'svelte';
import type { Attachment } from 'svelte/attachments';
import type { HTMLInputAttributes } from 'svelte/elements';

export type InputType =
  'text' | 'email' | 'password' | 'search' | 'tel' | 'time' | 'url' | 'date' | 'number';

/** Visual style of the input. `"code"` applies the shared monospace metric set (font-family, font-size, line-height, tab-size) used for source-like values such as regular expressions, URIs, and identifiers. `"bare"` is an editable title: text that looks like a 600-weight title and is edited in place. */
export type InputVariant = 'default' | 'code' | 'bare';

/** One unit a value can be written in. */
export type InputUnit = {
  /** The unit itself, as `onUnitChange` reports it, such as `px`. */
  value: string;
  /** What the menu shows. Defaults to the value. */
  label?: string;
};

type InputAddonProps = (
  | { leading?: never; leadingInteractive?: never; trailing?: never; trailingInteractive?: never }
  | {
      leading: Snippet;
      /** When true, the leading adornment is interactive and included in the accessibility tree. Default `false`. */
      leadingInteractive?: boolean;
      trailing?: never;
      trailingInteractive?: never;
    }
  | {
      leading?: never;
      leadingInteractive?: never;
      trailing: Snippet;
      /** When true, the trailing adornment is interactive and included in the accessibility tree. Default `false`. */
      trailingInteractive?: boolean;
      units?: never;
    }
  | {
      leading: Snippet;
      /** When true, the leading adornment is interactive and included in the accessibility tree. Default `false`. */
      leadingInteractive?: boolean;
      trailing: Snippet;
      /** When true, the trailing adornment is interactive and included in the accessibility tree. Default `false`. */
      trailingInteractive?: boolean;
      units?: never;
    }
) & {
  /** Additional class names applied to the grouped control frame when leading or trailing content is present. */
  groupClassName?: string;
};

export type InputProps = Omit<HTMLInputAttributes, 'class' | 'size'> &
  InputAddonProps & {
    /** HTML `id` for the underlying input, used to associate the `<label>` and ARIA attributes. Required. */
    id: string;
    /** Bindable current text value of the input. */
    value: string;
    /** Intercept a proposed value before the bindable value is written. Return a replacement value to transform it. */
    onValueChangeRequest?: (next: string) => string | void;
    /** Notify after the bindable value has been committed. */
    onValueChange?: (next: string) => void;
    /** Visible label text rendered above the input and linked via `for`/`id`. */
    label?: string;
    /**
     * Whether the `label` is visibly rendered. Set `false` to visually hide
     * it while keeping it programmatically associated.
     * @default true
     */
    labelVisible?: boolean;
    /** Helper text rendered below the input and associated via `aria-describedby`. */
    description?: string;
    /** Rendered after the helper text inside the same paragraph, so it joins `aria-describedby`: a quiet link such as "Where do I get one?". Shown only with `description`. */
    descriptionAction?: Snippet;
    /** Error message rendered below the input; also sets `aria-invalid` on the input. */
    error?: string;
    /** When true, disables the input, matching the native `disabled` attribute. */
    disabled?: boolean;
    /** Marks the input as required for form validation, matching the native `required` attribute. */
    required?: boolean;
    /** Appends "Optional" to the visible label. Do not combine with `required`; required wins. */
    optional?: boolean;
    /**
     * Input type controlling the browser's built-in validation and keyboard. Default `"text"`.
     * `"email"` also defaults `autocapitalize="none"`, `spellcheck={false}` and
     * `autocomplete="email"`; pass your own attribute to replace one.
     */
    type?: InputType;
    /**
     * Visual style. `"code"` applies a shared monospace metric set (font-family, font-size,
     * line-height, tab-size) for source-like values such as regular expressions, URIs, or
     * identifiers. `"bare"` is an editable title: text that looks like a 600-weight title, with
     * no border at rest, a hover tint, a focus ring over the control fill, and a width that
     * follows its content.
     * @default "default"
     */
    variant?: InputVariant;
    /**
     * How the field is drawn. `"outlined"` is the control fill inside a 1px edge. `"filled"` is an
     * inset fill inside the same 1px `--cinder-control-border` edge, which keeps the 3:1 boundary
     * the fill alone would lose, with a 12px radius, a 48px height in the comfortable density and
     * the 2px focus ring. Left unset, the field follows its density: `filled` under
     * `data-density="comfortable"`, `outlined` otherwise.
     */
    appearance?: 'outlined' | 'filled' | undefined;
    /**
     * Uses Cinder's opt-in quiet resting boundary for an outlined control in a dense settings
     * surface. It remains at least 3:1 against both adjacent surfaces; hover, focus, invalid,
     * disabled, and high-contrast states keep their standard treatments.
     * @default false
     */
    quietBorder?: boolean;
    /**
     * Height step from the shared `--cinder-control-height-*` scale: `sm` 28px, `md` 32px,
     * `lg` 40px, the same heights as a Button of that size. Replaces the native character-width
     * `size` attribute, which Cinder does not forward; set a width with CSS instead.
     * @default "md"
     */
    size?: 'sm' | 'md' | 'lg';
    /**
     * Units the value can be written in. They become a menu inside the field, at its end, so a
     * number and its unit read as one control. The menu takes the trailing slot, so it cannot
     * be combined with `trailing`. A form submits the value alone, so send the unit yourself. Include the unit in use even when it is not one of the usual ones, or the menu
     * has nothing to select.
     */
    units?: readonly InputUnit[];
    /** The unit in use, by its `value`. Bindable. */
    unit?: string | undefined;
    /** Accessible name of the unit menu. Defaults to the label followed by "unit". */
    unitLabel?: string;
    /** Called with the unit a person picks. The value is left as it is: converting it is yours. */
    onUnitChange?: (next: string) => void;
    /** Attachment for native input access and lifecycle-scoped listeners. */
    inputAttachment?: Attachment<HTMLInputElement>;
    /** Custom class merged with `.cinder-input`. */
    class?: string;
  };
