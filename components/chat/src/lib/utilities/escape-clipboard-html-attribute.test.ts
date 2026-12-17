import { describe, expect, test } from 'bun:test';

import { escapeClipboardHtmlAttribute } from './escape-clipboard-html-attribute.ts';

describe('escapeClipboardHtmlAttribute', () => {
  test('keeps attachment URLs inside their quoted data attribute', () => {
    expect(escapeClipboardHtmlAttribute('https://example.test/" onmouseover="alert(1)')).toBe(
      'https://example.test/&quot; onmouseover=&quot;alert(1)',
    );
  });
});
