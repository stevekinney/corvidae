import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import {
  familyComponentNames,
  findFoundationImportViolations,
} from './check-foundation-imports.ts';
import { withTemporaryFileTree } from './check-virtual-list-dependency-free-test-utilities.ts';

const FAMILIES = JSON.stringify({
  packages: {
    foundation: { components: [] },
    button: { components: ['button', 'button-group'] },
    radio: { components: ['_radio'] },
  },
});

describe('check-foundation-imports', () => {
  test('lists the components every package but foundation owns', () => {
    expect(familyComponentNames(FAMILIES)).toEqual(new Set(['button', 'button-group', '_radio']));
  });

  test('fails a fixture foundation that imports a family, Cinder, or a path outside itself', async () => {
    await withTemporaryFileTree(
      {
        'families.json': FAMILIES,
        'foundation/src/utilities/uses-button.ts': "import '../components/button/button.svelte';\n",
        'foundation/src/utilities/uses-private.ts':
          "export { Radio } from '../components/_radio/radio.svelte';\n",
        'foundation/src/_internal/uses-cinder.svelte':
          '<script lang="ts">\n  import { Button } from \'@lostgradient/cinder\';\n</script>\n',
        'foundation/src/styles/uses-style.css': "@import '../../../core/src/styles/all.css';\n",
        // Foundation's own components, a bare dependency and a test are all allowed.
        'foundation/src/components/_internal/own.ts': 'export {};\n',
        'foundation/src/utilities/fine.ts':
          "import { DEV } from 'esm-env';\nimport '../components/_internal/own.ts';\n",
        'foundation/src/utilities/mounts-button.test.ts':
          "import '../components/button/button.svelte';\n",
      },
      async (root) => {
        const violations = await findFoundationImportViolations(
          join(root, 'foundation'),
          join(root, 'families.json'),
        );
        expect(violations.map(({ filePath, reason }) => [filePath, reason])).toEqual([
          ['src/_internal/uses-cinder.svelte', 'imports Cinder, which depends on foundation'],
          ['src/styles/uses-style.css', 'reaches outside the foundation workspace'],
          ['src/utilities/uses-button.ts', 'imports the button family'],
          ['src/utilities/uses-private.ts', 'imports the _radio family'],
        ]);
      },
    );
  });

  test('passes the foundation workspace on the tree', async () => {
    expect(await findFoundationImportViolations()).toEqual([]);
  });
});
