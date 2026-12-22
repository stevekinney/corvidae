import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { testFiles, unpreparedServerRenders } from './server-render-preparation-support.ts';

const root = join(import.meta.dir, '..');

describe('server render preparation', () => {
  test('every workspace test compiles server sources at module scope', () => {
    const files = testFiles(root);
    expect(files.length).toBeGreaterThan(0);

    const offenders: string[] = [];
    for (const file of files) {
      const problems = unpreparedServerRenders(readFileSync(file, 'utf8'));
      for (const problem of problems) offenders.push(`${file.slice(root.length + 1)} ${problem}`);
    }
    expect(offenders).toEqual([]);
  });
});
