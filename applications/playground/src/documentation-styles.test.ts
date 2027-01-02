import { describe, expect, test } from 'bun:test';

import { join } from 'node:path';

import { CINDER_COMPONENT_SOURCE, DOCUMENTATION_CINDER_COMPONENTS } from './component-sources.ts';
import {
  buildPlaygroundStylesheet,
  resetPlaygroundStylesheetBuilds,
  stagePlaygroundStylesheets,
} from './documentation-styles.ts';
import { REPOSITORY_ROOT } from './playground-paths.ts';

describe('documentation stylesheet', () => {
  test('publishes shared styles from candidate token bytes only after staging succeeds', async () => {
    const path = join(REPOSITORY_ROOT, 'components/tokens/src/styles/tokens-base.css');
    const publish = await stagePlaygroundStylesheets(
      new Map([[path, ':root { --cinder-probe: candidate; }']]),
    );
    try {
      publish();
      expect(await buildPlaygroundStylesheet('documentation')).toContain(
        '--cinder-probe:candidate',
      );
      for (const name of ['theme-builder', 'theme-preview'] as const) {
        expect(await buildPlaygroundStylesheet(name)).toContain('--cinder-probe:candidate');
      }
    } finally {
      resetPlaygroundStylesheetBuilds();
    }
  });
  test('bundles the shared documentation primitives into one stylesheet', async () => {
    const stylesheet = await buildPlaygroundStylesheet('documentation');

    expect(stylesheet).toContain('.cinder-button');
    expect(stylesheet).toContain('.cinder-table__body');
    expect(stylesheet).toContain('.cinder-accordion-item');
    expect(stylesheet).toContain('.cinder-json-token-key');
    // The sidebar's "Search components" palette.
    expect(stylesheet).toContain('.cinder-command-palette');
    expect(stylesheet).toContain('.cinder-command-item');
    expect(stylesheet).not.toContain('@import');
    // The host serves static CSS compressed. The cache-disabled transfer budget
    // is measured on those response bytes, not the decoded stylesheet size.
    expect(Bun.gzipSync(stylesheet).byteLength).toBeLessThan(100_000);
  });

  test.each(['documentation', 'landing'] as const)(
    'ships styled Cinder links in the %s frame',
    async (name) => {
      const stylesheet = await buildPlaygroundStylesheet(name);
      expect(stylesheet).toMatch(/\.cinder-link\{[^}]*color:var\(--cinder-accent-text\)/u);
    },
  );

  test('holds no styles of a component outside its list, so a new component never grows it', async () => {
    // A component the documentation chrome does not use, read from its own source so the test
    // names no hand-kept list of selectors.
    const sentinel = 'carousel';
    expect(DOCUMENTATION_CINDER_COMPONENTS as readonly string[]).not.toContain(sentinel);
    const source = await Bun.file(
      join(CINDER_COMPONENT_SOURCE.componentDirectory(sentinel), `${sentinel}.css`),
    ).text();
    const sentinelClass = /\.cinder-carousel__[a-z-]+/u.exec(source)?.[0];
    if (sentinelClass === undefined) throw new Error('carousel.css has no element selector');

    for (const name of ['documentation', 'landing'] as const) {
      expect(await buildPlaygroundStylesheet(name)).not.toContain(sentinelClass);
    }
  });

  test('is not lowered into vendor-prefixed duplicates of its selectors', async () => {
    for (const name of ['documentation', 'landing'] as const) {
      const stylesheet = await buildPlaygroundStylesheet(name);

      expect(stylesheet).not.toContain(':-webkit-any(');
      expect(stylesheet).not.toContain(':-moz-any(');
    }
  });
});

test('keeps the whole catalog in the preview and the editor controls in the builder', async () => {
  const stylesheet = await buildPlaygroundStylesheet('theme-builder');
  expect(stylesheet).toContain('.cinder-chip');
  expect(stylesheet).toContain('.cinder-color-picker');
  expect(stylesheet).not.toContain('@import');
  // Combobox can render Skeleton, which itself composes Table. Carousel is preview-only.
  expect(stylesheet).toContain('.cinder-skeleton');
  expect(stylesheet).not.toContain('.cinder-carousel__viewport');

  const preview = await buildPlaygroundStylesheet('theme-preview');
  expect(preview).toContain('.cinder-carousel__viewport');
  expect(preview).toContain('.cinder-color-picker');
  expect(preview).not.toContain('@import');
});

describe('landing stylesheet', () => {
  test('omits documentation-only component families', async () => {
    const stylesheet = await buildPlaygroundStylesheet('landing');

    expect(stylesheet).toContain('.cinder-button');
    expect(stylesheet).toContain('--cinder-code-block');
    // One of the controls the landing page shows; without its styles the card draws bare inputs.
    expect(stylesheet).toContain('.cinder-segmented-control');
    expect(stylesheet).toContain('.cinder-slider');
    expect(stylesheet).toContain('.cinder-toggle');
    expect(stylesheet).toContain('.cinder-command-palette');
    expect(stylesheet).toContain('.cinder-command-item');
    // A bare `--cinder-table` substring check would false-positive on the
    // unrelated `--cinder-table-of-contents-*` custom properties (global
    // :root tokens present in every stylesheet), which share the "table"
    // prefix but belong to a different component. `.cinder-table__body` is
    // Table's own class selector -- unambiguous, and the same selector the
    // sibling "documentation stylesheet" test above uses to confirm Table
    // styles ARE present there.
    expect(stylesheet).not.toContain('.cinder-table__body');
  });
});
