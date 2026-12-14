/**
 * The playground's documentation examples live beside their components (COR-2081). A file left under
 * the playground's old `src/examples/` directory is imported by nothing, so the unused-code scan
 * rejects it; this names the stray file directly.
 */

import { Glob } from 'bun';
import { describe, expect, it } from 'bun:test';

describe('the playground examples directory', () => {
  it('holds no example, because examples live in their component packages', () => {
    const strays = [...new Glob('examples/**/*.example.svelte').scanSync({ cwd: import.meta.dir })];

    expect(strays).toEqual([]);
  });
});
