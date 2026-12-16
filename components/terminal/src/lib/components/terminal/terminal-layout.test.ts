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

  test('wraps the output tools at their natural widths instead of stretching one to a row', () => {
    expect(stylesheet).not.toContain('nth-child(3)');
    expect(stylesheet).not.toContain('flex-basis: 100%');
  });
});
