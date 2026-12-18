import { expect, test } from 'bun:test';
import { join, resolve } from 'node:path';

import { cinderComponentFile } from '../packages/component-tooling/scripts/lib/component-families.ts';
import { importCinderComponentsByPath } from './cinder-component-imports.ts';

const repository = resolve(import.meta.dir, '..');

test.each([
  'packages/connected-apps/src/ConnectedApps.svelte',
  'packages/api-key-settings/src/ApiKeySettings.svelte',
])('every Cinder component %s imports resolves to a component entry', async (page) => {
  const published = importCinderComponentsByPath(await Bun.file(join(repository, page)).text());
  const imports = [
    ...published.matchAll(/import (\w+) from '@lostgradient\/cinder\/([a-z0-9-]+)';/g),
  ];
  expect(imports.length).toBeGreaterThan(0);
  for (const [, name, directory] of imports) {
    // Core's or the family workspace's directory, wherever the component lives now.
    const entry = Bun.file(cinderComponentFile(`${directory!}/index.ts`));
    expect(await entry.text()).toContain(`export default ${name};`);
  }
});

test.each([
  "import { Button as Primary } from '@lostgradient/cinder';",
  "import * as cinder from '@lostgradient/cinder';",
  "const cinder = await import('@lostgradient/cinder');",
])('refuses to publish a root import it cannot split: %s', (script) => {
  expect(() => importCinderComponentsByPath(script)).toThrow(Error);
});
