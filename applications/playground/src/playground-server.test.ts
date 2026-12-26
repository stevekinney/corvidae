/**
 * Unit tests for `playground-server.ts` route handlers.
 *
 * Uses handleRequest directly (no live server) for route-level coverage, including the `/events`
 * stream and the records `triggerReload` writes to it.
 *
 * The server runs over the three synthetic component sources of
 * `synthetic-component-sources.test-support.ts` (COR-2086), so these cases observe the routing,
 * discovery, documentation, example and fixture boundaries the same way whichever packages the
 * playground documents. What only the real packages, their stylesheets and their inventory can
 * show is in `playground-server-real-assets.slow.test.ts`.
 *
 * PRECONDITION: none beyond `bun install`. The route tests build the Velveteen generation from
 * workspace sources.
 */

import { afterAll, afterEach, describe, expect, it } from 'bun:test';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { resolveFixtureFilePath } from '@lostgradient/testing';
import { dataMediaType } from '@lostgradient/velveteen/server';
import {
  createBuildGcCoordinator,
  createSettledBuildCollector,
  formatBuildLogs,
} from './build-artifacts-shared.ts';
import type { ComponentDocumentationPayload } from './component-documentation-types.ts';
import { examplePath } from './component-sources.ts';
import { discoverComponentDefinitions } from './discover.ts';
import { classifyPlaygroundSrcChange } from './file-watcher.ts';
import { loadFixtureFile } from './fixture-loader.ts';
import {
  createSharedDisposer,
  handleRequest,
  PORT,
  readComponentDefinitions,
} from './playground-server.ts';
import { advertiseLiveReload, triggerReload } from './sse-broadcast.ts';
import {
  SYNTHETIC_COMPONENT_NAMES,
  useSyntheticSources,
  withSourceFiles,
} from './synthetic-component-sources.test-support.ts';
import type { ComponentManifest } from './types.ts';

describe('createBuildGcCoordinator', () => {
  it('defers forced GC until every compiler graph has settled', async () => {
    const calls: boolean[] = [];
    const coordinator = createBuildGcCoordinator((force) => calls.push(force));
    let finishBuild!: () => void;
    const build = coordinator.build(
      () =>
        new Promise<string>((resolve) => {
          finishBuild = () => resolve('done');
        }),
    );

    coordinator.collectGarbage(true);
    expect(calls).toEqual([]);
    finishBuild();
    expect(await build).toBe('done');
    expect(calls).toEqual([true]);
  });
});

describe('createSettledBuildCollector', () => {
  it('collects after the interval only when every concurrent build has settled', () => {
    const collectionStates: number[] = [];
    let activeBuilds = 0;
    const startBuild = createSettledBuildCollector(2, () => collectionStates.push(activeBuilds));

    const settleFirst = startBuild();
    activeBuilds += 1;
    const settleSecond = startBuild();
    activeBuilds += 1;

    activeBuilds -= 1;
    settleFirst();
    expect(collectionStates).toEqual([]);

    activeBuilds -= 1;
    settleSecond();
    expect(collectionStates).toEqual([0]);

    settleSecond();
    expect(collectionStates).toEqual([0]);
  });
});

/** A component of each synthetic source, and an example the first of them carries. */
const FIXTURE_COMPONENT = 'alpha';
const FIXTURE_SCENARIO = 'basic';
const FAMILY_COMPONENT = 'family-thing';
const CHAT_COMPONENT = 'gamma';
const EDITOR_COMPONENT = 'delta';
const EDITOR_COMPONENT_WITHOUT_SIDECAR = 'epsilon';

const { synthetic, restore: restoreSources } = await useSyntheticSources();
afterAll(() => restoreSources());

const fixturePath = examplePath(synthetic.cinder, FIXTURE_COMPONENT, FIXTURE_SCENARIO);
if (!(await Bun.file(fixturePath).exists())) {
  throw new Error(`[server.test] Required synthetic example missing: ${fixturePath}`);
}

/*
 * Warm the prepared component manifests through the same route the manifest tests exercise.
 */
const manifestWarmup = await handleRequest(req('/api/manifest'));
if (!manifestWarmup.ok) {
  throw new Error(`[server.test] manifest warmup returned ${manifestWarmup.status}`);
}

/** The HTML of a page the playground serves. */
async function pageHtml(path: string): Promise<string> {
  const response = await handleRequest(req(path));
  return response.text();
}

function req(path: string, options?: RequestInit): Request {
  return new Request(`http://localhost:${PORT}${path}`, options);
}

async function fixtureContentHash(componentName: string): Promise<string> {
  const fixtureFile = await loadFixtureFile(
    resolveFixtureFilePath(componentName, synthetic.cinder.componentsRoot),
  );
  if (fixtureFile === null) throw new Error(`Fixture file for ${componentName} is missing`);
  return fixtureFile.contentHash;
}

