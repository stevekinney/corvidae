import { tick } from 'svelte';

/**
 * Apply disables itself once the field matches the theme, and a focused button that becomes
 * disabled drops focus to the page, so a keyboard user would start again from the top. Once the
 * apply has settled, put focus back on the editor's first field.
 */
export async function keepFocusAfterApply(button: HTMLElement): Promise<void> {
  await tick();
  const document = button.ownerDocument;
  const active = document.activeElement;
  // The browser moves focus off a disabled button at its next rendering step, so focus may still
  // be on the button here, or already on the page.
  const lost =
    active === null ||
    active === document.body ||
    (active === button && button.matches(':disabled'));
  if (!lost) return;
  const editor = button.closest<HTMLElement>('[data-testid$="-token-editor"]');
  editor
    ?.querySelector<HTMLElement>('input:not([disabled]), textarea:not([disabled])')
    ?.focus({ preventScroll: true });
}
