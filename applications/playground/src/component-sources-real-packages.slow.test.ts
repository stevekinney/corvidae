/**
 * The `component-sources.ts` cases that only the real Cinder, Chat and Editor packages can show
 * (COR-2086).
 *
 * `component-sources.test.ts` observes the same boundaries over synthetic sources. These cases pin
 * what needs the real tree: the real Chat and Editor manifests listing every documented component,
 * and the documentation-primitive exclusion, which reads the real Cinder primitive set. They run in
 * the slow lane.
 */

import { describe, expect, it } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import {
  CHAT_COMPONENT_NAMES,
  CHAT_COMPONENT_SOURCE,
  CINDER_COMPONENT_SOURCE,
  EDITOR_COMPONENT_NAMES,
  EDITOR_COMPONENT_SOURCE,
  documentationComponentStylesheetUrl,
  documentationExampleStylesheetUrls,
  type ComponentSource,
} from './component-sources.ts';
import { discoverExamples } from './discover.ts';

describe('real component manifest completeness', () => {
  async function manifestIds(source: ComponentSource): Promise<Set<string>> {
    const manifest = (await Bun.file(source.manifestPath).json()) as {
      components: { id: string }[];
    };
    return new Set(manifest.components.map((component) => component.id));
  }

  it('lists every documented Chat component in the Chat components.json', async () => {
    const ids = await manifestIds(CHAT_COMPONENT_SOURCE);
    expect(CHAT_COMPONENT_NAMES.filter((name) => !ids.has(name))).toEqual([]);
  });

  it('lists every documented Editor component in the Editor components.json', async () => {
    const ids = await manifestIds(EDITOR_COMPONENT_SOURCE);
    expect(EDITOR_COMPONENT_NAMES.filter((name) => !ids.has(name))).toEqual([]);
  });
});

describe('documentationComponentStylesheetUrl over the real Cinder', () => {
  it('does not add a second stylesheet for documentation primitives', () => {
    expect(documentationComponentStylesheetUrl(CINDER_COMPONENT_SOURCE, 'button')).toBeNull();
  });

  it('loads only the documented Cinder component outside the shared stylesheet', () => {
    expect(documentationComponentStylesheetUrl(CINDER_COMPONENT_SOURCE, 'dropdown')).toBe(
      '/components/dropdown/dropdown.css',
    );
  });

  it('does not link a headless Cinder component to a nonexistent stylesheet', () => {
    expect(
      documentationComponentStylesheetUrl(CINDER_COMPONENT_SOURCE, 'click-away-listener'),
    ).toBeNull();
  });
});

describe('a Cinder page links only its own dependency closure', () => {
  it('links the sidecars of the button page, never the full component list', async () => {
    const urls = documentationExampleStylesheetUrls(
      CINDER_COMPONENT_SOURCE,
      'button',
      await discoverExamples('button'),
    );

    // Every sidecar stylesheet the source tree holds, as the regression would load them all.
    const everySidecar = CINDER_COMPONENT_SOURCE.componentRoots().flatMap((root) =>
      readdirSync(root).filter((name) => existsSync(join(root, name, `${name}.css`))),
    );

    expect(everySidecar.length).toBeGreaterThan(urls.length);
    expect(urls).not.toContain('/components/carousel/carousel.css');
    // The page links each sidecar once, and only sidecars of components that exist.
    expect(new Set(urls).size).toBe(urls.length);
    for (const url of urls) {
      const name = /^\/components\/([^/]+)\/\1\.css$/u.exec(url)?.[1];
      expect(everySidecar).toContain(name as string);
    }
  });
});