describe('shared disposer', () => {
  it('returns the same shutdown promise to concurrent callers', async () => {
    let disposeCalls = 0;
    let finishDispose = (): void => {
      throw new Error('Dispose promise was not created');
    };
    const dispose = createSharedDisposer(() => {
      disposeCalls += 1;
      return new Promise<void>((resolve) => {
        finishDispose = resolve;
      });
    });

    const firstDispose = dispose();
    const secondDispose = dispose();

    expect(secondDispose).toBe(firstDispose);
    expect(disposeCalls).toBe(1);
    finishDispose();
    await Promise.all([firstDispose, secondDispose]);

    expect(dispose()).toBe(firstDispose);
    expect(disposeCalls).toBe(1);
  });
});

describe('/ping', () => {
  it('returns 200 pong', async () => {
    const response = await handleRequest(req('/ping'));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('pong');
  });
});

describe('/ready', () => {
  it('returns 200 ready after the warm bundle cache has settled', async () => {
    const response = await handleRequest(req('/ready'));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/plain');
    expect(await response.text()).toBe('ready');
  });
});

describe('/ and the live-reload stream', () => {
  afterEach(() => advertiseLiveReload(false));

  it('points a component page at /events while the dev server watches its sources', async () => {
    advertiseLiveReload(true);

    const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}`));
    const html = await response.text();

    expect(html).toMatch(/<meta name="cinder-live-reload" content="\/events"/);
  });

  it('leaves a component page without it when nothing is watching, as in the static export', async () => {
    advertiseLiveReload(false);

    const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}`));
    const html = await response.text();

    expect(html).not.toContain('cinder-live-reload');
  });

  it('points the landing page at /events while the dev server watches its sources', async () => {
    advertiseLiveReload(true);

    const response = await handleRequest(req('/'));
    const html = await response.text();

    expect(html).toMatch(/<meta name="cinder-live-reload" content="\/events"/);
  });

  it('leaves the landing page without it when nothing is watching, as in the static export', async () => {
    advertiseLiveReload(false);

    const response = await handleRequest(req('/'));
    const html = await response.text();

    expect(html).not.toContain('cinder-live-reload');
  });
});

describe('/', () => {
  it('returns the landing page with its categorized sidebar and a preview of each look', async () => {
    const response = await handleRequest(req('/'));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toStartWith('text/html');
    const html = await response.text();
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('id="shell-root"');
    expect(html).toContain('id="velveteen-data"');
    expect(html).toContain('data-velveteen-start');
    expect(html).toContain('Components for product interfaces');
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(html).toContain('dx-nav__heading');
    expect(html).toContain('data-look="lost-gradient"');
    expect(html).toContain('href="/guide"');
    expect(html).toContain('href="/mcp-server"');
    expect(html).not.toContain('http-equiv="refresh"');
  });
});

describe('/guide', () => {
  it('returns the README in the documentation frame under one heading', async () => {
    const response = await handleRequest(req('/guide'));
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<title>Guide');
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(html).toContain('href="https://github.com/stevekinney/cinder/blob/main/docs/tokens.md"');
    expect(html).toContain('dx-nav__heading');
  });
});

describe('/mcp-server', () => {
  it('returns the setup page under one heading, with a copy button on every sample', async () => {
    const response = await handleRequest(req('/mcp-server'));
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<title>MCP server');
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    const samples = html.match(/data-readme-code-block/g) ?? [];
    expect(samples.length).toBeGreaterThan(0);
    expect(html.match(/aria-label="Copy code"/g)).toHaveLength(samples.length);
  });

  it('is linked from the navigation, which marks it current on this page only', async () => {
    const linkOn = async (path: string) => {
      const response = await handleRequest(req(path));
      const html = await response.text();
      return html.match(/<a\b[^>]*dx-nav__action[^>]*href="\/mcp-server"[^>]*>/)?.[0];
    };
    expect(await linkOn('/mcp-server')).toContain('aria-current="page"');
    const onGuide = await linkOn('/guide');
    expect(onGuide).toBeDefined();
    expect(onGuide).not.toContain('aria-current');
  });
});

describe('/typography', () => {
  it('returns the type roles and the article under one heading, linked from the guide', async () => {
    const response = await handleRequest(req('/typography'));
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<title>Typography');
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(html).toContain('Application roles');
    expect(html).toContain('<article');
    const guide = await handleRequest(req('/guide'));
    expect(await guide.text()).toContain('href="/typography"');
  });
});

describe('/article', () => {
  it('returns one article under one heading, linked from the guide', async () => {
    const response = await handleRequest(req('/article'));
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<title>Article');
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(html).toContain('class="cinder-article');
    const guide = await handleRequest(req('/guide'));
    expect(await guide.text()).toContain('href="/article"');
  });
});

describe('/fonts/schibsted-grotesk.woff2', () => {
  it('serves the typeface the wordmark and titles use', async () => {
    const response = await handleRequest(req('/fonts/schibsted-grotesk.woff2'));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('font/woff2');
    const bytes = await response.bytes();
    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe('wOF2');
  });
});

