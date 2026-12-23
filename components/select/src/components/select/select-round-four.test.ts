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
    const source = await Bun.file(import.meta.dir + '/' + name + '.svelte').text();
    const sheets = [...source.matchAll(/^\s*import '([^']+\.css)';/gmu)].map((match) =>
      Bun.file(Bun.resolveSync(match[1]!, import.meta.dir)).text(),
    );
    const texts = await Promise.all(sheets);
    const css = texts.join('\n');
    expect(css).toContain('.cinder-select-field');
    expect(css).toContain('.cinder-form-field');
    expect(css.includes('.cinder-select__option')).toBe(name === 'select');
    // The listbox renders Text, which brings its own stylesheet; neither presentation copies it.
    expect(css).not.toContain('.cinder-text');
  }
});
