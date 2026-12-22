import { expect, test } from 'bun:test';
import { createExampleUpdates } from './example-updates.ts';

test('falls back before building when an example changes its import surface', async () => {
  const path = '/example.svelte';
  const original = `<script>import { Button } from 'library';</script><Button />`;
  const updates = createExampleUpdates({
    directory: '/unused',
    generationDirectory: '/unused',
    sources: new Map([[path, original]]),
    facades: { browser: new Map([[path, new Map()]]), server: new Map([[path, new Map()]]) },
  });
  expect(
    await updates.stage([
      { key: 'button/basic', path, source: original.replace('Button', 'Other') },
    ]),
  ).toBeUndefined();
  expect(updates.versions()).toEqual({});
  expect(updates.asset('/_assets/live-examples/invalid.js')).toBeUndefined();
  await updates.dispose();
});
