/**
 * Which of a component's {@link import('./form-action.ts').FormAction} forms is being sent, so
 * that while one is, no press sends anything. The browser still sends the form itself: this only
 * marks it, and it never cancels the first submission.
 *
 * A component with several forms names each by `key`. Attach `onsubmit(key)` to each form, give its
 * button `loading={isPending(key)}`, mark the others unavailable with `isBlocked(key)`, and attach
 * `onpageshow` to the window: the browser's back button can restore the page exactly as it was
 * left, with the button still loading.
 *
 * A handler on an ancestor runs after the form's own and can still cancel the submission, so the
 * mark is checked again in a later task and dropped when nothing is being sent. A microtask would
 * be too early: after a real press they run between listeners.
 */
export function createFormSubmission() {
  let pendingKey = $state<string | undefined>(undefined);
  /** The submission that owns the mark, so an earlier one's check cannot clear a later one's. */
  let latest: SubmitEvent | undefined;

  return {
    isPending: (key = ''): boolean => pendingKey === key,
    isBlocked: (key = ''): boolean => pendingKey !== undefined && pendingKey !== key,
    onsubmit:
      (key = '') =>
      (event: SubmitEvent): void => {
        if (pendingKey !== undefined) {
          event.preventDefault();
          return;
        }
        // A submission the page cancelled itself sends nothing, so there is nothing to wait for.
        if (event.defaultPrevented) return;
        pendingKey = key;
        latest = event;
        setTimeout(() => {
          if (latest === event && event.defaultPrevented) pendingKey = undefined;
        }, 0);
      },
    onpageshow: (event: PageTransitionEvent): void => {
      if (event.persisted) pendingKey = undefined;
    },
  };
}
