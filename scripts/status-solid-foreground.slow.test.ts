import { beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { scanForegroundSources, sourceFiles } from './status-solid-foreground-support.ts';

const root = join(import.meta.dir, '..');

function* sources(files: string[]) {
  for (const file of files) yield [file, readFileSync(join(root, file), 'utf8')] as const;
}

describe('status fills as foreground colors', () => {
  let findings: ReturnType<typeof scanForegroundSources>;

  beforeAll(() => {
    const files = sourceFiles(root);
    expect(files.length).toBeGreaterThan(0);
    findings = scanForegroundSources(sources(files));
  });

  test('no component or application sets `color` to a `--cinder-status-*-solid` token', () => {
    expect(findings.direct).toEqual([]);
  });

  test('no alias of a `-solid` token is consumed as text, an outline, or a focus-ring color', () => {
    expect(findings.indirect).toEqual([]);
  });
});
