import { describe, expect, test } from 'bun:test';

import { resolveShortcutKey } from './shortcut-keys.ts';

describe('resolveShortcutKey', () => {
  test('mod is Command on an Apple platform and Control elsewhere', () => {
    expect(resolveShortcutKey('mod', true)).toEqual({ glyph: '⌘', spoken: 'Command' });
    expect(resolveShortcutKey('mod', false)).toEqual({ glyph: 'Ctrl', spoken: 'Control' });
  });

  test('an arrow name draws the arrow and speaks its name', () => {
    expect(resolveShortcutKey('left', false)).toEqual({ glyph: '←', spoken: 'Left arrow' });
    expect(resolveShortcutKey('down', true)).toEqual({ glyph: '↓', spoken: 'Down arrow' });
  });

  test('any other string is a literal key, drawn and spoken as written', () => {
    expect(resolveShortcutKey('Shift', false)).toEqual({ glyph: 'Shift', spoken: 'Shift' });
    // An inherited property name is a literal key, not a token.
    expect(resolveShortcutKey('constructor', false)).toEqual({
      glyph: 'constructor',
      spoken: 'constructor',
    });
  });
});
