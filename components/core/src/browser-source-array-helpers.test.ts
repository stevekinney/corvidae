/**
 * Browser-facing Cinder source avoids the ES2023 array-copy helpers (`toSorted`, `toReversed`),
 * which the supported browsers do not all ship. The files span several Cinder workspaces, so each
 * is named below `src/` and found in whichever workspace holds it.
 */

import { describe, expect, test } from 'bun:test';

import { cinderSource } from '@lostgradient/component-tooling/test/cinder-source.test-support.ts';

const CINDER_SOURCES = [
  ['_internal', 'chart', 'chart-cartesian-model.ts'],
  ['_internal', 'chart', 'chart-cartesian-series.ts'],
  ['_internal', 'chart', 'chart-decimation-gaps.ts'],
  ['_internal', 'chart', 'chart-decimation.ts'],
  ['_internal', 'chart', 'chart-scale.ts'],
  ['_internal', 'tree-drag-controller.svelte.ts'],
  ['components', 'choice-grid', 'choice-grid.svelte'],
  ['components', 'data-grid', 'data-grid.svelte'],
  ['components', 'json-schema-editor', 'enum-editor.svelte'],
  ['components', 'pagination', 'pagination.svelte'],
  ['components', 'slider', 'slider.svelte'],
  ['components', 'spectrogram', 'spectrogram.svelte'],
  ['components', 'speed-dial', 'speed-dial.svelte'],
  ['components', 'table-of-contents', 'table-of-contents-active-heading.svelte.ts'],
  ['components', 'table', 'table.fixture.svelte'],
  ['components', 'virtual-list', '_internal', 'sticky-items.ts'],
  ['convention-structural-test-helpers.ts'],
] as const;

describe('browser-facing source', () => {
  test('avoids ES2023 array-copy helpers', async () => {
    const sourcePaths = [
      ...CINDER_SOURCES.map((segments) => cinderSource(...segments)),
      Bun.fileURLToPath(import.meta.resolve('@lostgradient/foundation/utilities/focus.ts')),
      Bun.fileURLToPath(
        import.meta.resolve('@lostgradient/foundation/utilities/use-history.svelte.ts'),
      ),
    ];

    for (const sourcePath of sourcePaths) {
      const source = await Bun.file(sourcePath).text();
      expect(source, sourcePath).not.toMatch(/\.(?:toSorted|toReversed)\s*\(/);
    }
  });
});
