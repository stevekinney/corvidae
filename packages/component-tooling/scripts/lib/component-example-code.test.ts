import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { validateExamplePairing } from '../check-component-examples.ts';
import { exampleCodeFromSource, syncExampleCode } from './component-example-code.ts';

const MODULE_BLOCK = `<script lang="ts" module>
  export const title = 'Basic';
  export const description = 'A basic example.';
</script>

`;
const BODY = `<script lang="ts">
  import { Badge } from '@lostgradient/cinder';
</script>

<Badge label="New" />
`;

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
});

/** A component directory holding the given example files and an `*.examples.json`. */
function component(files: Record<string, string>, entries: Array<Record<string, unknown>>) {
  const directory = mkdtempSync(join(tmpdir(), 'example-code-'));
  directories.push(directory);
  mkdirSync(join(directory, 'examples'));
  for (const [id, source] of Object.entries(files)) {
    writeFileSync(join(directory, 'examples', `${id}.example.svelte`), source);
  }
  writeFileSync(
    join(directory, 'badge.examples.json'),
    JSON.stringify({ component: 'badge', examples: entries }),
  );
  return directory;
}

describe('exampleCodeFromSource', () => {
  it('drops the module block and keeps the consumer-facing source', () => {
    expect(exampleCodeFromSource(MODULE_BLOCK + BODY, 'badge/basic')).toBe(BODY);
  });
});

describe('syncExampleCode', () => {
  it('reports drifted code and rewrites it only when asked, keeping hand-authored fields', () => {
    const directory = component({ basic: MODULE_BLOCK + BODY }, [
      { id: 'basic', title: 'Kept title', description: 'Kept.', code: 'stale' },
    ]);
    expect(syncExampleCode(directory, 'badge', false).drifted).toEqual(['basic']);
    expect(readFileSync(join(directory, 'badge.examples.json'), 'utf8')).toContain('stale');
    expect(syncExampleCode(directory, 'badge', true).drifted).toEqual(['basic']);
    const written = JSON.parse(readFileSync(join(directory, 'badge.examples.json'), 'utf8'));
    expect(written.examples[0]).toEqual({
      id: 'basic',
      title: 'Kept title',
      description: 'Kept.',
      code: BODY,
    });
    expect(syncExampleCode(directory, 'badge', false).drifted).toEqual([]);
  });
});

describe('validateExamplePairing', () => {
  it('fails an entry with no file, a file with no entry, and drifted code', () => {
    const directory = component({ basic: BODY, extra: BODY }, [
      { id: 'basic', title: 'Basic', description: 'Basic.', code: 'stale' },
      { id: 'ghost', title: 'Ghost', description: 'Ghost.', code: BODY },
    ]);
    const issues = validateExamplePairing('badge', directory, 'badge', ['basic', 'extra']);
    expect(issues.some((issue) => issue.includes('example "ghost" has no examples/ghost'))).toBe(
      true,
    );
    expect(
      issues.some((issue) => issue.includes('examples/extra.example.svelte is not listed')),
    ).toBe(true);
    expect(issues.some((issue) => issue.includes('example "basic" code differs'))).toBe(true);
  });
});
