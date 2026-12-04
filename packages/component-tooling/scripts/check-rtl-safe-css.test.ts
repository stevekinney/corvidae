import { expect, test } from 'bun:test';
import { rtlUnsafeCss } from './check-rtl-safe-css.ts';

test('reports each CSS construct that Bun may lower to an RTL language switch', () => {
  expect(
    rtlUnsafeCss(`.example:is(:dir(ltr)) {
  inset-inline-start: 0;
  inset-inline-end: 0;
  inset-inline: calc(1px + var(--offset)) 0;
  border-start-start-radius: 4px;
  border-start-end-radius: 4px;
  border-end-start-radius: 4px;
  border-end-end-radius: 4px;
}`),
  ).toEqual([
    '2: inset-inline-start: 0',
    '3: inset-inline-end: 0',
    '4: inset-inline: calc(1px + var(--offset)) 0',
    '5: border-start-start-radius: 4px',
    '6: border-start-end-radius: 4px',
    '7: border-end-start-radius: 4px',
    '8: border-end-end-radius: 4px',
    '1: .example:is(:dir(ltr))',
  ]);
});

test('accepts symmetric insets, logical spacing and explicit direction attributes', () => {
  expect(
    rtlUnsafeCss(`:where([dir='rtl']) .example {
  /* inset-inline: 1px 2px; */
  inset-inline: 0;
  inset-inline: calc(1px + var(--offset)) calc(1px + var(--offset));
  margin-inline-start: 1px;
  padding-inline-end: 2px;
  transform: scaleX(-1);
  content: ':dir(rtl)';
}
:where([dir='rtl']) :where([dir='ltr']) .example { transform: none; }`),
  ).toEqual([]);
});
