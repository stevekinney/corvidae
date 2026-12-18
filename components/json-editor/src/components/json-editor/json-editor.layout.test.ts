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

describe('JsonEditor status line', () => {
  test('a long status wraps and the toolbar row wraps, instead of cutting the message with an ellipsis', () => {
    expect(rule('.cinder-json-editor__actions')).toContain('flex-wrap: wrap');
    const message = rule('.cinder-json-editor__status-text,\n  .cinder-json-editor__status-action');
    expect(message).toContain('overflow-wrap: anywhere');
    expect(message).not.toContain('text-overflow');
    expect(message).not.toContain('overflow: hidden');
    expect(rule('.cinder-json-editor__status')).not.toContain('white-space: nowrap');
  });

  test('the jump-to-line button answers hover and press', () => {
    expect(stylesheet).toMatch(
      /\.cinder-json-editor__status-action:hover:not\(:disabled\) \{\s*background: var\(--cinder-surface-hover\)/,
    );
    expect(stylesheet).toMatch(
      /\.cinder-json-editor__status-action:active:not\(:disabled\) \{\s*background: var\(--cinder-surface-pressed\)/,
    );
  });
});
