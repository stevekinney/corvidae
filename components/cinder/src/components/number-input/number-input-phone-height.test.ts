import { describe, expect, test } from 'bun:test';

const read = async (name: string) => {
  const source = await Bun.file(new URL(name, import.meta.url)).text();
  return source.replace(/\/\*.*?\*\//gs, '').replace(/\s+/g, ' ');
};

describe('phone control height', () => {
  const phone = '@media (pointer: coarse) and (max-width: 480px) {';

  test('NumberInput is painted at the md height with a 44px hit area that takes no layout space', async () => {
    const css = await read('./number-input.css');
    const block = css.slice(css.indexOf(phone));
    expect(block).toContain(
      ".cinder-number-input-field .cinder-input[data-cinder-size='md'] { --_cinder-input-height: var(--_cinder-painted-height-md); }",
    );
    expect(block).toMatch(
      /\.cinder-input-group\.cinder-number-input::before \{ content: ''; position: absolute; inset-block: min\(0px, calc\(\(100% - var\(--cinder-touch-target-min\)\) \/ 2\)\);/,
    );
  });

  test('the drawn Select trigger is painted at the md height with a 44px hit area', async () => {
    const css = await read('../select/select.css');
    const block = css.slice(css.indexOf(phone));
    expect(block).toContain(
      ".cinder-select[data-cinder-presentation='listbox'].select-size-medium { position: relative; min-height: var(--_cinder-painted-height-md); }",
    );
    expect(block).toMatch(
      /button\.cinder-select\[data-cinder-presentation='listbox'\]\.select-size-medium::before \{ content: ''; position: absolute; inset-block: min\(0px, calc\(\(100% - var\(--cinder-touch-target-min\)\) \/ 2\)\);/,
    );
  });
});
