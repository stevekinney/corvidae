import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { validateExamplePairing } from '../check-component-examples.ts';
import {
  exampleCodeFromSource,
  readExecutableExamples,
  syncExampleCode,
} from './component-example-code.ts';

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

describe('readExecutableExamples', () => {
  it('tracks additions, renames and removal of the last scenario and validates order', () => {
    const directory = component({ basic: MODULE_BLOCK + BODY }, []);
    const metadataPath = join(directory, 'badge.meta.json');
    const metadata = JSON.parse(
      readFileSync(
        `${import.meta.dir}/../../../../components/badge/src/components/badge/badge.meta.json`,
        'utf8',
      ),
    );
    writeFileSync(metadataPath, JSON.stringify(metadata));
    const read = () => readExecutableExamples(directory, 'badge', '@lostgradient/cinder', 'schema');
    expect(read()?.examples.map((entry) => entry.id)).toEqual(['basic']);
    writeFileSync(
      join(directory, 'examples', 'basic.example.svelte'),
      MODULE_BLOCK.replace(
        '  export const title',
        "  // export const title = 'Ignored';\n  export const title",
      ) + BODY,
    );
    expect(read()?.examples[0]?.title).toBe('Basic');
    writeFileSync(
      join(directory, 'examples', 'basic.example.svelte'),
      MODULE_BLOCK.replace("title = 'Basic'", "title = 'Updated'") + BODY,
    );
    expect(read()?.examples[0]?.title).toBe('Updated');
    writeFileSync(join(directory, 'examples', 'basic.example.svelte'), BODY);
    expect(read).toThrow('module script');
    writeFileSync(
      join(directory, 'examples', 'basic.example.svelte'),
      MODULE_BLOCK.replace("title = 'Basic';", "title = 'Basic' + ' extra';") + BODY,
    );
    expect(read).toThrow('static string literal');
    writeFileSync(
      join(directory, 'examples', 'basic.example.svelte'),
      MODULE_BLOCK.replace('</script>', '  export let featured = true;\n</script>') + BODY,
    );
    expect(read).toThrow('featured');
    writeFileSync(join(directory, 'examples', 'basic.example.svelte'), MODULE_BLOCK + BODY);
    writeFileSync(join(directory, 'examples', 'new.example.svelte'), MODULE_BLOCK + BODY);
    expect(read()?.examples.map((entry) => entry.id)).toEqual(['basic', 'new']);
    metadata.exampleOrder = ['new', 'basic'];
    writeFileSync(metadataPath, JSON.stringify(metadata));
    expect(read()?.examples.map((entry) => entry.id)).toEqual(['new', 'basic']);
    metadata.exampleOrder = ['new', 'new'];
    writeFileSync(metadataPath, JSON.stringify(metadata));
    expect(read).toThrow('exampleOrder');
    metadata.exampleOrder = ['new', 'basic'];
    writeFileSync(metadataPath, JSON.stringify(metadata));
    rmSync(join(directory, 'examples', 'basic.example.svelte'));
    expect(read).toThrow('exampleOrder');
    delete metadata.exampleOrder;
    writeFileSync(metadataPath, JSON.stringify(metadata));
    expect(read()?.examples.map((entry) => entry.id)).toEqual(['new']);
    rmSync(join(directory, 'examples', 'new.example.svelte'));
    expect(read()).toBeUndefined();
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
