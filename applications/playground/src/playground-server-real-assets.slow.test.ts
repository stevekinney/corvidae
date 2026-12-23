/**
 * The server cases that only the real packages can show (COR-2086).
 *
 * `playground-server.test.ts` runs the server over synthetic component sources and observes the
 * routing, discovery, documentation, example, fixture, sidecar and manifest boundaries. These cases
 * stay on the real tree because they read assets the synthetic sources cannot stand in for: the
 * theme and token stylesheets behind `/styles/*` and the `/components/*` sidecars of real core,
 * both bound to the real core package when `static-assets.ts` is imported, the bundled
 * documentation CSS, the compose-only set the generator derives from the real inventory, and the
 * full `canonical/2` size ratio of a real page. The suite is slow, so it runs in the slow lane.
 *
 * PRECONDITION: none beyond `bun install`. The route tests build the Velveteen generation from workspace sources.
 */

import { dataMediaType } from '@lostgradient/velveteen/server';
import { describe, expect, it } from 'bun:test';

import { CINDER_COMPONENT_SOURCE, examplePath } from './component-sources.ts';
import { COMPOSE_ONLY_COMPONENTS, discoverExamples } from './discover.ts';
import { PORT, handleRequest } from './playground-server.ts';
import type { ComponentManifest } from './types.ts';

const DOCUMENTED_COMPONENT = 'button';
const COMPOSE_ONLY_FIXTURE_COMPONENT = Array.from(COMPOSE_ONLY_COMPONENTS)[0]!;

/*
 * Warm prepared component manifests through the route the manifest tests exercise.
 */
const manifestWarmup = await handleRequest(req('/api/manifest'));
if (!manifestWarmup.ok) {
  throw new Error(`[server.test] manifest warmup returned ${manifestWarmup.status}`);
}

function req(path: string, options?: RequestInit): Request {
  return new Request(`http://localhost:${PORT}${path}`, options);
}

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

describe('/page/:name over the real core', () => {
  it('shows a compound part with no example of its own through its root in a snapshot', async () => {
    const snapshot = await handleRequest(req('/page/tab?snapshot=1'));
    expect(snapshot.status).toBe(200);
    const html = await snapshot.text();
    expect(html).toContain('data-snapshot-owner-note');
    expect(html).not.toContain('<h1 class="snapshot-empty-heading');

    const data = await handleRequest(
      req('/page/tab?snapshot=1', { headers: { accept: dataMediaType } }),
    );
    const payload = await data.text();
    expect(payload).toContain('exampleOwner');
    expect(payload).toContain('tabs');

    // The documentation page keeps its own, unborrowed examples.
    const documentation = await handleRequest(
      req('/page/tab', { headers: { accept: dataMediaType } }),
    );
    expect(await documentation.text()).not.toContain('exampleOwner');
  });

  it('serves the terminal package page and its examples', async () => {
    for (const query of ['?snapshot=1', '']) {
      const response = await handleRequest(req(`/page/terminal${query}`));
      expect(response.status).toBe(200);
      expect(await response.text()).not.toContain('Component not found');
    }
    expect(await discoverExamples('terminal')).toEqual([
      'basic',
      'links-and-titles',
      'read-only-owner-grid',
    ]);
  });

  it('loads stylesheet sidecars for Cinder primitives composed by documentation examples', async () => {
    const response = await handleRequest(req('/page/checkbox-group'));
    const html = await response.text();

    expect(html).toContain('href="/components/checkbox-group/checkbox-group.css"');
    // Table, which the shared documentation sheet covers, borrows Checkbox's styles, so that sheet
    // holds them and the page doesn't link them again. Input is in the sheet by name.
    expect(html).not.toContain('href="/components/checkbox/checkbox.css"');
    const formField = await handleRequest(req('/page/form-field'));
    expect(await formField.text()).not.toContain('href="/components/input/input.css"');
    const shared = await handleRequest(req('/playground-styles/documentation.css'));
    const sharedStyles = await shared.text();
    expect(sharedStyles).toContain('.cinder-checkbox');
    expect(sharedStyles).toContain('.cinder-input');

    // Modal is not in the sheet, so a page that reaches it only through ConfirmDialog links it.
    const confirmDialog = await handleRequest(req('/page/confirm-dialog'));
    expect(await confirmDialog.text()).toContain('href="/components/modal/modal.css"');
  });

  it('links the sidecar of a component the documentation chrome never renders', async () => {
    const response = await handleRequest(req('/page/textarea'));
    const html = await response.text();

    expect(html).toContain('href="/components/textarea/textarea.css"');
  });

  it('serves bundled documentation CSS as one stylesheet with no import waterfall', async () => {
    // A page render compiles the server-side Svelte graph first. The CSS build
    // must keep resolving its own relative imports after that earlier Bun build.
    await handleRequest(req(`/page/${DOCUMENTED_COMPONENT}`));
    const stylesheet = await handleRequest(req('/playground-styles/documentation.css'));
    expect(stylesheet.status).toBe(200);
    expect(stylesheet.headers.get('Content-Type')).toBe('text/css');
    expect(await stylesheet.text()).not.toContain('@import');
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

// The players' examples pointed at example.com, which the site's own Content-Security-Policy
// blocks. The synthetic media test cannot fail on that, so this reads the real examples.
describe('example media of the real players', () => {
  it.each([
    ['audio-player', 'audio/mpeg'],
    ['video-player', 'video/mp4'],
  ])('serves the file the %s example plays, from this origin', async (name, contentType) => {
    const source = await Bun.file(examplePath(CINDER_COMPONENT_SOURCE, name, 'basic')).text();
    const src = /\ssrc="(\/media\/[^"]+)"/.exec(source)?.[1];
    expect(src).toBeDefined();
    const response = await handleRequest(req(src!));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toStartWith(contentType);
  });
});

describe('/api/manifest over the real compose-only set', () => {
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

  it('returns parsed JSON for a compose-only component by name', async () => {
    const response = await handleRequest(req(`/api/manifest/${COMPOSE_ONLY_FIXTURE_COMPONENT}`));
    // Assert status BEFORE consuming the body: a 404 is a text/plain response,
    // so calling response.json() first would throw an opaque JSON parse error
    // and mask the real "expected 200, got 404" failure.
    expect(response.status).toBe(200);
    const result = (await response.json()) as ComponentManifest;
    expect(result.kebabName).toBe(COMPOSE_ONLY_FIXTURE_COMPONENT);
  });
});
