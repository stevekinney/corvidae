/**
 * A clock time written into the copy keeps its hour and its AM or PM on one line: at 375px the
 * Schedules empty state broke "9:00 AM" after the digits. Times the app formats come from `Intl`,
 * which joins them with a narrow no-break space already; only a time typed into a sentence can
 * carry an ordinary one.
 */
import { expect, test } from 'bun:test';
import { readdir } from 'node:fs/promises';

const COPY_DIRECTORY = new URL('./copy/', import.meta.url);

/** Every string a copy module exports, walked through nested objects, with where it sits. */
function stringsIn(value: unknown, path: string, found: [string, string][]): void {
  if (typeof value === 'string') {
    found.push([path, value]);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  for (const [key, child] of Object.entries(value)) stringsIn(child, `${path}.${key}`, found);
}

test('no clock time in the copy can break between its digits and AM or PM', async () => {
  const names = await readdir(COPY_DIRECTORY);
  const files = names.filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'));
  expect(files.length).toBeGreaterThan(0);
  const strings: [string, string][] = [];
  for (const file of files) {
    const module: Record<string, unknown> = await import(new URL(file, COPY_DIRECTORY).href);
    for (const [name, value] of Object.entries(module))
      stringsIn(value, `${file}:${name}`, strings);
  }
  const breakable = strings
    .filter(([, text]) => /\d:\d{2} (?:AM|PM)\b/.test(text))
    .map(([path]) => path);
  expect(breakable).toEqual([]);
});