describe('/c/:name (legacy route)', () => {
  /*
   * `/c/<name>` used to render a SECOND, condensed documentation page — a hero,
   * a 360px iframe preview, an abbreviated readme, and a link labelled "Open
   * interactive documentation" pointing at `/page/<name>`, the page it was
   * duplicating. There is now exactly one documentation page per component.
   *
   * The route is kept as a permanent redirect so existing links and bookmarks
   * survive.
   */

  it('permanently redirects to the canonical documentation page', async () => {
    const response = await handleRequest(req(`/c/${FIXTURE_COMPONENT}`));

    expect(response.status).toBe(301);
    expect(response.headers.get('Location')).toBe(`/page/${FIXTURE_COMPONENT}`);
  });

  it('redirects a component of every synthetic source', async () => {
    for (const name of SYNTHETIC_COMPONENT_NAMES) {
      const response = await handleRequest(req(`/c/${name}`));
      expect({ name, status: response.status }).toEqual({ name, status: 301 });
    }
  });

  it('preserves the query string across the redirect', async () => {
    const response = await handleRequest(req(`/c/${FIXTURE_COMPONENT}?theme=dark`));

    expect(response.headers.get('Location')).toBe(`/page/${FIXTURE_COMPONENT}?theme=dark`);
  });

  it('does not render a second documentation surface', async () => {
    const response = await handleRequest(req(`/c/${FIXTURE_COMPONENT}`));
    const body = await response.text();

    expect(body).not.toContain('data-canonical-documentation');
    expect(body).not.toContain('Open interactive documentation');
  });

  it('returns 404 for an unknown component', async () => {
    const response = await handleRequest(req('/c/does-not-exist'));
    expect(response.status).toBe(404);
  });

  it('returns 404 for segments with uppercase (not in safe-segment pattern)', async () => {
    const response = await handleRequest(req('/c/Alpha'));
    expect(response.status).toBe(404);
  });

  it('returns 404 for segments starting with a hyphen', async () => {
    const response = await handleRequest(req('/c/-bad'));
    expect(response.status).toBe(404);
  });
});

describe('canonical page navigation', () => {
  it('renders the sidebar inside the documentation page itself', async () => {
    const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}`));
    const html = await response.text();

    /*
     * One hydration root: the nav is part of THIS page's tree, not a separate
     * shell bundle needing its own coordination.
     *
     * It is built from bare elements rather than cinder's SideNavigation on
     * purpose — importing those into a per-component page dragged the whole
     * component barrel (and a second Svelte runtime) into every page bundle.
     */
    // Svelte appends a scoped class, so match the token rather than the whole
    // attribute value.
    expect(html).toMatch(/<nav[^>]*class="dx-nav[^"]*"/);
    expect(html).toContain('aria-label="Components"');
    expect(html).toContain('velveteen-data');
  });

  it('lists a component of every synthetic source in the sidebar', async () => {
    const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}`));
    const html = await response.text();

    for (const name of [FIXTURE_COMPONENT, FAMILY_COMPONENT, CHAT_COMPONENT, EDITOR_COMPONENT]) {
      expect(html).toContain(`href="/page/${name}"`);
    }
  });

  it('points every navigation link at the canonical route', async () => {
    const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}`));
    const html = await response.text();

    expect(html).toMatch(/href="\/page\/[a-z]/);
    // No link should still aim at the redirecting legacy route.
    expect(html).not.toContain('href="/c/');
  });

  it('omits the sidebar from the snapshot and preview surfaces', async () => {
    for (const query of ['?snapshot=1', '?preview=1']) {
      const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}${query}`));
      const html = await response.text();
      // Assert the class the canonical page's nav ACTUALLY uses. Checking the
      // shell's old `cinder-side-navigation` would pass even if the nav leaked
      // onto these surfaces.
      expect(html).not.toMatch(/<nav[^>]+aria-label="Components"/);
      expect(html).toContain('id="app"');
    }
  });
});

