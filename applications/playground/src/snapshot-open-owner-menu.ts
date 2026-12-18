import type { Attachment } from 'svelte/attachments';

const CLOSED_POPUP_TRIGGER = '[aria-haspopup][aria-expanded="false"]';

/**
 * Attachment for a part page's snapshot. A part (Dropdown.Item, Dropdown.Label and so on) has no
 * examples of its own, and its owner's examples all mount as closed triggers, so no capture would
 * ever show the part. This opens the first popup trigger in the first example, the owner's
 * documented every-part example, as soon as its mount has rendered the trigger.
 *
 * The click happens at most once. A MutationObserver waits for the trigger, because the examples
 * mount asynchronously.
 */
export function openFirstOwnerPopup(): Attachment<HTMLElement> {
  return (container) => {
    let opened = false;

    const tryOpen = (): void => {
      if (opened) return;
      const firstExample = container.querySelector<HTMLElement>('.example-preview');
      const trigger = firstExample?.querySelector<HTMLElement>(CLOSED_POPUP_TRIGGER);
      if (trigger === null || trigger === undefined) return;
      opened = true;
      observer.disconnect();
      trigger.click();
    };

    const observer = new MutationObserver(tryOpen);
    observer.observe(container, { childList: true, subtree: true, attributes: true });
    tryOpen();

    return () => observer.disconnect();
  };
}
