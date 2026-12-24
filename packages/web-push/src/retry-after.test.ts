import { expect, test } from 'bun:test';
import { parseRetryAfter } from './retry-after.ts';

const now = Date.UTC(2026, 11, 23, 12, 0, 0);

test.each([
  ['0', 0],
  ['120', 120],
  ['86400', 86_400],
  ['86401', 86_400],
  ['9'.repeat(400), 86_400],
  // The three HTTP-date forms of RFC 9110 section 5.6.7, two minutes on.
  ['Wed, 23 Dec 2026 12:02:00 GMT', 120],
  ['Wednesday, 23-Dec-26 12:02:00 GMT', 120],
  ['Wed Dec 23 12:02:00 2026', 120],
  // asctime pads a one-digit day with a space.
  ['Sat Jan  2 12:00:00 2027', 86_400],
  ['Wed, 23 Dec 2026 11:00:00 GMT', 0],
  ['Fri, 31 Dec 9999 23:59:59 GMT', 86_400],
  // A two-digit year more than 50 years ahead is in the last century.
  ['Friday, 31-Dec-99 23:59:59 GMT', 0],
])('reads %s as %d seconds', (value, seconds) => {
  expect(parseRetryAfter(value, now)).toBe(seconds);
});

test.each([
  null,
  '',
  '-5',
  '+5',
  '1.5',
  '1e3',
  '0x10',
  '5, 10',
  'soon',
  '2026-12-23T12:02:00Z',
  'Wed, 23 Dec 2026 12:02:00 UTC',
  'wed, 23 dec 2026 12:02:00 GMT',
  'Mon, 30 Feb 2026 12:02:00 GMT',
  'Wed, 23 Dec 2026 24:00:00 GMT',
  'Wed, 23 Dec 2026 12:60:00 GMT',
])('gives no delay for %s', (value) => {
  expect(parseRetryAfter(value, now)).toBeUndefined();
});