describe('/example-src/:name/:scenario', () => {
  it('returns 200 text/plain for a known example', async () => {
    const response = await handleRequest(
      req(`/example-src/${FIXTURE_COMPONENT}/${FIXTURE_SCENARIO}`),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/plain');
    const source = await response.text();
    expect(source).toContain('Alpha');
  });

  it('serves an example of every synthetic source from the package that owns it', async () => {
    for (const name of [FAMILY_COMPONENT, CHAT_COMPONENT, EDITOR_COMPONENT]) {
      const response = await handleRequest(req(`/example-src/${name}/basic`));
      expect({ name, status: response.status }).toEqual({ name, status: 200 });
    }
  });

  it('returns 404 for a nonexistent example', async () => {
    const response = await handleRequest(req(`/example-src/${FIXTURE_COMPONENT}/nonexistent`));
    expect(response.status).toBe(404);
  });

  it('returns 404 for segments with uppercase (blocked by isSafeSegment)', async () => {
    const response = await handleRequest(req(`/example-src/Alpha/${FIXTURE_SCENARIO}`));
    expect(response.status).toBe(404);
  });
});

describe('/events (SSE)', () => {
  it('returns 200 with text/event-stream and sends initial handshake', async () => {
    const response = await handleRequest(req('/events'));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/event-stream');
    // Consume and verify the initial handshake comment.
    const reader = response.body!.getReader();
    const { value } = await reader.read();
    // The stream enqueues strings; Bun may deliver them as string or Uint8Array.
    const text = value instanceof Uint8Array ? new TextDecoder().decode(value) : String(value);
    expect(text).toContain(': connected');
    reader.cancel();
  });
});

describe('triggerReload', () => {
  it('does not throw when no clients are connected', () => {
    expect(() => triggerReload()).not.toThrow();
  });

  it('removes dead controllers from sseClients without throwing', async () => {
    const response = await handleRequest(req('/events'));
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    expect(() => triggerReload()).not.toThrow();
  });

  // The shell SPA's EventSource listener branches on the event-type line of
  // the SSE record. If the wire format ever drifts (typo, casing, missing
  // newlines), live-reload silently breaks. These tests pin the format.
  it("emits the literal 'event: reload' line for the default event type", async () => {
    const response = await handleRequest(req('/events'));
    const reader = response.body!.getReader();
    await reader.read(); // consume handshake comment

    triggerReload();

    const { value } = await reader.read();
    const text = value instanceof Uint8Array ? new TextDecoder().decode(value) : String(value);
    expect(text).toContain('event: reload');
    expect(text).toContain('data: {}');
    await reader.cancel();
  });

  it("emits 'event: shell-reload' when called with shell-reload", async () => {
    const response = await handleRequest(req('/events'));
    const reader = response.body!.getReader();
    await reader.read();

    triggerReload('shell-reload');

    const { value } = await reader.read();
    const text = value instanceof Uint8Array ? new TextDecoder().decode(value) : String(value);
    expect(text).toContain('event: shell-reload');
    expect(text).toContain('data: {}');
    await reader.cancel();
  });

  it('does not throw when shell-reload is dispatched with no connected clients', () => {
    expect(() => triggerReload('shell-reload')).not.toThrow();
  });
});

describe('classifyPlaygroundSrcChange', () => {
  it('excludes mock and fixture Svelte files that only support their sibling test', () => {
    expect(classifyPlaygroundSrcChange('component-page-button-mock.svelte')).toBeNull();
    expect(classifyPlaygroundSrcChange('component-page-mount-fixture.svelte')).toBeNull();
  });

  it('still classifies an ordinary production .svelte file as a components-scope change', () => {
    expect(classifyPlaygroundSrcChange('component-page.svelte')).toEqual({ kind: 'components' });
  });

  it('classifies shell-app/ paths and render-shell.ts as shell-scope changes', () => {
    expect(classifyPlaygroundSrcChange('shell-app/shell.svelte')).toEqual({ kind: 'shell' });
    expect(classifyPlaygroundSrcChange('render-shell.ts')).toEqual({ kind: 'shell' });
  });

  it('excludes dotfiles, temp files, and test files', () => {
    expect(classifyPlaygroundSrcChange('.DS_Store')).toBeNull();
    expect(classifyPlaygroundSrcChange('.tmp-abc123')).toBeNull();
    expect(classifyPlaygroundSrcChange('discover.test.ts')).toBeNull();
  });

  // `fs.watch` reports nested paths with backslashes on Windows.
  it('applies every exclusion to a path a Windows watcher reports with backslashes', () => {
    expect(classifyPlaygroundSrcChange('.tmp-abc123\\entry.ts')).toBeNull();
    expect(classifyPlaygroundSrcChange('shell-app\\shell.svelte')).toEqual({ kind: 'shell' });
    expect(classifyPlaygroundSrcChange('component-page.svelte')).toEqual({ kind: 'components' });
  });
});

describe('unknown routes', () => {
  it('returns 404 for arbitrary paths', async () => {
    const response = await handleRequest(req('/not-a-real-path'));
    expect(response.status).toBe(404);
  });
});

describe('isSafeSegment (via route behavior)', () => {
  it('rejects segments with uppercase letters', async () => {
    const r1 = await handleRequest(req('/c/Alpha'));
    expect(r1.status).toBe(404);
    const r2 = await handleRequest(req('/_assets/Alpha.js'));
    expect(r2.status).toBe(404);
  });

  it('rejects segments containing special characters', async () => {
    const response = await handleRequest(req('/c/bad%20name'));
    expect(response.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// /page/:name — component page (iframe content) + snapshot mode
// ---------------------------------------------------------------------------

describe('/page/:name', () => {
  it('returns 200 HTML for a known component', async () => {
    const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}`));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toStartWith('text/html');
    const html = await response.text();
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('id="app"');
  });

  it('groups the sidebar by category and marks the current component', async () => {
    const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}`));
    const html = await response.text();
    expect(html).toMatch(/<span class="dx-nav__heading[^>]*>[A-Z]/);
    expect(html).toMatch(
      new RegExp(`<a[^>]*href="/page/${FIXTURE_COMPONENT}"[^>]*aria-current="page"`),
    );
  });

  it('returns 200 HTML for a component of every synthetic source', async () => {
    for (const name of SYNTHETIC_COMPONENT_NAMES) {
      const response = await handleRequest(req(`/page/${name}?snapshot=1`));
      expect({ name, status: response.status }).toEqual({ name, status: 200 });
    }
  });

  it('includes the initial document payload and serves page data for navigation', async () => {
    const url = `/page/${FIXTURE_COMPONENT}`;
    const html = await handleRequest(req(url));
    expect(await html.text()).toContain('id="velveteen-data"');

    const response = await handleRequest(req(url, { headers: { accept: dataMediaType } }));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toStartWith(dataMediaType);
    expect(await response.text()).toContain('examples');
  });

  it('returns 404 for an unknown component', async () => {
    const response = await handleRequest(req('/page/does-not-exist'));
    expect(response.status).toBe(404);
  });

  it('returns 404 for a segment that fails isSafeSegment', async () => {
    const response = await handleRequest(req('/page/Alpha'));
    expect(response.status).toBe(404);
  });

  it('does NOT include data-snapshot-mode on <html> without ?snapshot=1', async () => {
    const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}`));
    const html = await response.text();
    expect(html).not.toContain('data-snapshot-mode');
  });

  it('injects the snapshot-mode <style> tag with ?snapshot=1', async () => {
    const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}?snapshot=1`));
    const html = await response.text();
    expect(html).toContain('id="cinder-snapshot-mode"');
    expect(html).toContain('animation-duration: 0s');
    expect(html).toContain('caret-color: transparent');
  });

  it('does NOT inject the snapshot-mode <style> tag without ?snapshot=1', async () => {
    const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}`));
    const html = await response.text();
    expect(html).not.toContain('id="cinder-snapshot-mode"');
    expect(html).not.toContain('caret-color: transparent');
  });

  it('does not activate snapshot mode for snapshot=true (strict equality)', async () => {
    const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}?snapshot=true`));
    const html = await response.text();
    expect(html).not.toContain('data-snapshot-mode');
  });

  it('does not activate snapshot mode for snapshot=yes', async () => {
    const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}?snapshot=yes`));
    const html = await response.text();
    expect(html).not.toContain('data-snapshot-mode');
  });

  it('loads scoped documentation CSS plus only a non-shared component stylesheet', async () => {
    const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}`));
    const html = await response.text();
    expect(html).toContain('href="/playground-styles/documentation.css"');
    expect(html).not.toContain('href="/styles/all.css"');
    expect(html).not.toContain('href="/styles/index.css"');
  });

  it('links the sidecar of a core component and of a family component from where it lives', async () => {
    const core = await pageHtml(`/page/${FIXTURE_COMPONENT}`);
    expect(core).toContain('href="/components/alpha/alpha.css"');

    const family = await pageHtml(`/page/${FAMILY_COMPONENT}`);
    expect(family).toContain('href="/components/family-thing/family-thing.css"');
  });

  it('links a package source its own sidecar route, and only where one exists', async () => {
    const chat = await pageHtml(`/page/${CHAT_COMPONENT}`);
    expect(chat).toContain(
      `href="/package-components/chat/${CHAT_COMPONENT}/${CHAT_COMPONENT}.css"`,
    );

    const editor = await pageHtml(`/page/${EDITOR_COMPONENT}`);
    expect(editor).toContain(
      `href="/package-components/editor/${EDITOR_COMPONENT}/${EDITOR_COMPONENT}.css"`,
    );

    const editorWithoutSidecar = await pageHtml(`/page/${EDITOR_COMPONENT_WITHOUT_SIDECAR}`);
    expect(editorWithoutSidecar).not.toContain(
      `/package-components/editor/${EDITOR_COMPONENT_WITHOUT_SIDECAR}/`,
    );
  });

  it('serves a package source stylesheet from the package route', async () => {
    const stylesheet = await handleRequest(
      req(`/package-components/chat/${CHAT_COMPONENT}/${CHAT_COMPONENT}.css`),
    );
    expect(stylesheet.status).toBe(200);
    expect(stylesheet.headers.get('Content-Type')).toBe('text/css');
    expect(await stylesheet.text()).toContain(`.cinder-${CHAT_COMPONENT}`);
  });

  it('keeps the no-fixture route on the examples page path', async () => {
    const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}`));
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('velveteen-data');
    expect(html).toContain('data-velveteen-start');
    expect(html).not.toContain('/fixture-bundle/');
  });

  it('server-renders highlighted README code and the featured overview example', async () => {
    const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}`));
    expect(response.status).toBe(200);
    const html = await response.text();

    expect(html).toContain('data-readme-code-block');
    expect(html).toContain('<pre class="shiki');
    expect(html).toContain('id="overview-mount-basic"');
    expect(html).toContain('data-overview-preview-rendered');
    expect(html).toContain('data-synthetic-component="alpha"');
    expect(html).not.toContain('id="overview-mount-basic"></div>');
    expect(html).not.toContain('__CINDER_OVERVIEW_EXAMPLE_HTML__');
  });

  it('renders a direct JSON fixture route through the fixture bundle family', async () => {
    const hash = await fixtureContentHash(FIXTURE_COMPONENT);
    const response = await handleRequest(
      req(`/page/${FIXTURE_COMPONENT}?fixture=disabled&fixtureContentHash=${hash}&snapshot=1`),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('data-snapshot-mode');
    const scriptMatch = html.match(
      /src="([^"]*\/fixture-bundle\/fixture-alpha-disabled-[^"]+\.js)"/,
    );
    expect(scriptMatch).not.toBeNull();
    expect(scriptMatch![1]).toContain(`fixture-alpha-disabled-${hash}-`);

    const bundleResponse = await handleRequest(req(scriptMatch![1]!));
    expect(bundleResponse.status).toBe(200);
    const bundle = await bundleResponse.text();
    expect(bundle).toContain('Disabled value');
  });

  it('renders a host fixture route through the fixture bundle family', async () => {
    const hash = await fixtureContentHash('beta');
    const response = await handleRequest(
      req(`/page/beta?fixture=overview&fixtureContentHash=${hash}`),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    const scriptMatch = html.match(
      /src="([^"]*\/fixture-bundle\/fixture-beta-overview-[^"]+\.js)"/,
    );
    expect(scriptMatch).not.toBeNull();

    const bundleResponse = await handleRequest(req(scriptMatch![1]!));
    expect(bundleResponse.status).toBe(200);
    const bundle = await bundleResponse.text();
    expect(bundle).toContain('Project sections');
  });

  it('returns 404 for a missing fixture name', async () => {
    const hash = await fixtureContentHash(FIXTURE_COMPONENT);
    const response = await handleRequest(
      req(`/page/${FIXTURE_COMPONENT}?fixture=does-not-exist&fixtureContentHash=${hash}`),
    );
    expect(response.status).toBe(404);
  });

  it('returns 400 when a fixture route omits fixtureContentHash', async () => {
    const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}?fixture=disabled`));
    expect(response.status).toBe(400);
  });

  it('returns 400 when fixtureContentHash is malformed', async () => {
    const response = await handleRequest(
      req(`/page/${FIXTURE_COMPONENT}?fixture=disabled&fixtureContentHash=stale-hash`),
    );
    expect(response.status).toBe(400);
  });

  it('returns 409 when fixtureContentHash does not match the fixture file', async () => {
    const response = await handleRequest(
      req(`/page/${FIXTURE_COMPONENT}?fixture=disabled&fixtureContentHash=${'0'.repeat(64)}`),
    );
    expect(response.status).toBe(409);
  });

  it('returns 500 for a malformed fixture file', async () => {
    const malformedFixturePath = join(
      synthetic.chat.componentDirectory(CHAT_COMPONENT),
      `${CHAT_COMPONENT}-fixtures.ts`,
    );
    await writeFile(
      malformedFixturePath,
      "export default [{ name: 'bad', props: { onclick: () => undefined } }];\n",
    );
    try {
      const response = await handleRequest(
        req(`/page/${CHAT_COMPONENT}?fixture=bad&fixtureContentHash=${'a'.repeat(64)}`),
      );
      expect(response.status).toBe(500);
      expect(await response.text()).toContain('Invalid fixture file');
    } finally {
      await rm(malformedFixturePath, { force: true });
    }
  });

  it('serves all chunks referenced by concurrent fixture route requests', async () => {
    const hash = await fixtureContentHash('beta');
    const path = `/page/beta?fixture=overview&fixtureContentHash=${hash}`;
    const [first, second] = await Promise.all([handleRequest(req(path)), handleRequest(req(path))]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const html = await first.text();
    const scriptMatch = html.match(
      /src="([^"]*\/fixture-bundle\/fixture-beta-overview-[^"]+\.js)"/,
    );
    expect(scriptMatch).not.toBeNull();

    const entryResponse = await handleRequest(req(scriptMatch![1]!));
    expect(entryResponse.status).toBe(200);
    const entry = await entryResponse.text();
    const chunkUrls = Array.from(
      entry.matchAll(/\/fixture-bundle\/[A-Za-z0-9_-]+-[a-z0-9]{8,}\.js/g),
      (match) => match[0],
    );
    for (const chunkUrl of new Set(chunkUrls)) {
      const chunkResponse = await handleRequest(req(chunkUrl));
      expect(chunkResponse.status).toBe(200);
      expect(chunkResponse.headers.get('Content-Type')).toBe('application/javascript');
    }
  });
});

describe('/api/manifest', () => {
  it('returns 200 application/json', async () => {
    const response = await handleRequest(req('/api/manifest'));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/json');
  });

  it('lists every component of every synthetic source, sorted', async () => {
    const response = await handleRequest(req('/api/manifest'));
    const manifests = (await response.json()) as ComponentManifest[];
    expect(manifests.map((entry) => entry.kebabName)).toEqual(SYNTHETIC_COMPONENT_NAMES);
  });

  it('each entry has name, kebabName, file, importPath, and props array', async () => {
    const response = await handleRequest(req('/api/manifest'));
    const manifests = (await response.json()) as ComponentManifest[];
    for (const entry of manifests) {
      expect(typeof entry.name).toBe('string');
      expect(typeof entry.kebabName).toBe('string');
      expect(typeof entry.file).toBe('string');
      expect(typeof entry.importPath).toBe('string');
      expect(Array.isArray(entry.props)).toBe(true);
    }
  });

  it('keeps every component when the standalone filter has no compose-only leaf to drop', async () => {
    const response = await handleRequest(req('/api/manifest?standalone=1'));
    const manifests = (await response.json()) as ComponentManifest[];
    expect(manifests.map((entry) => entry.kebabName)).toEqual(SYNTHETIC_COMPONENT_NAMES);
  });
});

describe('/api/manifest/:name', () => {
  it('returns 200 for a known component', async () => {
    const response = await handleRequest(req(`/api/manifest/${FIXTURE_COMPONENT}`));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/json');
  });

  it('returns parsed JSON with name=Alpha and kebabName=alpha', async () => {
    const response = await handleRequest(req(`/api/manifest/${FIXTURE_COMPONENT}`));
    const result = (await response.json()) as ComponentManifest;
    expect(result.name).toBe('Alpha');
    expect(result.kebabName).toBe(FIXTURE_COMPONENT);
  });

  it('returns 404 for an unknown component', async () => {
    const response = await handleRequest(req('/api/manifest/does-not-exist'));
    expect(response.status).toBe(404);
  });

  it('returns 404 for segments with uppercase (isSafeSegment blocked)', async () => {
    const response = await handleRequest(req('/api/manifest/Alpha'));
    expect(response.status).toBe(404);
  });

  it("uses each package source's own import path", async () => {
    const paths: Record<string, string> = {};
    for (const name of [FIXTURE_COMPONENT, FAMILY_COMPONENT, CHAT_COMPONENT, EDITOR_COMPONENT]) {
      const response = await handleRequest(req(`/api/manifest/${name}`));
      expect({ name, status: response.status }).toEqual({ name, status: 200 });
      paths[name] = ((await response.json()) as ComponentManifest).importPath;
    }
    expect(paths).toEqual({
      alpha: synthetic.cinder.importPath('alpha'),
      'family-thing': synthetic.cinder.importPath('family-thing'),
      gamma: synthetic.chat.importPath('gamma'),
      delta: synthetic.editor.importPath('delta'),
    });
  });
});

describe('manifests analyzed in bulk', () => {
  // `readComponentDefinitions` is the bulk path: `getManifests` hands it every
  // discovered definition, a started server warms it, every `/api/manifest` route reads
  // it, and what it returns is published into the manifest caches that later
  // single-component reads (documentation, pages) hit first. These cases hand it the
  // definitions of the two synthetic components whose generated schemas differ from what the
  // analyzer sees.
  async function analyzeBulk(...componentNames: string[]): Promise<ComponentManifest[]> {
    const definitions = await discoverComponentDefinitions();
    return readComponentDefinitions(
      componentNames.map((componentName) => {
        const definition = definitions.find((candidate) => candidate.name === componentName);
        if (definition === undefined) throw new Error(`no component named ${componentName}`);
        return definition;
      }),
    );
  }

  it('carries the generated schema default the analyzer cannot see', async () => {
    // `count` has no default in the Svelte source; only the generated schema says 5.
    const [manifest] = await analyzeBulk('alpha');
    expect(manifest?.props.find((prop) => prop.name === 'count')?.defaultValue).toBe(5);
  });

  it('marks a component compound when its generated schema says so', async () => {
    const [manifest] = await analyzeBulk('beta');
    expect(manifest?.isCompound).toBe(true);
  });

  it('returns manifests sorted by kebab name regardless of discovery order', async () => {
    const manifests = await analyzeBulk('beta', 'alpha');
    expect(manifests.map((manifest) => manifest.kebabName)).toEqual(['alpha', 'beta']);
  });
});

describe('playground build boundaries', () => {
  it('formats structured Bun build logs without object stringification', () => {
    expect(formatBuildLogs([{ message: 'missing export' }, { message: 'plain failure' }])).toBe(
      'missing export\nplain failure',
    );
  });
});

describe('/api/documentation/:name', () => {
  it('returns 200 documentation JSON for a known component', async () => {
    const response = await handleRequest(req(`/api/documentation/${FIXTURE_COMPONENT}`));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/json');
    const body = (await response.json()) as ComponentDocumentationPayload;
    expect(body.component.id).toBe(FIXTURE_COMPONENT);
    expect(body.component.purpose).toContain('synthetic alpha component');
    // The Overview README drops the leading `# Alpha` title (the hero shows it)
    // and the generated reference sections, leaving only the hand-written prose.
    expect(body.readme.html).not.toContain('<h1>Alpha</h1>');
    expect(body.readme.html).toContain('<h2 id="readme-usage">Usage</h2>');
  });

  it("serves documentation from each package source's own manifest", async () => {
    for (const [name, source] of [
      [FAMILY_COMPONENT, synthetic.cinder],
      [CHAT_COMPONENT, synthetic.chat],
      [EDITOR_COMPONENT, synthetic.editor],
    ] as const) {
      const response = await handleRequest(req(`/api/documentation/${name}`));
      expect({ name, status: response.status }).toEqual({ name, status: 200 });
      const body = (await response.json()) as ComponentDocumentationPayload;
      expect(body.component.id).toBe(name);
      expect(body.component.importSpecifier).toBe(source.importPath(name));
    }
  });

  it('links a README to a sibling component the playground documents', async () => {
    const response = await handleRequest(req(`/api/documentation/${FIXTURE_COMPONENT}`));
    const body = (await response.json()) as ComponentDocumentationPayload;
    expect(body.readme.html).toContain('href="/page/beta"');
  });

  it('returns 404 for an unknown component', async () => {
    const response = await handleRequest(req('/api/documentation/does-not-exist'));
    expect(response.status).toBe(404);
  });

  it('returns 404 for segments with uppercase (isSafeSegment blocked)', async () => {
    const response = await handleRequest(req('/api/documentation/Alpha'));
    expect(response.status).toBe(404);
  });
});

