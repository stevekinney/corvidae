import { getContext, setContext } from 'svelte';

/**
 * What a person did to a field before it hydrated. A component asks for this while it is being
 * set up, which is the last moment the server HTML still holds what they typed or chose: the
 * template writes the component's own state over it straight after.
 *
 * The field marks its root with `data-cinder-adopt={$props.id()}`, which hydration keeps and a
 * client-only mount never finds, because a mount's ids are new. Two server renders on one page
 * without their own `idPrefix` can repeat an id, so a key that matches twice adopts nothing.
 */
export function serverField(key: string): HTMLElement | undefined {
  if (typeof document === 'undefined') return undefined;
  const matches = document.querySelectorAll<HTMLElement>(`[data-cinder-adopt="${key}"]`);
  return matches.length === 1 ? matches[0] : undefined;
}

/** Whether the person changed this control since the server wrote it. */
export function isEdited(control: HTMLInputElement | HTMLSelectElement): boolean {
  if (control instanceof HTMLSelectElement) {
    return Array.from(control.options).some((option) => option.selected !== option.defaultSelected);
  }
  if (control.type === 'checkbox' || control.type === 'radio') {
    return control.checked !== control.defaultChecked;
  }
  return control.value !== control.defaultValue;
}

const REPORT_EARLY_ANSWERS = Symbol('cinder-report-early-answers');

/**
 * A form that keeps its own model (`SchemaForm`) asks the fields inside it to report what they
 * took from the server's HTML, once they mount. A field on its own takes it and says nothing,
 * since nobody committed anything.
 */
export function askForEarlyAnswers(): void {
  setContext(REPORT_EARLY_ANSWERS, true);
}

/** Whether a form around this field asked for what it took. Call while the field is set up. */
export function reportsEarlyAnswers(): boolean {
  return getContext(REPORT_EARLY_ANSWERS) === true;
}

/** Asks a field that keeps a text draft to take the text now in it, as on leaving it. */
export const TAKE_TEXT_EVENT = 'cinder-take-text';
