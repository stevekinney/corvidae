import { describe, expect, test } from 'bun:test';

const stylesheet = await Bun.file(new URL('./terminal.css', import.meta.url)).text();

function rule(selector: string): string {
  const start = stylesheet.indexOf(`${selector} {`);
  return stylesheet.slice(start, stylesheet.indexOf('}', start));
}

describe('terminal layout', () => {
  test('keeps a floor under the screen so enlarged text cannot collapse it', () => {
    expect(rule('.cinder-terminal__screen')).toContain('min-block-size: 6rem');
  });

  test('on a phone the output tools take three rows, with no tool stretched to a row (COR-2440)', () => {
    expect(stylesheet).toContain('grid-template-columns: repeat(2, minmax(0, max-content));');
    expect(stylesheet).toContain('.cinder-terminal__inspection > :nth-child(3)');
    expect(stylesheet).not.toContain('flex-basis: 100%');
  });
});
