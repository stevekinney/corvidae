import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readCatalogInputs } from './generate-a2ui-catalog.ts';

test('catalog reads schemas from its staged metadata tree', async () => {
  const scratch = join(import.meta.dir, '../../../tmp/chef/cinder-b');
  mkdirSync(scratch, { recursive: true });
  const directory = mkdtempSync(join(scratch, 'catalog-stage-'));
  try {
    mkdirSync(join(directory, 'meter'));
    writeFileSync(
      join(directory, 'components.json'),
      JSON.stringify({
        components: [
          {
            id: 'meter',
            name: 'Meter',
            purpose: 'A meter',
            artifacts: { schema: '.metadata/meter/schema.json' },
          },
        ],
      }),
    );
    writeFileSync(
      join(directory, 'meter/schema.json'),
      JSON.stringify({ properties: { value: { type: 'number' } } }),
    );
    const inputs = await readCatalogInputs(directory);
    expect(inputs.schemas['meter']?.properties['value']).toEqual({ type: 'number' });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