describe('/page/:name server-rendering surfaces', () => {
  it('server-renders the canonical page into #app', async () => {
    const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}`));
    expect(response.status).toBe(200);
    const html = await response.text();

    expect(html).not.toContain('<div id="app"></div>');
    expect(html).toContain('data-component-page');
    // Real documentation content, not just a shell.
    // Svelte's hydration comments may stand between the tag and the name.
    expect(html).toMatch(/<h1[^>]*>(?:<!--.*?-->)*Alpha/);
  });

  it('omits inline sourcemaps from the server-rendered head', async () => {
    const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}`));
    const html = await response.text();

    // Inline base64 sourcemaps measured 50.3% of the deployed document and sit
    // on the critical rendering path.
    expect(html).not.toContain('sourceMappingURL=data:');
  });

  it('omits documentation chrome for ?snapshot=1 so the visual harness contract holds', async () => {
    const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}?snapshot=1`));
    expect(response.status).toBe(200);
    const html = await response.text();

    // testing/testing/src/fixtures/component-page.ts waits for `#app > *` and
    // asserts single-instance `example-mount-*` counts on a bare surface.
    expect(html).toContain('id="app"');
    expect(html).not.toContain('id="component-name"');
    expect(html).toContain('data-snapshot-mode');
  });

  it('omits documentation chrome for ?preview=1 so the preview frame shows only the example', async () => {
    const response = await handleRequest(req(`/page/${FIXTURE_COMPONENT}?preview=1`));
    expect(response.status).toBe(200);
    const html = await response.text();

    expect(html).toContain('id="app"');
    expect(html).not.toContain('data-component-page');
  });

  it('renders a substantially smaller document for the client-only surfaces', async () => {
    const [canonical, preview] = await Promise.all([
      handleRequest(req(`/page/${FIXTURE_COMPONENT}`)).then((response) => response.text()),
      handleRequest(req(`/page/${FIXTURE_COMPONENT}?preview=1`)).then((response) =>
        response.text(),
      ),
    ]);

    // Guards against the regression direction: if `?preview=1` ever starts
    // carrying the documentation tree again it is no smaller than the canonical page. A page of
    // one small synthetic component cannot show the real pages' halving, which
    // `playground-server-real-assets.slow.test.ts` asserts.
    expect(preview.length).toBeLessThan(canonical.length);
  });
});

// The players' examples pointed at example.com, which the site's own Content-Security-Policy blocks.
// The media route serves the playground's own files, so a synthetic example can point at them.
describe('example media', () => {
  it.each([
    ['briefing.mp3', '<audio src="/media/briefing.mp3" controls></audio>', 'audio/mpeg'],
    ['intro.mp4', '<video src="/media/intro.mp4" controls></video>', 'video/mp4'],
  ])(
    'serves the file the example for %s plays, from this origin',
    async (fileName, markup, contentType) => {
      const files = { 'alpha/examples/media.example.svelte': `${markup}\n` };
      await withSourceFiles(synthetic.cinder, files, async () => {
        const source = await Bun.file(examplePath(synthetic.cinder, 'alpha', 'media')).text();
        const src = /\ssrc="(\/media\/[^"]+)"/.exec(source)?.[1];
        expect(src).toBe(`/media/${fileName}`);
        const response = await handleRequest(req(src!));
        expect(response.status).toBe(200);
        expect(response.headers.get('Content-Type')).toStartWith(contentType);
      });
    },
  );

  it('answers 404 for a media file that does not exist', async () => {
    const response = await handleRequest(req('/media/missing.mp3'));
    expect(response.status).toBe(404);
  });
});
