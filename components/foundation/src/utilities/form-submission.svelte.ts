/**
 * Which of a component's {@link import('./form-action.ts').FormAction} forms is being sent, so a
 * second press sends nothing. The browser still sends the form itself: this only marks it, and it
 * never cancels the first submission.
 *
 * A component with several forms names each by `key`. Attach `onsubmit(key)` to each form, give its
 * button `loading={isPending(key)}`, and attach `onpageshow` to the window: the browser's back
 * button can restore the page exactly as it was left, with the button still loading.
 */
export function createFormSubmission() {
  let pendingKey = $state<string | undefined>(undefined);

  return {
    isPending: (key = ''): boolean => pendingKey === key,
    onsubmit:
      (key = '') =>
      (event: SubmitEvent): void => {
        if (pendingKey === key) {
          event.preventDefault();
          return;
        }
        // A submission the page cancelled itself sends nothing, so there is nothing to wait for.
        if (!event.defaultPrevented) pendingKey = key;
      },
    onpageshow: (event: PageTransitionEvent): void => {
      if (event.persisted) pendingKey = undefined;
    },
  };
}
