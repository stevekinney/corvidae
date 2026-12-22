import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { buildCinderTokenReaders, joinTokenReaders } from './token-readers.ts';

describe('joining family token readers', () => {
  test('reads an unpublished family result from staging', async () => {
    const scratch = join(import.meta.dir, '../../../../tmp/chef/cinder-g');
    mkdirSync(scratch, { recursive: true });
    const root = mkdtempSync(join(scratch, 'staged-family-'));
    try {
      const core = join(root, 'core');
      const family = join(root, 'button');
      const staged = join(root, 'stage');
      mkdirSync(core, { recursive: true });
      mkdirSync(join(family, 'src/components/button'), { recursive: true });
      mkdirSync(staged, { recursive: true });
      writeFileSync(
        join(core, 'package.json'),
        JSON.stringify({ dependencies: { '@lostgradient/button': 'workspace:*' } }),
      );
      writeFileSync(
        join(family, 'package.json'),
        JSON.stringify({ name: '@lostgradient/button', components: ['button'] }),
      );
      writeFileSync(join(family, 'src/components/button/button.svelte'), '<button />');
      writeFileSync(
        join(staged, 'token-readers.json'),
        JSON.stringify({ components: { button: ['--cinder-color'] } }),
      );
      expect(await buildCinderTokenReaders(core, new Map([[family, staged]]))).toEqual({
        components: { button: ['--cinder-color'] },
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  test('orders the declared results and rejects missing, duplicate and undeclared IDs', () => {
    const first = { ids: ['z'], readers: { components: { z: ['--cinder-color'] } } };
    const second = { ids: ['a'], readers: { components: { a: [] } } };
    expect(joinTokenReaders([first, second]).components).toEqual({ a: [], z: ['--cinder-color'] });
    expect(() => joinTokenReaders([first, first])).toThrow('Duplicate component id: z');
    expect(() => joinTokenReaders([{ ids: ['a'], readers: { components: {} } }])).toThrow(
      'Missing token readers: a',
    );
    expect(() => joinTokenReaders([{ ids: [], readers: { components: { a: [] } } }])).toThrow(
      'Undeclared token readers: a',
    );
  });
});
