import type { Attachment } from 'svelte/attachments';

/** Preserve the live shared value across a native form reset. */
export function createShareCardField(getValue: () => string) {
  // The value field is a read-only DISPLAY of `value`, not editable form state. It has no `name`,
  // so it is already excluded from submission, but a native form RESET still reverts any
  // descendant control's value to whatever was rendered at mount, regardless of `name`. That would
  // silently blank or stale the field the next time some unrelated form elsewhere on the page
  // (for example a "Reset filters" button) resets.
  //
  // The attachment reaches the real `<textarea>`, finds its owning `<form>` (if any) through
  // `element.form`, which also covers a form the field is associated with by `form="<id>"` rather
  // than nested inside, and re-asserts the CURRENT `value` on every native `reset`. This mirrors
  // `color-picker.svelte`'s `hiddenInput` + `form.addEventListener('reset', ...)` pattern. The
  // getter reads the live prop at reset time, so it stays correct if the value changed since mount.
  const valueFieldAttachment: Attachment<HTMLTextAreaElement> = (element) => {
    const form = element.form;
    if (!form) return;
    function restoreValueAfterReset() {
      // The `reset` event fires BEFORE the controls are cleared (resetting IS its default action),
      // so assigning synchronously here would be overwritten a moment later. Restore on the
      // microtask after dispatch, once the native reset has actually run.
      queueMicrotask(() => {
        element.value = getValue();
      });
    }
    form.addEventListener('reset', restoreValueAfterReset);
    return () => {
      form.removeEventListener('reset', restoreValueAfterReset);
    };
  };

  return { attachment: valueFieldAttachment };
}
