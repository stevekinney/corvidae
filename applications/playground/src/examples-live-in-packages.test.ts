/**
 * The playground's documentation examples live beside their components (COR-2081). A file left under
 * the playground's old `src/examples/` directory is imported by nothing, so the unused-code scan
 * rejects it; this names the stray file directly.
 */

import { describe, expect, it } from 'bun:test';
import { Glob } from 'bun';
import { join } from 'node:path';

describe('the playground examples directory', () => {
  it('holds no example, because examples live in their component packages', () => {
    const directory = join(import.meta.dir, 'examples');
    const strays = [...new Glob('**/*.example.svelte').scanSync({ cwd: directory })];

    expect(strays).toEqual([]);
  });
});
