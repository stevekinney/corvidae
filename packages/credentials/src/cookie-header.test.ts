import { expect, test } from 'bun:test';

import { readCookie } from './cookie-header.ts';

test('a space or a tab around a cookie is ignored', () => {
  expect(readCookie('  \tapp=value \t; other=1', 'app')).toBe('value');
  expect(readCookie('other=1;\t  app=value', 'app')).toBe('value');
  expect(readCookie('app=value', 'app')).toBe('value');
});

for (const [name, character] of [
  ['U+00A0', '\u00a0'],
  ['U+2000', '\u2000'],
  ['U+3000', '\u3000'],
  ['U+FEFF', '\ufeff'],
] as const)
  test(`${name} belongs to the name or the value beside it`, () => {
    expect(readCookie(`${character}app=other`, 'app')).toBeNull();
    expect(readCookie(`app${character}=other`, 'app')).toBeNull();
    expect(readCookie(`${character}app=other; app=value`, 'app')).toBe('value');
    expect(readCookie(`app=value;  ${character}app=other`, 'app')).toBe('value');
    expect(readCookie(`app=value${character}`, 'app')).toBe(`value${character}`);
  });

test('no header, no such cookie, and two of the name all read as nothing', () => {
  expect(readCookie(null, 'app')).toBeNull();
  expect(readCookie('application=1; app', 'app')).toBeNull();
  expect(readCookie('app=a; app=b', 'app')).toBeNull();
});
