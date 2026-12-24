/**
 * A call to action that the browser sends as a form, such as starting a checkout. It is always
 * sent as `POST`, so it works before the page hydrates and without JavaScript.
 */
export type FormAction = {
  /** The URL the form posts to. */
  action: string;
  /** Values the form sends, by name, each rendered as a hidden input. */
  fields?: Record<string, string>;
};
