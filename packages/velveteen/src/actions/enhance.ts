import type { ActionResult } from "./server.ts";
import type { FormEnhancementOptions } from "../data/contract.ts";
export type EnhanceOptions = FormEnhancementOptions & {
  /** Resolve `undefined` when the submission committed nothing. */
  submit: (url: URL, init: RequestInit) => Promise<ActionResult | undefined>;
  /** Receive errors the page did not ask for with `onError`. */
  report: (error: unknown) => void;
};
/** Native form submission with latest-submission ownership and explicit application commit. */
export function enhance(
  form: HTMLFormElement,
  options: EnhanceOptions,
): () => void {
  // A detached clone reads native properties even when a form control is named "action" or "method".
  const properties = () => form.cloneNode(false) as HTMLFormElement;
  if (properties().method.toLowerCase() !== "post")
    throw new TypeError("Enhanced forms must use POST");
  // Read once: a later change to the caller's object cannot alter a submission in flight.
  const { reset, onResult, onError } = options;
  let disposed = false;
  let controller: AbortController | undefined;
  const submit = async (event: SubmitEvent) => {
    if (event.defaultPrevented || disposed) return;
    const submitter =
      event.submitter instanceof HTMLButtonElement ||
      event.submitter instanceof HTMLInputElement
        ? event.submitter
        : null;
    const native = properties();
    const method = submitter?.hasAttribute("formmethod")
      ? submitter.formMethod
      : native.method;
    if (method.toLowerCase() !== "post") return;
    const destination = new URL(
      submitter?.hasAttribute("formaction")
        ? submitter.formAction
        : native.action,
    );
    if (destination.origin !== location.origin) return;
    event.preventDefault();
    controller?.abort(new DOMException("Superseded submission", "AbortError"));
    controller = new AbortController();
    const signal = controller.signal;
    try {
      const enctype = submitter?.hasAttribute("formenctype")
        ? submitter.formEnctype
        : native.enctype;
      const data = new FormData(form, submitter);
      let body: FormData | URLSearchParams = data;
      if (enctype !== "multipart/form-data") {
        const fields: [string, string][] = [];
        for (const [name, value] of data) {
          if (value instanceof File)
            throw new TypeError("File uploads require multipart/form-data");
          fields.push([name, value]);
        }
        body = new URLSearchParams(fields);
      }
      const headers = new Headers();
      if (enctype === "text/plain") headers.set("content-type", "text/plain");
      const result = await options.submit(destination, {
        method: "POST",
        body,
        headers,
        signal,
      });
      if (result === undefined) return;
      // A committed result can remove or supersede the form; only a current form is reset.
      if (
        !disposed &&
        !signal.aborted &&
        result.type === "success" &&
        reset !== false
      )
        HTMLFormElement.prototype.reset.call(form);
      onResult?.(result);
    } catch (error) {
      if (!disposed && !signal.aborted) (onError ?? options.report)(error);
    }
  };
  form.addEventListener("submit", submit);
  return () => {
    disposed = true;
    controller?.abort(new DOMException("Form disposed", "AbortError"));
    form.removeEventListener("submit", submit);
  };
}
