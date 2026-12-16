import { describe, expect, test } from 'bun:test';

const stylesheet = await Bun.file(new URL('./json-editor.css', import.meta.url)).text();

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const start = stylesheet.indexOf(`${selector} {`);
  expect(start, `${selector} is styled`).toBeGreaterThan(-1);
  return stylesheet.slice(start, stylesheet.indexOf('}', start));
}

describe('JsonEditor toolbar row', () => {
  test('the status and Format sit in the flow above the code, never over it', () => {
    const actions = rule('.cinder-json-editor__actions');
    expect(actions).not.toContain('position: absolute');
    expect(actions).toContain('display: flex');
    expect(actions).toContain('justify-content: flex-end');
  });
});
