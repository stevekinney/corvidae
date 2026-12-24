/**
 * What a person did to a field before it hydrated. A component asks for this while it is being
 * set up, which is the last moment the server HTML still holds what they typed or chose: the
 * template writes the component's own state over it straight after.
 *
 * The field marks its root with `data-cinder-field={$props.id()}`, which hydration keeps and a
 * client-only mount never finds, because a mount's ids are new. Two server renders on one page
 * without their own `idPrefix` can repeat an id, so a key that matches twice adopts nothing.
 */
export function serverField(key: string): HTMLElement | undefined {
  if (typeof document === 'undefined') return undefined;
  const matches = document.querySelectorAll<HTMLElement>(`[data-cinder-field="${key}"]`);
  return matches.length === 1 ? matches[0] : undefined;
}

/** Whether the person changed this control since the server wrote it. */
export function isEdited(control: HTMLInputElement | HTMLSelectElement): boolean {
  if (control.localName === 'select') {
    return Array.from((control as HTMLSelectElement).options).some(
      (option) => option.selected !== option.defaultSelected,
    );
  }
  const input = control as HTMLInputElement;
  if (input.type === 'checkbox' || input.type === 'radio') {
    return input.checked !== input.defaultChecked;
  }
  return input.value !== input.defaultValue;
}
