import type { Snippet } from 'svelte';
import type { HTMLAttributes } from 'svelte/elements';

/**
 * How a NewsletterSignup lays out its field and button. `inline` puts them on one row when there
 * is room, and wraps the button below the field when there is not. `stacked` always puts the
 * button under the field.
 */
export type NewsletterSignupLayout = 'inline' | 'stacked';

/** Props for the NewsletterSignup component. */
export type NewsletterSignupProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  'class' | 'children' | 'onsubmit'
> & {
  /** Custom class merged with `.cinder-newsletter-signup`. */
  class?: string;
  /**
   * Called with the trimmed email address when the form is submitted with a valid address. It may
   * return a promise: while it is pending the button shows its loading state and repeat submits
   * are ignored; when it resolves the success message replaces the form; when it rejects the
   * error message is announced and the typed address stays.
   */
  onSubmit?: (email: string) => void | Promise<void>;
  /**
   * The email field's accessible name. It is visually hidden but present, because the placeholder
   * and the button beside the field say what it is for.
   * @default "Email address"
   */
  label?: string;
  /** Example text shown in the empty field, such as `you@example.com`. */
  placeholder?: string;
  /**
   * The submit button's text.
   * @default "Subscribe"
   */
  submitLabel?: string;
  /** A privacy line under the field, such as "We send one email a month." It describes the field for assistive technology. */
  note?: Snippet;
  /**
   * How the field and button are laid out: `inline` or `stacked`.
   * @default "inline"
   */
  layout?: NewsletterSignupLayout;
  /**
   * The message that replaces the form once `onSubmit` resolves. A polite status announces it.
   * @default "Thanks for subscribing. Check your inbox to confirm."
   */
  successMessage?: string;
  /**
   * The message announced when `onSubmit` rejects. The typed address stays so it can be sent
   * again.
   * @default "Something went wrong. Try again."
   */
  errorMessage?: string;
};
