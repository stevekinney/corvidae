import { describe, expect, it } from 'bun:test';

import { discoverExamples } from '../discover.ts';
import { EVERYTHING_EXAMPLES } from './theme-preview-everything.svelte';

describe('the Everything preview', () => {
  it('names only examples that exist, each once', async () => {
    const ids = Object.values(EVERYTHING_EXAMPLES).flat();
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      const [component, scenario] = id.split('/');
      expect(await discoverExamples(component ?? ''), id).toContain(scenario ?? '');
    }
  });
});
