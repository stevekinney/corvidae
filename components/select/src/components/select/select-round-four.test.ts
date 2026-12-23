import { expect, test } from 'bun:test';

test('the listbox sheet is titled with the field label', async () => {
  const listbox = await Bun.file(new URL('./select-listbox.svelte', import.meta.url)).text();
  const select = await Bun.file(new URL('./select-control.svelte', import.meta.url)).text();
  expect(listbox).toContain('const panelLabel = $derived(ariaLabel ?? sheetTitle);');
  expect(listbox).toContain('{...panelLabel ? { label: panelLabel } : {}}');
  expect(select).toContain('sheetTitle={label}');
});

test('native selects omit listbox and text styles while both presentations style the field', async () => {
  for (const name of ['select', 'native-select']) {
    const result = await Bun.build({
      entrypoints: [import.meta.dir + '/' + name + '.css'],
      target: 'browser',
    });
    const css = await result.outputs[0]!.text();
    expect(css).toContain('.cinder-select-field');
    expect(css).toContain('.cinder-form-field');
    expect(css.includes('.cinder-select__option')).toBe(name === 'select');
    expect(css.includes('.cinder-text')).toBe(name === 'select');
  }
});
