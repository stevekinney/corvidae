/**
 * Drives the agent editor's model field in a component test, the way a person does: press the
 * field, read the options, search, press one, close the list. The field is a Combobox picker, so
 * it is a button that opens a panel with a search field; the options live in that panel, so they
 * are looked up in the document and not within the field.
 */
import { fireEvent, waitFor } from '@testing-library/svelte';

/** The search field of the open model list. */
function modelSearchField(): HTMLInputElement {
  const found = document.querySelector<HTMLInputElement>('.cinder-combobox__search input');
  if (found === null) throw new Error('Expected the model list to be open.');
  return found;
}

/** Types `text` into the search field of the open model list. */
export async function searchModels(text: string): Promise<void> {
  await fireEvent.input(modelSearchField(), { target: { value: text } });
}

/** The model the field shows as chosen, or `''` while it shows its placeholder. */
export function shownModel(field: HTMLElement): string {
  const current = document.getElementById(field.id);
  const value = (current instanceof HTMLElement ? current : field).querySelector(
    '.cinder-combobox__trigger-value',
  );
  if (value === null || value.hasAttribute('data-cinder-placeholder')) return '';
  return value.textContent?.trim() ?? '';
}

/**
 * Opens the model field and returns its options, in the order the list shows them. A picker has no
 * text of its own, so the search starts empty; `clear` empties it again when it was used.
 */
export async function openModelOptions(
  field: HTMLElement,
  { clear = true }: { readonly clear?: boolean } = {},
): Promise<HTMLElement[]> {
  // A cold New agent keeps this same control visible while its catalog loads. Wait for the real
  // picker before trying to open it, because the loading control is deliberately inert.
  let activeField = field;
  await waitFor(() => {
    const current = document.getElementById(field.id);
    if (!(current instanceof HTMLElement) || current.getAttribute('aria-busy') === 'true') {
      throw new Error('Expected models to load.');
    }
    activeField = current;
  });
  if (activeField.getAttribute('aria-expanded') !== 'true') await fireEvent.click(activeField);
  // The model list, not another listbox on the page (the instructions editor's completion list).
  const listbox = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('.cinder-combobox__listbox[role="listbox"]');
    if (found === null) throw new Error('Expected the model list to be open.');
    return found;
  });
  if (clear && modelSearchField().value !== '') await searchModels('');
  return [...listbox.querySelectorAll<HTMLElement>('[role="option"]')];
}

/** The name of an option, without what describes it. */
export function optionLabel(option: HTMLElement): string {
  return option.querySelector('[class*="option-label"]')?.textContent?.trim() ?? '';
}

/** What describes an option: its abilities, or the reason it cannot be chosen. */
export function optionDescription(option: HTMLElement): string {
  return option.querySelector('[class*="option-description"]')?.textContent?.trim() ?? '';
}

/** Chooses the option with the visible label in the model field. */
export async function chooseModel(field: HTMLElement, label: string): Promise<void> {
  const options = await openModelOptions(field);
  const option = options.find((entry) => optionLabel(entry) === label);
  if (option === undefined) throw new Error(`Expected ${label} to be offered.`);
  await fireEvent.mouseDown(option);
}

/** Closes the list, which leaves the chosen model's name on the field. */
export async function closeModelList(): Promise<void> {
  await fireEvent.keyDown(modelSearchField(), { key: 'Escape' });
}
