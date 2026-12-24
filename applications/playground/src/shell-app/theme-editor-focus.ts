import { tick } from 'svelte';

/**
 * Apply disables itself once the field matches the theme, and a focused button that becomes
 * disabled drops focus to the page, so a keyboard user would start again from the top. Once the
 * apply has settled, put focus back on the editor's value field (marked `data-editor-field`),
 * or its first field where none is marked: the color editor's picker comes before its value.
 *
 * After a tap, focus goes to the editor's heading instead: focus in a text field opens the
 * on-screen keyboard, which would cover the preview strip and its change report on a phone.
 */
export async function keepFocusAfterApply(button: HTMLElement, activation: Event): Promise<void> {
  const document = button.ownerDocument;
  // A click that is not a pointer event (older Safari) says nothing of the pointer; the
  // primary pointer's kind stands in for it. A keyboard activation has an empty pointer type.
  const pointerType = (activation as Partial<PointerEvent>).pointerType;
  const tapped =
    pointerType === undefined
      ? (document.defaultView?.matchMedia('(pointer: coarse)').matches ?? false)
      : pointerType === 'touch' || pointerType === 'pen';
  await tick();
  const active = document.activeElement;
  // The browser moves focus off a disabled button at its next rendering step, so focus may still
  // be on the button here, or already on the page.
  const lost =
    active === null ||
    active === document.body ||
    (active === button && button.matches(':disabled'));
  if (!lost) return;
  // The phone's sheet draws Apply in its footer, outside the editor it belongs to.
  const editor = '[data-testid$="-token-editor"]';
  const target = tapped
    ? document.getElementById('editor-heading')
    : editorField(
        button.closest<HTMLElement>(editor) ?? document.querySelector<HTMLElement>(editor),
      );
  target?.focus({ preventScroll: true });
}

function editorField(editor: HTMLElement | null): HTMLElement | null {
  if (editor === null) return null;
  const usable = ':is(input, textarea):not([disabled])';
  return (
    editor.querySelector<HTMLElement>(`[data-editor-field]${usable}`) ??
    editor.querySelector<HTMLElement>(usable)
  );
}
