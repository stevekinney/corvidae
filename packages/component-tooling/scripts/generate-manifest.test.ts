/**
 * Tests for the manifest generator.
 *
 * Uses a synthetic 3-component metadata array (no real extractor) so these
 * tests pass even before the full annotation sweep completes.
 *
 * The primary gate: a manifest produced from valid metadata validates against
 * `manifest.schema.json`.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'bun:test';

import {
  buildManifest,
  enhancementArtifactPath,
  findDanglingAlternatives,
  formatDanglingAlternativeMessage,
  formatExtractionErrorMessage,
  joinManifestComponents,
} from './generate-manifest.ts';
import { discoverComponentEnhancements } from './lib/component-enhancements.ts';

// ---------------------------------------------------------------------------
// Schema loader helper
// ---------------------------------------------------------------------------

import { SYNTHETIC_COMPONENTS } from './manifest.test-support.ts';
describe('joining family manifests', () => {
  it('sorts family entries and rejects missing, duplicate and undeclared components', () => {
    const first = SYNTHETIC_COMPONENTS[0]!;
    const second = SYNTHETIC_COMPONENTS[1]!;
    const family = { ids: [first.id], components: [first] };
    expect(
      joinManifestComponents([family, { ids: [second.id], components: [second] }]).map(
        ({ id }) => id,
      ),
    ).toEqual([first.id, second.id].toSorted((left, right) => left.localeCompare(right)));
    expect(() => joinManifestComponents([family, family])).toThrow('Duplicate manifest component');
    expect(() => joinManifestComponents([{ ids: [first.id], components: [] }])).toThrow(
      'Missing manifest component',
    );
    expect(() => joinManifestComponents([{ ids: [], components: [first] }])).toThrow(
      'Undeclared manifest component',
    );
  });

  it('preserves the complete core manifest assembled from family output', async () => {
    const core = join(import.meta.dir, '../../../components/core');
    const direct = await buildManifest(core);
    const joined = await buildManifest(core, {
      joinFamilyManifests: true,
      metadataDirectory: join(core, '.metadata'),
    });
    expect(joined).toEqual(direct);
    expect(JSON.stringify(joined)).toBe(JSON.stringify(direct));
  });
});
describe('kebab-to-PascalCase derivation', () => {
  // Test the kebabToPascal logic indirectly through the synthetic data shape.
  // The generator derives exportName from id — verify the naming convention holds.

  it('single-word id maps to same-word PascalCase', () => {
    const component = SYNTHETIC_COMPONENTS.find((c) => c.id === 'button');
    expect(component?.exportName).toBe('Button');
  });

  it('multi-segment id maps to PascalCase by segment', () => {
    const component = SYNTHETIC_COMPONENTS.find((c) => c.id === 'json-viewer');
    expect(component?.exportName).toBe('JsonViewer');
  });
});

describe('buildManifest() error formatting', () => {
  // The "fail loudly" path is tested via the pure helper
  // `formatExtractionErrorMessage`. Mocking the extractor module would leak
  // across files in a single `bun test` run and break unrelated suites.

  it('formats a two-error list with the component ids and total count', () => {
    const message = formatExtractionErrorMessage([
      { componentId: 'button', reason: 'no @cinder header' },
      { componentId: 'modal', reason: 'missing @category tag' },
    ]);

    expect(message).toMatch(/Cannot build manifest/i);
    expect(message).toContain('button');
    expect(message).toContain('modal');
    expect(message).toContain('no @cinder header');
    expect(message).toContain('missing @category tag');
    expect(message).toMatch(/2 components/);
  });

  it('uses singular "component" for a single-error list', () => {
    const message = formatExtractionErrorMessage([
      { componentId: 'button', reason: 'no @cinder header' },
    ]);
    expect(message).toMatch(/1 component have/);
    expect(message).toMatch(/1 error total/);
  });

  it('truncates long lists to the first ten with a "… and N more" tail', () => {
    const errors = Array.from({ length: 14 }, (_, i) => ({
      componentId: `comp-${i}`,
      reason: 'no @cinder header',
    }));
    const message = formatExtractionErrorMessage(errors);
    expect(message).toContain('comp-0');
    expect(message).toContain('comp-9');
    expect(message).not.toContain('comp-10');
    expect(message).toMatch(/… and 4 more errors \(14 total\)/);
  });
});

describe('component-owned artifacts', () => {
  it('uses staged examples for cold generation and removal', async () => {
    const scratch = join(import.meta.dir, '../../../tmp/chef/cinder-d');
    mkdirSync(scratch, { recursive: true });
    const staged = mkdtempSync(join(scratch, 'manifest-'));
    const example = join(staged, 'button', 'examples.json');
    try {
      mkdirSync(join(staged, 'button'), { recursive: true });
      writeFileSync(example, '{}');
      const cold = await buildManifest(undefined, { metadataDirectory: staged });
      const button = cold.components.find((component) => component.id === 'button');
      expect(button?.hasExamples).toBe(true);
      expect(button?.artifacts.examples).toBe('.metadata/button/examples.json');

      rmSync(example);
      const removed = await buildManifest(undefined, { metadataDirectory: staged });
      const withoutExamples = removed.components.find((component) => component.id === 'button');
      expect(withoutExamples?.hasExamples).toBe(false);
      expect(withoutExamples?.artifacts).not.toHaveProperty('examples');
    } finally {
      rmSync(staged, { recursive: true, force: true });
    }
  });

  it('detects an enhancement for any component with an enhancement source file', () => {
    const componentsRoot = mkdtempSync(join(tmpdir(), 'cinder-manifest-enhancement-'));
    const enhancementPath = join(componentsRoot, 'second-editor/second-editor-enhancement.ts');
    mkdirSync(join(componentsRoot, 'second-editor'), { recursive: true });
    writeFileSync(enhancementPath, 'export function enhance() {}\n');

    try {
      expect(discoverComponentEnhancements([{ name: 'second-editor' }], componentsRoot)).toEqual([
        { name: 'second-editor', sourcePath: enhancementPath },
      ]);
      expect(enhancementArtifactPath('second-editor', componentsRoot)).toBe(
        '.metadata/second-editor/second-editor-enhancement.ts',
      );
      expect(discoverComponentEnhancements([{ name: 'missing-editor' }], componentsRoot)).toEqual(
        [],
      );
    } finally {
      rmSync(componentsRoot, { recursive: true, force: true });
    }
  });

  it('advertises JsonEditor’s lazy enhancement entry point', async () => {
    const manifest = await buildManifest();
    const jsonEditor = manifest.components.find((component) => component.id === 'json-editor');

    expect(jsonEditor?.artifacts.enhancement).toBe(
      '.metadata/json-editor/json-editor-enhancement.ts',
    );
  });
});

describe('findDanglingAlternatives — avoidWhen referential integrity', () => {
  it('returns nothing when every alternative resolves to a known component id', () => {
    const components = [
      {
        id: 'accordion',
        avoidWhen: [{ reason: 'Mutually exclusive views.', alternative: 'tabs' }],
      },
      { id: 'tabs', avoidWhen: [] },
    ];
    expect(findDanglingAlternatives(components)).toEqual([]);
  });

  it('flags an alternative that is not a known component id', () => {
    const components = [
      { id: 'accordion', avoidWhen: [{ reason: 'A reason.', alternative: 'does-not-exist' }] },
      { id: 'tabs', avoidWhen: [{ reason: 'Another reason.' }] },
    ];
    expect(findDanglingAlternatives(components)).toEqual([
      { componentId: 'accordion', alternative: 'does-not-exist' },
    ]);
  });

  it('accepts an alternative another Cinder package holds', () => {
    // A family workspace's `avoidWhen` names a component in core or a sibling family.
    const components = [
      { id: 'masonry', avoidWhen: [{ reason: 'A uniform grid.', alternative: 'grid-list' }] },
    ];
    expect(findDanglingAlternatives(components)).toEqual([
      { componentId: 'masonry', alternative: 'grid-list' },
    ]);
    expect(findDanglingAlternatives(components, ['grid-list'])).toEqual([]);
  });

  it('ignores entries with no alternative', () => {
    const components = [{ id: 'accordion', avoidWhen: [{ reason: 'Reason only.' }] }];
    expect(findDanglingAlternatives(components)).toEqual([]);
  });

  it('formats a readable failure message naming the component and bad id', () => {
    const message = formatDanglingAlternativeMessage([
      { componentId: 'accordion', alternative: 'does-not-exist' },
    ]);
    expect(message).toContain('accordion');
    expect(message).toContain('does-not-exist');
    expect(message).toContain('do not match any component id');
  });
});

describe('Loupe rule claims in the manifest', () => {
  it('carries a component’s rules on its entry, and no rules field on a component with none', async () => {
    const manifest = await buildManifest();
    const button = manifest.components.find((component) => component.id === 'button');
    expect(button?.rules?.map((claim) => claim.id)).toContain('UI-002');
    expect(button?.rules?.[0]).toMatchObject({ handling: 'default', test: expect.any(String) });
    const bare = manifest.components.filter((component) => component.rules === undefined);
    expect(bare.length).toBeGreaterThan(0);
    for (const component of bare) expect(component).not.toHaveProperty('rules');
  });

  it('carries the settable variables of a component on its entry, and none on one that lists none', async () => {
    const manifest = await buildManifest();
    const list = manifest.components.find((component) => component.id === 'data-list');
    expect(list?.settableVariables).toEqual([
      { name: '--cinder-data-list-inline-inset', description: expect.any(String) },
    ]);
    const bare = manifest.components.filter(
      (component) => component.settableVariables === undefined,
    );
    expect(bare.length).toBeGreaterThan(0);
    for (const component of bare) expect(component).not.toHaveProperty('settableVariables');
    // The variables artifact still lists what a stylesheet declares, and nothing more.
    expect(list?.artifacts.variables).toBe('.metadata/data-list/variables.json');
  });

  it('lists the claims of the workspaces core vendors apart from its components', async () => {
    const manifest = await buildManifest();
    const claim = manifest.rules?.find((entry) => entry.id === 'UI-206');
    expect(claim).toMatchObject({ handling: 'default', subject: expect.any(String) });
    // A claim no component owns is never on a component's entry.
    for (const component of manifest.components) {
      expect(component.rules?.some((entry) => 'subject' in entry) ?? false).toBe(false);
    }
  });

  it('carries no package claims for a package that has none and vendors nothing', async () => {
    const manifest = await buildManifest(join(import.meta.dir, '../../../components/terminal'));
    expect(manifest).not.toHaveProperty('rules');
  });
});

it('generates root imports and package-relative artifact paths for every component', async () => {
  const manifest = await buildManifest();
  expect(manifest.package).not.toHaveProperty('version');
  for (const component of manifest.components) {
    expect(component.import).toBe('@lostgradient/cinder');
    for (const path of Object.values(component.artifacts)) {
      // Derived files live in the metadata task's `.metadata/`; authored ones beside the component.
      expect(path.startsWith('.metadata/') || path.startsWith('src/components/')).toBe(true);
      if (path.startsWith('src/components/')) {
        expect(
          await Bun.file(join(import.meta.dir, '../../../components/core', path)).exists(),
        ).toBe(true);
      }
    }
  }
});
