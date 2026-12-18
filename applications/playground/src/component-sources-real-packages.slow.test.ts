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
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  CHAT_COMPONENT_NAMES,
  CHAT_COMPONENT_SOURCE,
  CINDER_COMPONENT_SOURCE,
  EDITOR_COMPONENT_NAMES,
  EDITOR_COMPONENT_SOURCE,
  TERMINAL_COMPONENT_NAMES,
  TERMINAL_COMPONENT_SOURCE,
  createPackageComponentSource,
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

describe('the real Terminal manifest', () => {
  it('lists every documented Terminal component', async () => {
    const manifest = (await Bun.file(TERMINAL_COMPONENT_SOURCE.manifestPath).json()) as {
      components: { id: string }[];
    };
    const ids = new Set(manifest.components.map((component) => component.id));
    expect(TERMINAL_COMPONENT_NAMES.filter((name) => !ids.has(name))).toEqual([]);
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
    const everySidecar = readdirSync(CINDER_COMPONENT_SOURCE.componentsRoot).filter((name) =>
      existsSync(join(CINDER_COMPONENT_SOURCE.componentsRoot, name, `${name}.css`)),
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

describe('a package page links the Cinder styles of every package component it renders', () => {
  it('links EmptyState on the chat-composer-popover page, which renders Chat', async () => {
    // The example imports Chat, and `chat.svelte` reaches EmptyState through Cinder's package
    // root. Neither the example nor the popover names it, so the page rendered it unstyled.
    const urls = documentationExampleStylesheetUrls(
      CHAT_COMPONENT_SOURCE,
      'chat-composer-popover',
      await discoverExamples('chat-composer-popover'),
    );
    expect(urls).toContain('/components/empty-state/empty-state.css');
  });

  it('links the Cinder sidecars of a package component only an example imports', () => {
    const packageRoot = mkdtempSync(join(tmpdir(), 'example-package-graph-'));
    const componentsRoot = join(packageRoot, 'src', 'lib', 'components');
    try {
      for (const name of ['host', 'guest'])
        mkdirSync(join(componentsRoot, name, 'examples'), { recursive: true });
      writeFileSync(join(componentsRoot, 'host', 'host.svelte'), '<p>host</p>\n');
      writeFileSync(
        join(componentsRoot, 'guest', 'guest.svelte'),
        `<script lang="ts">\n  import { EmptyState } from '@lostgradient/cinder';\n</script>\n`,
      );
      writeFileSync(
        join(componentsRoot, 'host', 'examples', 'basic.example.svelte'),
        `<script lang="ts">\n  import { Guest } from '@lostgradient/example';\n</script>\n`,
      );
      const source = createPackageComponentSource({
        id: 'example',
        packageName: '@lostgradient/example',
        packageRoot,
        componentNames: ['host', 'guest'],
        stylesheet: 'when-present',
      });

      expect(documentationExampleStylesheetUrls(source, 'host', ['basic'])).toContain(
        '/components/empty-state/empty-state.css',
      );
    } finally {
      rmSync(packageRoot, { recursive: true, force: true });
    }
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
