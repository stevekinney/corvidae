/**
 * Unit tests for `playground-server.ts` route handlers.
 *
 * Uses handleRequest directly (no live server) for route-level coverage,
 * including the `/events` stream and the records `triggerReload` writes to it.
 *
 * Tests that hit /example-src/button/primary rely on
 * src/examples/button/primary.example.svelte existing. A
 * beforeAll guard asserts this up front so failures are diagnosable.
 *
 * PRECONDITION: none beyond `bun install`. The route tests build the Velveteen generation from workspace sources.
 */

import { afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { rewriteRepositoryRelativeReadmeLinks } from './landing-readme.ts';

import { resolveFixtureFilePath } from '@lostgradient/testing';
import { dataMediaType } from '@lostgradient/velveteen/server';
import {
  createBuildGcCoordinator,
  createSettledBuildCollector,
  formatBuildLogs,
} from './build-artifacts-shared.ts';
import { isComponentDocumentationPayload } from './component-documentation-reference.ts';
import { CINDER_COMPONENT_SOURCE } from './component-sources.ts';
import { COMPOSE_ONLY_COMPONENTS, discoverComponentDefinitions } from './discover.ts';
import { classifyPlaygroundSrcChange } from './file-watcher.ts';
import { loadFixtureFile } from './fixture-loader.ts';
import {
  PORT,
  analyzeComponentDefinitions,
  createSharedDisposer,
  handleRequest,
  mergeGeneratedSchemaMetadata,
  readGeneratedComponentSchema,
} from './playground-server.ts';
import { advertiseLiveReload, triggerReload } from './sse-broadcast.ts';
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

const FIXTURE_COMPONENT = 'button';
const FIXTURE_SCENARIO = 'primary';
const COMPONENTS_ROOT = CINDER_COMPONENT_SOURCE.componentsRoot;
const COMPOSE_ONLY_FIXTURE_COMPONENT = Array.from(COMPOSE_ONLY_COMPONENTS)[0]!;
const FIXTURE_PATH = join(
  import.meta.dirname,
  'examples',
  FIXTURE_COMPONENT,
  `${FIXTURE_SCENARIO}.example.svelte`,
);

beforeAll(async () => {
  const exists = await Bun.file(FIXTURE_PATH).exists();
  if (!exists) {
    throw new Error(
      `[server.test] Required fixture missing: ${FIXTURE_PATH}\n` +
        `Create src/examples/${FIXTURE_COMPONENT}/${FIXTURE_SCENARIO}.example.svelte before running these tests.`,
    );
  }
});

/*
 * Component manifests come from a ts-morph analysis cached for the life of the process, and a
 * package's first page pays for its source project: about two seconds for Chat on a loaded host,
 * on top of everything else that test does. Analyze every component here, untimed, through the
 * same route the manifest tests exercise. Nothing in this file clears that cache afterwards.
 */
const manifestWarmup = await handleRequest(req('/api/manifest'));
if (!manifestWarmup.ok) {
  throw new Error(`[server.test] manifest warmup returned ${manifestWarmup.status}`);
}

function req(path: string, options?: RequestInit): Request {
  return new Request(`http://localhost:${PORT}${path}`, options);
}

async function fixtureContentHash(componentName: string): Promise<string> {
  const fixtureFile = await loadFixtureFile(resolveFixtureFilePath(componentName, COMPONENTS_ROOT));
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

describe('/styles.css', () => {
  /** The `@import` specifiers of a stylesheet, in order. */
  function importSpecifiers(css: string): string[] {
    return [...css.matchAll(/@import\s+['"]([^'"]+)['"]/gu)].map((match) => match[1]!);
  }

  it('redirects to /styles/index.css, where the entry stylesheet sits beside the files it imports', async () => {
    const response = await handleRequest(req('/styles.css'));
    expect(response.status).toBe(307);
    expect(response.headers.get('Location')).toBe('/styles/index.css');

    const entry = await handleRequest(req('/styles/index.css'));
    expect(entry.status).toBe(200);
    expect(entry.headers.get('Content-Type')).toBe('text/css');
  });

  it('leads to a stylesheet whose every relative import the server serves', async () => {
    // A browser resolves an `@import` against the stylesheet's final URL, so follow
    // the redirect and resolve each import the way it would.
    const redirect = await handleRequest(req('/styles.css'));
    const stylesheetUrl = new URL(redirect.headers.get('Location')!, 'http://localhost');
    const entry = await handleRequest(req(stylesheetUrl.pathname));
    const specifiers = importSpecifiers(await entry.text());
    expect(specifiers.length).toBeGreaterThan(0);

    for (const specifier of specifiers) {
      const imported = new URL(specifier, stylesheetUrl);
      const response = await handleRequest(req(imported.pathname));
      expect({ path: imported.pathname, status: response.status }).toEqual({
        path: imported.pathname,
        status: 200,
      });
      expect(response.headers.get('Content-Type')).toBe('text/css');
    }
  });
});

describe('/ and the live-reload stream', () => {
  afterEach(() => advertiseLiveReload(false));

  it('points a component page at /events while the dev server watches its sources', async () => {
    advertiseLiveReload(true);

    const response = await handleRequest(req('/page/button'));
    const html = await response.text();

    expect(html).toMatch(/<meta name="cinder-live-reload" content="\/events"/);
  });

  it('leaves a component page without it when nothing is watching, as in the static export', async () => {
    advertiseLiveReload(false);

    const response = await handleRequest(req('/page/button'));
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
  it('returns README-backed landing shell HTML', async () => {
    const response = await handleRequest(req('/'));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toStartWith('text/html');
    const html = await response.text();
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('id="shell-root"');
    expect(html).toContain('id="velveteen-data"');
    expect(html).toContain('data-velveteen-start');
    expect(html).toContain('Components for product interfaces.');
    expect(html).toContain('readmeHtml');
    expect(html).not.toContain('http-equiv="refresh"');
  });
});

describe('rewriteRepositoryRelativeReadmeLinks', () => {
  it('rewrites repository-relative README links to GitHub source URLs', () => {
    const html =
      '<a href="./docs/tokens.md">tokens</a><a href="docs/recipes/README.md">recipes</a>';
    expect(rewriteRepositoryRelativeReadmeLinks(html)).toBe(
      '<a href="https://github.com/stevekinney/cinder/blob/main/docs/tokens.md">tokens</a>' +
        '<a href="https://github.com/stevekinney/cinder/blob/main/docs/recipes/README.md">recipes</a>',
    );
  });

  it('leaves anchors, absolute paths, and protocol URLs untouched', () => {
    const html =
      '<a href="#install">install</a><a href="/c/button">button</a>' +
      '<a href="https://example.com">external</a><a href="mailto:test@example.com">email</a>';
    expect(rewriteRepositoryRelativeReadmeLinks(html)).toBe(html);
  });

  it('does not rewrite href text outside anchor tags', () => {
    const html = '<code>&lt;a href="docs/tokens.md"&gt;tokens&lt;/a&gt;</code>';
    expect(rewriteRepositoryRelativeReadmeLinks(html)).toBe(html);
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
    const response = await handleRequest(req('/c/button'));

    expect(response.status).toBe(301);
    expect(response.headers.get('Location')).toBe('/page/button');
  });

  it('preserves the query string across the redirect', async () => {
    const response = await handleRequest(req('/c/button?theme=dark'));

    expect(response.headers.get('Location')).toBe('/page/button?theme=dark');
  });

  it('does not render a second documentation surface', async () => {
    const response = await handleRequest(req('/c/button'));
    const body = await response.text();

    expect(body).not.toContain('data-canonical-documentation');
    expect(body).not.toContain('Open interactive documentation');
  });

  it('returns 404 for an unknown component', async () => {
    const response = await handleRequest(req('/c/does-not-exist'));
    expect(response.status).toBe(404);
  });

  it('returns 404 for segments with uppercase (not in safe-segment pattern)', async () => {
    const response = await handleRequest(req('/c/Button'));
    expect(response.status).toBe(404);
  });

  it('returns 404 for segments starting with a hyphen', async () => {
    const response = await handleRequest(req('/c/-bad'));
    expect(response.status).toBe(404);
  });
});

describe('canonical page navigation', () => {
  it('renders the sidebar inside the documentation page itself', async () => {
    const response = await handleRequest(req('/page/button'));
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

  it('points every navigation link at the canonical route', async () => {
    const response = await handleRequest(req('/page/button'));
    const html = await response.text();

    expect(html).toMatch(/href="\/page\/[a-z]/);
    // No link should still aim at the redirecting legacy route.
    expect(html).not.toContain('href="/c/');
  });

  it('omits the sidebar from the snapshot and preview surfaces', async () => {
    for (const query of ['?snapshot=1', '?preview=1']) {
      const response = await handleRequest(req(`/page/button${query}`));
      const html = await response.text();
      // Assert the class the canonical page's nav ACTUALLY uses. Checking the
      // shell's old `cinder-side-navigation` would pass even if the nav leaked
      // onto these surfaces.
      expect(html).not.toMatch(/<nav[^>]+aria-label="Components"/);
      expect(html).toContain('id="app"');
    }
  });
});

describe('/styles/* (path traversal guard)', () => {
  it('returns 200 text/css for /styles/index.css', async () => {
    const response = await handleRequest(req('/styles/index.css'));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/css');
  });

  it('returns 200 text/css for /styles/foundation.css', async () => {
    const response = await handleRequest(req('/styles/foundation.css'));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/css');
  });

  it('returns 404 for a path-traversal attempt with `..` segments', async () => {
    // Caught by the includes('..') pre-filter.
    const response = await handleRequest(req('/styles/../../../etc/passwd'));
    expect(response.status).toBe(404);
  });

  it('returns 404 when the request contains URL-encoded traversal sequences', async () => {
    // WHATWG URL parsing preserves %2E (does not decode it to '.'), so the
    // literal filename '%2E%2E%2F%2E%2E%2Fpasswd.css' never resolves to a
    // real file under STYLES_ROOT — the file-existence check returns 404.
    // Combined with the .css extension filter and the platform-safe
    // relativePath()/isAbsolute() containment guard, encoded traversal is
    // not a viable bypass.
    const response = await handleRequest(req('/styles/%2E%2E%2F%2E%2E%2Fpasswd.css'));
    expect(response.status).toBe(404);
  });

  it('returns 404 for null-byte injection attempts', async () => {
    // The '.css'-extension guard rejects this before any file read happens
    // because '%00.png' makes the relative path end in '.png', not '.css'.
    const response = await handleRequest(req('/styles/index.css%00.png'));
    expect(response.status).toBe(404);
  });

  it('returns 404 for an empty relative path', async () => {
    const response = await handleRequest(req('/styles/'));
    expect(response.status).toBe(404);
  });

  it('returns 404 when the requested path does not end in .css', async () => {
    const response = await handleRequest(req('/styles/index.html'));
    expect(response.status).toBe(404);
  });

  it('returns 404 when the requested file does not exist', async () => {
    const response = await handleRequest(req('/styles/this-file-does-not-exist.css'));
    expect(response.status).toBe(404);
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
    expect(source).toContain('Button');
  });

  it('returns 404 for a nonexistent example', async () => {
    const response = await handleRequest(req('/example-src/button/nonexistent'));
    expect(response.status).toBe(404);
  });

  it('returns 404 for segments with uppercase (blocked by isSafeSegment)', async () => {
    const response = await handleRequest(req('/example-src/Button/primary'));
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

  it('excludes example files, dotfiles, temp files, and test files', () => {
    expect(classifyPlaygroundSrcChange('examples/button/primary.example.svelte')).toBeNull();
    expect(classifyPlaygroundSrcChange('.DS_Store')).toBeNull();
    expect(classifyPlaygroundSrcChange('.tmp-abc123')).toBeNull();
    expect(classifyPlaygroundSrcChange('discover.test.ts')).toBeNull();
  });

  // `fs.watch` reports nested paths with backslashes on Windows. The examples tree has its own
  // watcher that schedules the precise example invalidation; if the whole-`src` watcher classified
  // the same save as a components change, the debounce would give that broader scope precedence and
  // every example edit would clear every page bundle and reload the shell.
  it('applies every exclusion to a path a Windows watcher reports with backslashes', () => {
    expect(classifyPlaygroundSrcChange('examples\\button\\primary.example.svelte')).toBeNull();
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
    const r1 = await handleRequest(req('/c/Button'));
    expect(r1.status).toBe(404);
    const r2 = await handleRequest(req('/_assets/Button.js'));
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
    const response = await handleRequest(req('/page/Button'));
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

  it('loads stylesheet sidecars for Cinder primitives composed by documentation examples', async () => {
    const response = await handleRequest(req('/page/checkbox-group'));
    const html = await response.text();

    expect(html).toContain('href="/components/checkbox/checkbox.css"');
    expect(html).toContain('href="/components/checkbox-group/checkbox-group.css"');
  });

  it('serves bundled documentation CSS as one stylesheet with no import waterfall', async () => {
    // A page render compiles the server-side Svelte graph first. The CSS build
    // must keep resolving its own relative imports after that earlier Bun build.
    await handleRequest(req(`/page/${FIXTURE_COMPONENT}`));
    const stylesheet = await handleRequest(req('/playground-styles/documentation.css'));
    expect(stylesheet.status).toBe(200);
    expect(stylesheet.headers.get('Content-Type')).toBe('text/css');
    expect(await stylesheet.text()).not.toContain('@import');
  });

  /*
   * One case per test. Each page request server-renders its featured example in
   * a fresh process, and that cold `Bun.build` compiles about 2,000 Svelte files
   * (about 2.8 seconds on an idle host), so a body that renders two pages spends
   * about 5.7 seconds against Bun's 5-second default and fails even at low load,
   * while every sibling test that renders one page finishes in about 3. Keeping
   * the cold render to one per body gives these cases the cost shape their peers
   * have, with every assertion unchanged.
   */
  it.each([
    ['chat-composer-popover', 'command-menu'],
    ['chat-conversation-header', 'dropdown'],
  ] as const)(
    'links extracted Chat peer styles alongside their own CSS routes for %s',
    async (chatComponent, cinderComponent) => {
      const chatStylesheetUrl = `/package-components/chat/${chatComponent}/${chatComponent}.css`;
      const peerStylesheetUrl = `/components/${cinderComponent}/${cinderComponent}.css`;
      const page = await handleRequest(req(`/page/${chatComponent}`));
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain(`href="${chatStylesheetUrl}"`);
      expect(html).toContain(`href="${peerStylesheetUrl}"`);

      const stylesheet = await handleRequest(req(chatStylesheetUrl));
      expect(stylesheet.status).toBe(200);
      expect(stylesheet.headers.get('Content-Type')).toBe('text/css');
      const css = await stylesheet.text();
      expect(css).toContain(
        `.${chatComponent === 'chat-composer-popover' ? 'chat-composer-popover' : 'cinder-chat-conversation-header'}`,
      );
      expect(css).not.toContain('@lostgradient/cinder/');

      const peerStylesheet = await handleRequest(req(peerStylesheetUrl));
      expect(peerStylesheet.status).toBe(200);
      expect(peerStylesheet.headers.get('Content-Type')).toBe('text/css');
    },
  );

  it('links the ProseMirror baseline on editor pages and serves it from the package route', async () => {
    // `?snapshot=1` skips the featured-example server render, which these assertions do not need.
    const stylesheetUrl = '/package-components/editor/markdown-editor/prosemirror.css';
    for (const pageName of ['markdown-editor', 'review-editor']) {
      const page = await handleRequest(req(`/page/${pageName}?snapshot=1`));
      expect(page.status).toBe(200);
      expect(await page.text()).toContain(`href="${stylesheetUrl}"`);
    }

    const stylesheet = await handleRequest(req(stylesheetUrl));
    expect(stylesheet.status).toBe(200);
    expect(stylesheet.headers.get('Content-Type')).toBe('text/css');
    expect(await stylesheet.text()).toContain('.ProseMirror');
  });

  it('keeps the no-fixture route on the examples page path', async () => {
    const response = await handleRequest(req('/page/input'));
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('velveteen-data');
    expect(html).toContain('data-velveteen-start');
    expect(html).not.toContain('/fixture-bundle/');
  });

  it('server-renders highlighted README code and the featured overview example', async () => {
    const response = await handleRequest(req('/page/banner'));
    expect(response.status).toBe(200);
    const html = await response.text();

    expect(html).toContain('data-readme-code-block');
    expect(html).toContain('<pre class="shiki');
    expect(html).toContain('id="overview-mount-basic"');
    expect(html).toContain('data-overview-preview-rendered');
    expect(html).toContain('Scheduled maintenance is planned');
    expect(html).not.toContain('id="overview-mount-basic"></div>');
    expect(html).not.toContain('__CINDER_OVERVIEW_EXAMPLE_HTML__');
  });

  it('renders a direct JSON fixture route through the fixture bundle family', async () => {
    const hash = await fixtureContentHash('input');
    const response = await handleRequest(
      req(`/page/input?fixture=disabled&fixtureContentHash=${hash}&snapshot=1`),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('data-snapshot-mode');
    const scriptMatch = html.match(
      /src="([^"]*\/fixture-bundle\/fixture-input-disabled-[^"]+\.js)"/,
    );
    expect(scriptMatch).not.toBeNull();
    expect(scriptMatch![1]).toContain(`fixture-input-disabled-${hash}-`);

    const bundleResponse = await handleRequest(req(scriptMatch![1]!));
    expect(bundleResponse.status).toBe(200);
    const bundle = await bundleResponse.text();
    expect(bundle).toContain('Disabled value');
  });

  it('renders a host fixture route through the fixture bundle family', async () => {
    const hash = await fixtureContentHash('tabs');
    const response = await handleRequest(
      req(`/page/tabs?fixture=overview&fixtureContentHash=${hash}`),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    const scriptMatch = html.match(
      /src="([^"]*\/fixture-bundle\/fixture-tabs-overview-[^"]+\.js)"/,
    );
    expect(scriptMatch).not.toBeNull();

    const bundleResponse = await handleRequest(req(scriptMatch![1]!));
    expect(bundleResponse.status).toBe(200);
    const bundle = await bundleResponse.text();
    expect(bundle).toContain('Project sections');
  });

  it('returns 404 for a missing fixture name', async () => {
    const hash = await fixtureContentHash('input');
    const response = await handleRequest(
      req(`/page/input?fixture=does-not-exist&fixtureContentHash=${hash}`),
    );
    expect(response.status).toBe(404);
  });

  it('returns 400 when a fixture route omits fixtureContentHash', async () => {
    const response = await handleRequest(req('/page/input?fixture=disabled'));
    expect(response.status).toBe(400);
  });

  it('returns 400 when fixtureContentHash is malformed', async () => {
    const response = await handleRequest(
      req('/page/input?fixture=disabled&fixtureContentHash=stale-hash'),
    );
    expect(response.status).toBe(400);
  });

  it('returns 409 when fixtureContentHash does not match the fixture file', async () => {
    const response = await handleRequest(
      req(`/page/input?fixture=disabled&fixtureContentHash=${'0'.repeat(64)}`),
    );
    expect(response.status).toBe(409);
  });

  it('returns 500 for a malformed fixture file', async () => {
    const malformedFixturePath = resolve(COMPONENTS_ROOT, 'avatar', 'avatar-fixtures.ts');
    await writeFile(
      malformedFixturePath,
      "export default [{ name: 'bad', props: { onclick: () => undefined } }];\n",
    );
    try {
      const response = await handleRequest(
        req(`/page/avatar?fixture=bad&fixtureContentHash=${'a'.repeat(64)}`),
      );
      expect(response.status).toBe(500);
      expect(await response.text()).toContain('Invalid fixture file');
    } finally {
      await rm(malformedFixturePath, { force: true });
    }
  });

  it('serves all chunks referenced by concurrent fixture route requests', async () => {
    const hash = await fixtureContentHash('dropdown');
    const path = `/page/dropdown?fixture=opened-by-trigger&fixtureContentHash=${hash}`;
    const [first, second] = await Promise.all([handleRequest(req(path)), handleRequest(req(path))]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const html = await first.text();
    const scriptMatch = html.match(
      /src="([^"]*\/fixture-bundle\/fixture-dropdown-opened-by-trigger-[^"]+\.js)"/,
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

// ---------------------------------------------------------------------------
// /page/:name — __CINDER_EXAMPLES__ inline-script escaping (regression for the
// ecb46fa0 bug: renderComponentPage embedded the examples payload with a raw
// JSON.stringify, so a `</script>` inside an example title/description closed
// the inline <script> early and could inject markup. The fix routes the
// payload through jsonForScriptTag, the same escaper used for the shell data
// island. Verified at two levels: the escaping policy itself, and the live page.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Wave 2: manifest and controls-bundle routes
// ---------------------------------------------------------------------------

describe('/api/manifest', () => {
  it('returns 200 application/json', async () => {
    const response = await handleRequest(req('/api/manifest'));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/json');
  });

  it('returns an array with at least 21 entries', async () => {
    const response = await handleRequest(req('/api/manifest'));
    const manifests = (await response.json()) as unknown[];
    expect(Array.isArray(manifests)).toBe(true);
    expect(manifests.length).toBeGreaterThanOrEqual(21);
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

  it('includes button in the manifest', async () => {
    const response = await handleRequest(req('/api/manifest'));
    const manifests = (await response.json()) as ComponentManifest[];
    const button = manifests.find((entry) => entry.kebabName === 'button');
    expect(button).toBeDefined();
  });

  it('includes compose-only leaves in the canonical /api/manifest', async () => {
    // The full manifest keeps compose-only leaves so direct /page/<name> routes
    // and the static export (which fetch /api/manifest/<name> by name) still
    // resolve them. The Playwright sweep uses ?standalone=1 to drop them.
    const response = await handleRequest(req('/api/manifest'));
    const manifests = (await response.json()) as ComponentManifest[];
    const manifestNames = new Set(manifests.map((entry) => entry.kebabName));
    expect(manifestNames.has(COMPOSE_ONLY_FIXTURE_COMPONENT)).toBe(true);
  });

  it('excludes compose-only leaves from /api/manifest?standalone=1', async () => {
    // ?standalone=1 is the Playwright-sweep input: compose-only leaves are
    // covered through their parent examples, so a standalone page for them would
    // render "No examples found" and time out the sweep's `#app > *` wait.
    const response = await handleRequest(req('/api/manifest?standalone=1'));
    const manifests = (await response.json()) as ComponentManifest[];
    const manifestNames = new Set(manifests.map((entry) => entry.kebabName));
    for (const componentName of COMPOSE_ONLY_COMPONENTS) {
      expect(manifestNames.has(componentName)).toBe(false);
    }
  });
});

describe('/api/manifest/:name', () => {
  it('returns 200 for a known component (button)', async () => {
    const response = await handleRequest(req('/api/manifest/button'));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/json');
  });

  it('returns parsed JSON with name=Button and kebabName=button', async () => {
    const response = await handleRequest(req('/api/manifest/button'));
    const result = (await response.json()) as ComponentManifest;
    expect(result.name).toBe('Button');
    expect(result.kebabName).toBe('button');
  });

  it('returns parsed JSON for a compose-only component by name', async () => {
    const response = await handleRequest(req(`/api/manifest/${COMPOSE_ONLY_FIXTURE_COMPONENT}`));
    // Assert status BEFORE consuming the body: a 404 is a text/plain response,
    // so calling response.json() first would throw an opaque JSON parse error
    // and mask the real "expected 200, got 404" failure.
    expect(response.status).toBe(200);
    const result = (await response.json()) as ComponentManifest;
    expect(result.kebabName).toBe(COMPOSE_ONLY_FIXTURE_COMPONENT);
  });

  it('returns 404 for an unknown component', async () => {
    const response = await handleRequest(req('/api/manifest/does-not-exist'));
    expect(response.status).toBe(404);
  });

  it('returns 404 for segments with uppercase (isSafeSegment blocked)', async () => {
    const response = await handleRequest(req('/api/manifest/Button'));
    expect(response.status).toBe(404);
  });

  it('uses the extracted package import path for Chat', async () => {
    const response = await handleRequest(req('/api/manifest/chat'));
    expect(response.status).toBe(200);
    const result = (await response.json()) as ComponentManifest;
    expect(result.importPath).toBe('@lostgradient/chat');
  });
});

describe('generated schema metadata', () => {
  it('falls back when a generated schema disappears or is malformed during a read', async () => {
    expect(
      await readGeneratedComponentSchema({
        exists: () => Promise.resolve(true),
        json: () => Promise.reject(new SyntaxError('partial schema')),
      }),
    ).toBeNull();
  });

  it.each([null, 42, 'schema', []])(
    'rejects a generated schema with the wrong root shape: %p',
    async (value) => {
      expect(
        await readGeneratedComponentSchema({
          exists: () => Promise.resolve(true),
          json: () => Promise.resolve(value),
        }),
      ).toBeNull();
    },
  );

  it.each([
    { properties: null },
    { properties: { value: null } },
    { metadata: null },
    { metadata: { unsupportedProps: {} } },
    { metadata: { unsupportedProps: [null] } },
    { metadata: { unsupportedProps: [{ name: 42 }] } },
    { metadata: { unsupportedProps: [{ name: 'value', required: 'yes' }] } },
    { metadata: { unsupportedProps: [{ name: 'value', reason: 42 }] } },
  ])('rejects an invalid generated schema member shape: %p', async (value) => {
    expect(
      await readGeneratedComponentSchema({
        exists: () => Promise.resolve(true),
        json: () => Promise.resolve(value),
      }),
    ).toBeNull();
  });

  it('overlays defaults without adding private props or losing analyzer-owned bindability', () => {
    const analyzedManifest: ComponentManifest = {
      name: 'Input',
      kebabName: 'input',
      file: '/components/input/input.svelte',
      importPath: '@lostgradient/cinder',
      props: [
        {
          name: 'value',
          control: { kind: 'text' },
          bindable: true,
          optional: true,
        },
      ],
    };

    const merged = mergeGeneratedSchemaMetadata(analyzedManifest, {
      properties: {
        value: { default: '' },
        class: { default: 'schema-only-private-prop' },
      },
    });

    expect(merged.props).toEqual([
      {
        name: 'value',
        control: { kind: 'text' },
        bindable: true,
        optional: true,
        defaultValue: '',
      },
    ]);
  });

  it('preserves schema metadata when no properties block is present', () => {
    const analyzedManifest: ComponentManifest = {
      name: 'Snippet',
      kebabName: 'snippet',
      file: '/components/snippet/snippet.svelte',
      importPath: '@lostgradient/cinder',
      props: [],
    };

    expect(
      mergeGeneratedSchemaMetadata(analyzedManifest, {
        metadata: {
          unsupportedProps: [{ name: 'children', required: true, reason: 'function-or-snippet' }],
        },
      }).isCompound,
    ).toBe(true);
  });
});

describe('manifests analyzed in bulk', () => {
  // `analyzeComponentDefinitions` is the bulk path: `getManifests` hands it every
  // discovered definition, a started server warms it, every `/api/manifest` route reads
  // it, and what it returns is published into the manifest caches that later
  // single-component reads (documentation, pages) hit first. Analyzing all 211
  // components would take tens of seconds, so these cases hand it the real definitions
  // of the two components whose generated schemas differ from what the analyzer sees.
  async function analyzeBulk(...componentNames: string[]): Promise<ComponentManifest[]> {
    const definitions = await discoverComponentDefinitions();
    return analyzeComponentDefinitions(
      componentNames.map((componentName) => {
        const definition = definitions.find((candidate) => candidate.name === componentName);
        if (definition === undefined) throw new Error(`no component named ${componentName}`);
        return definition;
      }),
    );
  }

  it('carries the generated schema default the analyzer cannot see', async () => {
    // `maxVisible` has no default in the Svelte source; only the generated schema says 5.
    const [manifest] = await analyzeBulk('avatar-group');
    expect(manifest?.props.find((prop) => prop.name === 'maxVisible')?.defaultValue).toBe(5);
  });

  it('marks a component compound when its generated schema says so', async () => {
    const [manifest] = await analyzeBulk('accordion-item');
    expect(manifest?.isCompound).toBe(true);
  });

  it('returns manifests sorted by kebab name regardless of discovery order', async () => {
    const manifests = await analyzeBulk('avatar-group', 'accordion-item');
    expect(manifests.map((manifest) => manifest.kebabName)).toEqual([
      'accordion-item',
      'avatar-group',
    ]);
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
    const response = await handleRequest(req('/api/documentation/button'));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/json');
    const body: unknown = await response.json();
    expect(isComponentDocumentationPayload(body)).toBe(true);
    if (!isComponentDocumentationPayload(body)) return;
    expect(body.component.id).toBe('button');
    expect(body.component.purpose).toContain('Primary interactive control');
    // The Overview README drops the leading `# Button` title (the hero shows it)
    // and the generated reference sections, leaving only the hand-written prose.
    expect(body.readme.html).not.toContain('<h1>Button</h1>');
    expect(body.readme.html).toContain('<h2 id="readme-usage">Usage</h2>');
    expect(body.constraints).not.toBeNull();
    expect(body.examples).not.toBeNull();
  });

  it('serves documentation from the extracted Chat package manifest', async () => {
    const response = await handleRequest(req('/api/documentation/chat'));
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    expect(isComponentDocumentationPayload(body)).toBe(true);
    if (!isComponentDocumentationPayload(body)) return;
    expect(body.component.id).toBe('chat');
    expect(body.component.importSpecifier).toBe('@lostgradient/chat');
  });

  it('returns 404 for an unknown component', async () => {
    const response = await handleRequest(req('/api/documentation/does-not-exist'));
    expect(response.status).toBe(404);
  });

  it('returns 404 for segments with uppercase (isSafeSegment blocked)', async () => {
    const response = await handleRequest(req('/api/documentation/Button'));
    expect(response.status).toBe(404);
  });
});

describe('/page/:name server-rendering surfaces', () => {
  it('server-renders the canonical page into #app', async () => {
    const response = await handleRequest(req('/page/button'));
    expect(response.status).toBe(200);
    const html = await response.text();

    expect(html).not.toContain('<div id="app"></div>');
    expect(html).toContain('data-component-page');
    // Real documentation content, not just a shell.
    expect(html).toMatch(/<h1[^>]*>Button/);
  });

  it('omits inline sourcemaps from the server-rendered head', async () => {
    const response = await handleRequest(req('/page/button'));
    const html = await response.text();

    // Inline base64 sourcemaps measured 50.3% of the deployed document and sit
    // on the critical rendering path.
    expect(html).not.toContain('sourceMappingURL=data:');
  });

  it('omits documentation chrome for ?snapshot=1 so the visual harness contract holds', async () => {
    const response = await handleRequest(req('/page/button?snapshot=1'));
    expect(response.status).toBe(200);
    const html = await response.text();

    // testing/testing/src/fixtures/component-page.ts waits for `#app > *` and
    // asserts single-instance `example-mount-*` counts on a bare surface.
    expect(html).toContain('id="app"');
    expect(html).not.toContain('id="component-name"');
    expect(html).toContain('data-snapshot-mode');
  });

  it('omits documentation chrome for ?preview=1 so the preview frame shows only the example', async () => {
    const response = await handleRequest(req('/page/button?preview=1'));
    expect(response.status).toBe(200);
    const html = await response.text();

    expect(html).toContain('id="app"');
    expect(html).not.toContain('data-component-page');
  });

  it('renders a substantially smaller document for the client-only surfaces', async () => {
    const [canonical, preview] = await Promise.all([
      handleRequest(req('/page/button')).then((response) => response.text()),
      handleRequest(req('/page/button?preview=1')).then((response) => response.text()),
    ]);

    // Guards against the regression direction: if `?preview=1` ever starts
    // carrying the documentation tree again its size converges on the canonical
    // page's.
    expect(preview.length).toBeLessThan(canonical.length / 2);
  });
});

// The players' examples pointed at example.com, which the site's own Content-Security-Policy blocks.
describe('example media', () => {
  it.each([
    ['audio-player', 'audio/mpeg'],
    ['video-player', 'video/mp4'],
  ])('serves the file the %s example plays, from this origin', async (name, contentType) => {
    const source = await Bun.file(
      new URL(`./examples/${name}/basic.example.svelte`, import.meta.url),
    ).text();
    const src = /\ssrc="(\/media\/[^"]+)"/.exec(source)?.[1];
    expect(src).toBeDefined();
    const response = await handleRequest(req(src!));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toStartWith(contentType);
  });
});
