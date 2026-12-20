import { expect, test } from 'bun:test';

import { splitA11yRegressions } from './split-a11y-regressions.ts';

const source = `
const entriesBySlug = new Map();
function getEntry(slug: string) { return entriesBySlug.get(slug); }
test.describe('a11y regressions', () => {
  test('first case', () => { getEntry('first'); });
  test('second case', () => { getEntry('second'); });
  test('another first case', () => { getEntry('first'); });
});
`;

test('groups cases by their fixture without dropping or duplicating assertions', () => {
  const split = splitA11yRegressions(source);
  expect([...split.keys()]).toEqual(['first', 'second']);
  expect(split.get('first')).toContain("test('first case'");
  expect(split.get('first')).toContain("test('another first case'");
  expect(split.get('first')).not.toContain("test('second case'");
  expect(split.get('second')).toContain("test('second case'");
});

test('refuses to split a case that mounts multiple fixtures', () => {
  expect(() =>
    splitA11yRegressions(
      source.replace("getEntry('second');", "getEntry('second'); getEntry('first');"),
    ),
  ).toThrow();
});
