import { expect, test } from 'bun:test';

// Loupe round 4: Select draws FormFieldFrame's error row, so its sidecar must carry the row's layout
// (glyph beside the message) without a FormField around it.
test('the sidecar imports the shared form-field stylesheet that lays the error row out', async () => {
  const css = await Bun.file(new URL('./select.css', import.meta.url)).text();
  expect(css).toContain("@import '@lostgradient/form-field/components/form-field/form-field.css';");
});

test('the listbox sheet is titled with the field label', async () => {
  const listbox = await Bun.file(new URL('./select-listbox.svelte', import.meta.url)).text();
  const select = await Bun.file(new URL('./select-control.svelte', import.meta.url)).text();
  expect(listbox).toContain('const panelLabel = $derived(ariaLabel ?? sheetTitle);');
  expect(listbox).toContain('{...panelLabel ? { label: panelLabel } : {}}');
  expect(select).toContain('sheetTitle={label}');
});
