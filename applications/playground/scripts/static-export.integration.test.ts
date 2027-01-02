import { existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { createTemporaryPath, removeTemporaryPath } from '@lostgradient/testing/temporary-path';
import { staticPageDataPath } from '@lostgradient/velveteen/server';

import {
  CINDER_COMPONENT_SOURCE,
  documentationExampleStylesheetUrls,
} from '../src/component-sources.ts';
import { discoverExamples } from '../src/discover.ts';
import { MISSING_ASSET_RELOAD } from '../src/missing-asset-reload.ts';
import { assetUrlsFromHtml, initialRoutePayload } from './initial-route-payload.ts';
import { fingerprintStaticAssets } from './static-asset-fingerprints.ts';
import {
  assertDocumentationMetadata,
  assertDocumentationPagesArePreRendered,
  assertExactlyOneH1,
  assertSafeOutputDirectory,
  assertSitemapMatchesRoutes,
  type OutputDirectoryBoundaries,
  requireProductionBaseUrl,
  runStaticExport,
} from './static-export.ts';

/** The export asks no registry: the MCP knowledge assets record no published version. */
const noRegistryVersion = async () => null;

test('content-addresses static assets and rewrites HTML, JS, and CSS references', async () => {
  const outputDirectory = await mkdtemp(join(tmpdir(), 'cinder-static-assets-'));
  try {
    await mkdir(join(outputDirectory, 'styles'), { recursive: true });
    await writeFile(
      join(outputDirectory, 'index.html'),
      '<link rel="stylesheet" href="/styles/site.css"><script src="/app.js"></script><img src="/social.png">',
    );
    await writeFile(join(outputDirectory, 'app.js'), 'import "/styles/site.css";');
    await writeFile(join(outputDirectory, 'social.png'), new Uint8Array([137, 80, 78, 71]));
    await writeFile(join(outputDirectory, 'styles', 'site.css'), "@import './tokens.css';");
    await writeFile(join(outputDirectory, 'styles', 'tokens.css'), ':root { color: canvas; }');

    const { fingerprintedUrlBySourceUrl } = await fingerprintStaticAssets(outputDirectory);
    const siteStylesheet = fingerprintedUrlBySourceUrl.get('/styles/site.css')!;
    const tokensStylesheet = fingerprintedUrlBySourceUrl.get('/styles/tokens.css')!;
    const script = fingerprintedUrlBySourceUrl.get('/app.js')!;
    const socialImage = fingerprintedUrlBySourceUrl.get('/social.png')!;

    expect(siteStylesheet).toMatch(/^\/assets\/[a-f0-9]{64}\/styles\/site\.css$/);
    expect(await Bun.file(join(outputDirectory, 'styles', 'site.css')).exists()).toBe(false);
    expect(await Bun.file(join(outputDirectory, siteStylesheet.slice(1))).text()).toContain(
      tokensStylesheet,
    );
    const html = await readFile(join(outputDirectory, 'index.html'), 'utf8');
    expect(html).toContain(siteStylesheet);
    expect(html).toContain(script);
    expect(html).toContain(socialImage);
    expect(await Bun.file(join(outputDirectory, script.slice(1))).text()).toContain(siteStylesheet);
  } finally {
    await rm(outputDirectory, { recursive: true, force: true });
  }
});

test('compacts scoped component styles without changing other inline text or resolving URLs', async () => {
  const outputDirectory = await mkdtemp(join(tmpdir(), 'cinder-static-styles-'));
  const file = join(outputDirectory, 'index.html');
  const example =
    '<script type="application/json">"<style id=svelte-demo>  sample  </style>"</script>';
  const authored = '<style>/* authored */ body { margin: 0; }</style>';
  try {
    await writeFile(
      file,
      authored +
        '<style id="svelte-first">/* generated */ .a { background: url(../bg.png); }</style>' +
        '<style id="svelte-second">.b { display: grid; }</style>' +
        '<style id="svelte-third">.c { background: light-dark(#fff, #000); }</style>' +
        example,
    );
    await fingerprintStaticAssets(outputDirectory);
    const html = await readFile(file, 'utf8');
    expect(html).toContain(authored);
    expect(html).toContain(example);
    expect(html).not.toContain('/* generated */');
    expect(html).toContain('../bg.png');
    expect(html).toContain('<style id="svelte-second">.b{display:grid}');
    // A theme color survives. Lowered, it reads toggles that no sheet on the page defines, and the
    // whole declaration is dropped: the sticky section tabs once shipped with no background.
    expect(html).toContain('light-dark(#fff,#000)');
    expect(html).not.toContain('--buncss');
  } finally {
    await rm(outputDirectory, { recursive: true, force: true });
  }
});

test('rewrites a relative stylesheet import to the importee, not to a doubled asset path', async () => {
  const outputDirectory = await mkdtemp(join(tmpdir(), 'cinder-static-assets-relative-'));
  try {
    await mkdir(join(outputDirectory, 'styles', 'components'), { recursive: true });
    await mkdir(join(outputDirectory, 'components', 'button'), { recursive: true });
    await writeFile(
      join(outputDirectory, 'styles', 'components', 'button.css'),
      "@import '../../components/button/button.css';",
    );
    await writeFile(
      join(outputDirectory, 'components', 'button', 'button.css'),
      '.cinder-button { color: canvas; }',
    );

    const { fingerprintedUrlBySourceUrl } = await fingerprintStaticAssets(outputDirectory);
    const importer = fingerprintedUrlBySourceUrl.get('/styles/components/button.css')!;
    const importee = fingerprintedUrlBySourceUrl.get('/components/button/button.css')!;
    const rewritten = await readFile(join(outputDirectory, importer.slice(1)), 'utf8');
    const specifier = /@import\s+'([^']+)'/.exec(rewritten)?.[1];

    // The import resolves, from the stylesheet's new URL, to a file that exists.
    expect(specifier).toBeDefined();
    const resolved = new URL(specifier!, `https://static.local${importer}`).pathname;
    expect(resolved).toBe(importee);
    expect(existsSync(join(outputDirectory, resolved.slice(1)))).toBe(true);
  } finally {
    await rm(outputDirectory, { recursive: true, force: true });
  }
});

test('changes every immutable asset URL when its static asset set changes', async () => {
  const firstOutput = await mkdtemp(join(tmpdir(), 'cinder-static-assets-first-'));
  const secondOutput = await mkdtemp(join(tmpdir(), 'cinder-static-assets-second-'));
  try {
    await Promise.all(
      [firstOutput, secondOutput].map(async (outputDirectory, index) => {
        await writeFile(join(outputDirectory, 'index.html'), '<script src="/app.js"></script>');
        await writeFile(join(outputDirectory, 'app.js'), `console.log(${index});`);
      }),
    );
    const first = await fingerprintStaticAssets(firstOutput);
    const second = await fingerprintStaticAssets(secondOutput);

    expect(first.fingerprintedUrlBySourceUrl.get('/app.js')).not.toBe(
      second.fingerprintedUrlBySourceUrl.get('/app.js'),
    );
  } finally {
    await rm(firstOutput, { recursive: true, force: true });
    await rm(secondOutput, { recursive: true, force: true });
  }
});

test('requires a clean absolute HTTPS base URL for the deploy build', () => {
  expect(() => requireProductionBaseUrl('')).toThrow('absolute HTTPS URL');
  expect(() => requireProductionBaseUrl('http://cinder.website')).toThrow('absolute HTTPS origin');
  expect(() => requireProductionBaseUrl('https://cinder.website/docs')).toThrow('without a path');
  expect(requireProductionBaseUrl('https://cinder.website/')).toBe('https://cinder.website');
});

test('refuses a filesystem root as static export output', () => {
  expect(() => assertSafeOutputDirectory('/')).toThrow('filesystem root');
  expect(() => assertSafeOutputDirectory('.')).toThrow('protected repository path');
  expect(() => assertSafeOutputDirectory('build/..')).toThrow('protected repository path');
  expect(() => assertSafeOutputDirectory(CINDER_COMPONENT_SOURCE.packageRoot)).toThrow(
    'protected repository path',
  );
});

test('refuses a repository path behind a symlinked ancestor', async () => {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'cinder-static-export-link-'));
  try {
    const repositoryLink = join(temporaryDirectory, 'repository-link');
    await symlink(join(import.meta.dirname, '..', '..', '..'), repositoryLink);

    expect(() => assertSafeOutputDirectory(join(repositoryLink, 'components', 'core'))).toThrow(
      'protected repository path',
    );
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

describe('the approved build directory boundary', () => {
  async function withRepositoryFixture(
    run: (fixture: {
      repositoryRoot: string;
      trackedSource: string;
      approved: string;
    }) => void | Promise<void>,
  ): Promise<void> {
    const temporaryDirectory = await mkdtemp(join(tmpdir(), 'cinder-static-export-build-link-'));
    try {
      const repositoryRoot = join(temporaryDirectory, 'repository');
      const trackedSource = join(repositoryRoot, 'source');
      await mkdir(join(repositoryRoot, 'application'), { recursive: true });
      await mkdir(trackedSource);
      await run({
        repositoryRoot,
        trackedSource,
        approved: join(repositoryRoot, 'application', 'build'),
      });
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  }

  test('accepts the approved build directory and paths beneath it', async () => {
    await withRepositoryFixture(({ repositoryRoot, approved }) => {
      const boundaries = { approvedOutputDirectory: approved, repositoryRoot };

      expect(assertSafeOutputDirectory(approved, boundaries)).toBe(
        join(realpathSync(repositoryRoot), 'application', 'build'),
      );
      expect(() => assertSafeOutputDirectory(join(approved, 'nested'), boundaries)).not.toThrow();
    });
  });

  test('refuses a build directory that is a symlink into tracked repository source', async () => {
    await withRepositoryFixture(async ({ repositoryRoot, trackedSource, approved }) => {
      await symlink(trackedSource, approved);
      const boundaries = { approvedOutputDirectory: approved, repositoryRoot };

      // Both the symlink and its target canonicalize to the tracked source directory, so
      // treating the canonical approved root as approved would let `rm` delete source.
      expect(() => assertSafeOutputDirectory(approved, boundaries)).toThrow(
        'protected repository path',
      );
      expect(() => assertSafeOutputDirectory(join(approved, 'nested'), boundaries)).toThrow(
        'protected repository path',
      );
    });
  });
});

describe('a symlinked build directory that points outside the repository', () => {
  // `runStaticExport` clears the path `assertSafeOutputDirectory` returns. A `build` symlink to
  // a directory outside the repository canonicalizes to that directory, which no repository
  // check can object to, so without a symlink check the export would delete the target.
  async function withExternalDirectory(
    run: (fixture: { boundaries: OutputDirectoryBoundaries; approved: string }) => Promise<void>,
  ): Promise<void> {
    const temporaryDirectory = await mkdtemp(join(tmpdir(), 'cinder-static-export-external-'));
    try {
      const repositoryRoot = join(temporaryDirectory, 'repository');
      const external = join(temporaryDirectory, 'external-victim');
      await mkdir(join(repositoryRoot, 'application'), { recursive: true });
      await mkdir(external);
      await writeFile(join(external, 'keep.txt'), 'must survive a refused export\n');
      const approved = join(repositoryRoot, 'application', 'build');
      await symlink(external, approved);
      await run({ boundaries: { approvedOutputDirectory: approved, repositoryRoot }, approved });
      expect(existsSync(join(external, 'keep.txt'))).toBe(true);
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  }

  test('refuses the approved build directory itself', async () => {
    await withExternalDirectory(async ({ boundaries, approved }) => {
      expect(() => assertSafeOutputDirectory(approved, boundaries)).toThrow(
        'symlinked output directory',
      );
    });
  });

  test('refuses a path beneath the approved build directory', async () => {
    await withExternalDirectory(async ({ boundaries, approved }) => {
      expect(() => assertSafeOutputDirectory(join(approved, 'nested'), boundaries)).toThrow(
        'symlinked output directory',
      );
    });
  });

  test('refuses an explicit output directory that is itself a symlink', async () => {
    await withExternalDirectory(async ({ boundaries }) => {
      const requested = createTemporaryPath('cinder-static-export-requested');
      await symlink(boundaries.approvedOutputDirectory, requested);
      try {
        expect(() => assertSafeOutputDirectory(requested, boundaries)).toThrow(
          'symlinked output directory',
        );
      } finally {
        removeTemporaryPath(requested);
      }
    });
  });
});

test('rejects sitemap route drift and duplicate URLs', () => {
  const baseUrl = 'https://cinder.website';
  const routes = ['/', '/page/button'];
  const valid = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset><url><loc>https://cinder.website/</loc></url><url><loc>https://cinder.website/page/button</loc></url></urlset>`;
  expect(() => assertSitemapMatchesRoutes(valid, baseUrl, routes)).not.toThrow();
  expect(() =>
    assertSitemapMatchesRoutes(valid.replace('/page/button', '/page/card'), baseUrl, routes),
  ).toThrow('missing');
  expect(() => assertSitemapMatchesRoutes(valid, baseUrl, ['/'])).toThrow('count');
  expect(() => assertSitemapMatchesRoutes(valid, baseUrl, ['/'], false)).not.toThrow();
});

test('rejects duplicate canonical tags and malformed JSON-LD', () => {
  const html = [
    '<link rel="canonical" href="https://cinder.website/page/button"/>',
    '<meta name="description" content="Button docs"/>',
    '<meta property="og:title" content="Button"/>',
    '<meta property="og:description" content="Button docs"/>',
    '<meta property="og:url" content="https://cinder.website/page/button"/>',
    '<meta property="og:image" content="https://cinder.website/social.png"/>',
    '<meta name="twitter:card" content="summary_large_image"/>',
    '<script type="application/ld+json">{"@context":"https://schema.org"}</script>',
  ].join('');
  expect(() =>
    assertDocumentationMetadata('button', html, 'https://cinder.website', '/page/button'),
  ).not.toThrow();
  expect(() =>
    assertDocumentationMetadata(
      'button',
      `${html}<link rel="canonical" href="https://cinder.website/page/button" />`,
      'https://cinder.website',
      '/page/button',
    ),
  ).toThrow('one canonical');

  let malformedJsonLdError: unknown;
  try {
    assertDocumentationMetadata(
      'button',
      html.replace('{"@context":"https://schema.org"}', '{'),
      'https://cinder.website',
      '/page/button',
    );
  } catch (error) {
    malformedJsonLdError = error;
  }
  expect(malformedJsonLdError).toBeInstanceOf(Error);
  expect((malformedJsonLdError as Error).cause).toBeInstanceOf(SyntaxError);
});

test('HTML asset discovery normalizes query-configured routes to one static path', () => {
  expect(assetUrlsFromHtml('<iframe src="/page/button?preview=1"></iframe>')).toEqual([
    '/page/button',
  ]);
});

test('HTML asset discovery ignores navigation anchors', () => {
  /*
   * Anchors are navigation, not subresources. Since the documentation pages
   * became server-rendered, their markup carries example content with
   * illustrative links — `examples/side-navigation/basic.example.svelte` renders
   * `href="/projects/atlas"`. `render()` throws on any non-2xx, so crawling
   * anchors failed the entire export with `/projects/atlas → HTTP 404`.
   *
   * Real routes are enumerated explicitly by runStaticExport, so dropping
   * anchors costs no coverage.
   */
  expect(
    assetUrlsFromHtml(
      '<a href="/projects/atlas">Atlas</a><a href="/c/button">Button</a><nav><a href="/page/badge">Badge</a></nav>',
    ),
  ).toEqual([]);
});

test('HTML asset discovery collects stylesheets, scripts, and media', () => {
  const urls = assetUrlsFromHtml(
    [
      '<link rel="stylesheet" href="/styles/shell.css" />',
      '<link href="/styles/all.css" rel="stylesheet" />',
      '<script type="module" src="/shell-bundle/shell.js"></script>',
      '<img src="/social.png" alt="" />',
      '<iframe src="/page/button?preview=1"></iframe>',
      '<a href="/should-be-ignored">nope</a>',
    ].join(''),
  );

  expect(urls).toEqual([
    '/styles/shell.css',
    '/styles/all.css',
    '/shell-bundle/shell.js',
    '/social.png',
    '/page/button',
  ]);
});

test('HTML asset discovery skips the SSE stream, which has no static form', () => {
  expect(assetUrlsFromHtml('<script src="/events"></script>')).toEqual([]);
});

test('HTML asset discovery does not carry regex state between calls', () => {
  // A shared `/g` regex would resume from the previous call's lastIndex and miss
  // the first match on the second invocation.
  const html = '<link rel="stylesheet" href="/styles/shell.css" />';

  expect(assetUrlsFromHtml(html)).toEqual(['/styles/shell.css']);
  expect(assetUrlsFromHtml(html)).toEqual(['/styles/shell.css']);
});

test('initial payload includes static imports but excludes reader-triggered dynamic imports', async () => {
  const outputDirectory = await mkdtemp(join(tmpdir(), 'cinder-initial-payload-'));
  try {
    await mkdir(join(outputDirectory, 'shell-bundle'), { recursive: true });
    await mkdir(join(outputDirectory, 'playground-styles'), { recursive: true });
    await writeFile(
      join(outputDirectory, 'index.html'),
      '<link rel="stylesheet" href="/playground-styles/landing.css"><script type="module" data-velveteen-start>import {start} from "/shell-bundle/shell.js";</script>',
    );
    await writeFile(
      join(outputDirectory, 'shell-bundle', 'shell.js'),
      'import"/shell-bundle/shared.js";import("/shell-bundle/lazy.js");',
    );
    await writeFile(join(outputDirectory, 'shell-bundle', 'shared.js'), 'export const shared = 1;');
    await writeFile(join(outputDirectory, 'shell-bundle', 'lazy.js'), 'export const lazy = 1;');
    await writeFile(
      join(outputDirectory, 'playground-styles', 'landing.css'),
      ':root { color: canvas; }',
    );

    const payload = await initialRoutePayload('/', outputDirectory);

    expect(payload.urls).toEqual([
      '/',
      '/playground-styles/landing.css',
      '/shell-bundle/shared.js',
      '/shell-bundle/shell.js',
    ]);
    expect(payload.transferBytes).toBeGreaterThan(0);
    expect(payload.decodedBytes).toBeGreaterThan(0);
  } finally {
    await rm(outputDirectory, { recursive: true, force: true });
  }
});

describe('static export', () => {
  test('writes the root landing shell instead of a redirect', async () => {
    const outputDirectory = await mkdtemp(join(tmpdir(), 'cinder-static-export-'));
    try {
      const { files: rendered } = await runStaticExport({
        outputDirectory,
        sidebarComponents: ['button'],
        allComponents: [],
        publishedVersion: noRegistryVersion,
      });
      const indexHtml = await readFile(join(outputDirectory, 'index.html'), 'utf8');

      expect(indexHtml).toContain('id="shell-root"');
      expect(indexHtml).toContain('id="velveteen-data"');
      expect(indexHtml).toContain('Components for product interfaces');
      const catalogHtml = await readFile(join(outputDirectory, 'catalog', 'index.html'), 'utf8');
      expect(catalogHtml).toContain('id="tables-and-grids"');
      expect(catalogHtml).toContain(
        '<link rel="canonical" href="https://cinder.website/catalog"/>',
      );
      expect(catalogHtml).toContain('href="/page/data-grid"');
      const guideHtml = await readFile(join(outputDirectory, 'guide', 'index.html'), 'utf8');
      expect(guideHtml).toContain('id="prose-title"');
      expect(guideHtml).toContain('<link rel="canonical" href="https://cinder.website/guide"/>');
      const mcpServerHtml = await readFile(
        join(outputDirectory, 'mcp-server', 'index.html'),
        'utf8',
      );
      expect(mcpServerHtml).toContain(
        '<link rel="canonical" href="https://cinder.website/mcp-server"/>',
      );
      expect(indexHtml).toMatch(
        /\/assets\/[a-f0-9]{64}\/_assets\/entries\/browser-registry-\w+\.js/,
      );
      expect(indexHtml).toMatch(/\/assets\/[a-f0-9]{64}\/playground-styles\/landing\.css/);
      expect(indexHtml).not.toContain('http-equiv="refresh"');
      const buttonDataPath = await staticPageDataPath('/page/button');
      expect(rendered.has(buttonDataPath)).toBe(true);
      const pageData = await readFile(join(outputDirectory, buttonDataPath.slice(1)), 'utf8');
      expect(pageData).toContain('examples');
      expect(pageData).toContain('prerendered');
      expect(indexHtml).not.toContain('data-canonical-documentation');
      expect(indexHtml).toContain('<link rel="canonical" href="https://cinder.website/"/>');
      expect(indexHtml).toContain('<script type="application/ld+json">');
      expect([...rendered].some((url) => url.endsWith('/social.png'))).toBe(true);
      expect(rendered.has('/sitemap.xml')).toBe(true);
      expect(rendered.has('/robots.txt')).toBe(true);
      // The one-year rule names the directory this build's assets are really in.
      const cachedDirectory = /^(\/assets\/[0-9a-f]{64})\/\*\n  cache-control: .*immutable$/m.exec(
        await readFile(join(outputDirectory, '_headers'), 'utf8'),
      )?.[1];
      expect(cachedDirectory).toBeDefined();
      expect(rendered.has(`${cachedDirectory}/social.png`)).toBe(true);
      // The MCP server's per-component detail, for a package with no documentation page too.
      expect(rendered.has('/mcp-knowledge/terminal/terminal.json')).toBe(true);
      const terminalDetail: unknown = JSON.parse(
        await readFile(join(outputDirectory, 'mcp-knowledge', 'terminal', 'terminal.json'), 'utf8'),
      );
      expect(terminalDetail).toHaveProperty('props');
      expect(rendered.has('/mcp-knowledge/packages.json')).toBe(true);
      // The host serves 404.html for an address no file matches; its assets are fingerprinted too.
      const notFoundHtml = await readFile(join(outputDirectory, '404.html'), 'utf8');
      expect(notFoundHtml).toContain('Page not found');
      expect(notFoundHtml).toContain('role="search"');
      // A failed stylesheet is only noticed by a script that runs before it.
      for (const html of [indexHtml, guideHtml, mcpServerHtml, notFoundHtml]) {
        const reload = html.indexOf(MISSING_ASSET_RELOAD);
        expect(reload).toBeGreaterThan(-1);
        expect(reload).toBeLessThan(html.indexOf('<link rel="stylesheet"'));
      }
      expect(notFoundHtml).toMatch(/href="\/assets\/[a-f0-9]{64}\/styles\/all\.css"/);
      const socialImageUrl = [...rendered].find((url) => url.endsWith('/social.png'));
      if (socialImageUrl === undefined) throw new Error('missing fingerprinted social image');
      const socialImage = new Uint8Array(
        await readFile(join(outputDirectory, socialImageUrl.slice(1))),
      );
      expect([...socialImage.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      expect(await readFile(join(outputDirectory, 'sitemap.xml'), 'utf8')).toContain(
        'https://cinder.website/page/button',
      );
      expect(await readFile(join(outputDirectory, 'robots.txt'), 'utf8')).toContain(
        'Sitemap: https://cinder.website/sitemap.xml',
      );
      expect([...rendered].some((url) => url.endsWith('/playground-styles/landing.css'))).toBe(
        true,
      );

      // The theme builder: an indexable workbench and a noindex preview frame, each a clean
      // directory URL, with the sitemap listing only the workbench.
      const builderHtml = await readFile(
        join(outputDirectory, 'theme-builder', 'index.html'),
        'utf8',
      );
      const previewHtml = await readFile(
        join(outputDirectory, 'theme-builder', 'preview', 'index.html'),
        'utf8',
      );
      expect(builderHtml).toContain(
        '<link rel="canonical" href="https://cinder.website/theme-builder"/>',
      );
      expect(builderHtml).toMatch(
        /\/assets\/[a-f0-9]{64}\/_assets\/entries\/browser-registry-[a-z0-9]+\.js/,
      );
      // Both pages import their own Cinder sheet from route CSS, outside the HTML asset list.
      const routeStyles = await Promise.all(
        [...rendered]
          .filter((url) => url.includes('/_assets/') && url.endsWith('.css'))
          .map((url) => readFile(join(outputDirectory, url.slice(1)), 'utf8')),
      );
      for (const name of ['theme-builder', 'theme-preview']) {
        const stylesheet = [...rendered].find((url) =>
          url.endsWith(`/playground-styles/${name}.css`),
        );
        if (!stylesheet) throw new Error(`the ${name} stylesheet was not exported`);
        expect(stylesheet).toMatch(/^\/assets\/[a-f0-9]{64}\//);
        expect(routeStyles.some((css) => css.includes(stylesheet))).toBe(true);
      }
      // The builder starts its evaluation workers by URL, so no import names the worker file:
      // it is exported by name, and the builder bundle carries its fingerprinted URL.
      const workerUrl = [...rendered].find((url) =>
        url.endsWith('/theme-builder-bundle/theme-runtime-worker.js'),
      );
      if (workerUrl === undefined) throw new Error('the evaluation worker was not exported');
      expect(workerUrl).toMatch(/^\/assets\/[a-f0-9]{64}\//);
      const builderGraph = await Promise.all(
        [...rendered]
          .filter((url) => url.includes('/_assets/') && url.endsWith('.js'))
          .map((url) => readFile(join(outputDirectory, url.slice(1)), 'utf8')),
      );
      expect(builderGraph.some((code) => code.includes(workerUrl))).toBe(true);
      expect(previewHtml).toContain('<meta name="robots" content="noindex"/>');
      expect(previewHtml).not.toContain('rel="canonical"');
      expect(previewHtml).toMatch(
        /\/assets\/[a-f0-9]{64}\/_assets\/entries\/browser-registry-[a-z0-9]+\.js/,
      );
      const sitemap = await readFile(join(outputDirectory, 'sitemap.xml'), 'utf8');
      expect(sitemap).toContain('<loc>https://cinder.website/theme-builder</loc>');
      expect(sitemap).not.toContain('/theme-builder/preview');
      // The documentation landing page loads none of the builder's bundles.
      expect(indexHtml).not.toContain('theme-builder-bundle');

      // A component page's first load holds the shared documentation stylesheet and its own
      // component's sidecars only, so a new component never grows another component's page.
      const buttonPayload = await initialRoutePayload('/page/button', outputDirectory);
      const fingerprintPrefix = /^\/assets\/[a-f0-9]{64}/;
      const buttonStylesheets = buttonPayload.urls
        .map((url) => url.replace(fingerprintPrefix, ''))
        .filter((url) => url.endsWith('.css'));
      const ownSidecars = documentationExampleStylesheetUrls(
        CINDER_COMPONENT_SOURCE,
        'button',
        await discoverExamples('button'),
      );
      expect(buttonStylesheets).toContain('/playground-styles/documentation.css');
      expect(buttonStylesheets).not.toContain('/playground-styles/landing.css');
      const buttonSidecars = buttonStylesheets.filter((url) => url.startsWith('/components/'));
      expect(buttonSidecars.toSorted()).toEqual(ownSidecars.toSorted());
      expect(buttonStylesheets).not.toContain('/components/carousel/carousel.css');
    } finally {
      await rm(outputDirectory, { recursive: true, force: true });
    }
  });

  // CIN-588 preservation: a route the export cannot resolve fails the whole export (the
  // `static-export.ts` entry turns that rejection into a nonzero exit), so a missing page can never
  // deploy as a partial site. A missing asset fails through the same non-2xx path.
  test('rejects the export when a documentation route does not resolve', async () => {
    const outputDirectory = await mkdtemp(join(tmpdir(), 'cinder-static-export-unresolved-'));
    try {
      let message = '';
      try {
        await runStaticExport({
          outputDirectory,
          sidebarComponents: ['button'],
          allComponents: ['not-a-component'],
        });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain('/page/not-a-component');
      expect(message).toContain('HTTP 404');
    } finally {
      await rm(outputDirectory, { recursive: true, force: true });
    }
  });

  test('materializes extracted Chat routes, bundles, documentation, and styles', async () => {
    const outputDirectory = await mkdtemp(join(tmpdir(), 'cinder-static-export-chat-'));
    try {
      const { files: rendered } = await runStaticExport({
        outputDirectory,
        sidebarComponents: ['chat'],
        allComponents: ['chat', 'chat-composer-popover', 'chat-conversation-header'],
        publishedVersion: noRegistryVersion,
      });
      const pageHtml = await readFile(join(outputDirectory, 'page', 'chat', 'index.html'), 'utf8');
      const composerPageHtml = await readFile(
        join(outputDirectory, 'page', 'chat-composer-popover', 'index.html'),
        'utf8',
      );
      const headerPageHtml = await readFile(
        join(outputDirectory, 'page', 'chat-conversation-header', 'index.html'),
        'utf8',
      );
      const fingerprintedAssetUrl = (suffix: string): string => {
        const url = [...rendered].find((candidate) => candidate.endsWith(suffix));
        if (url === undefined) throw new Error(`missing fingerprinted ${suffix}`);
        return url;
      };
      const readFingerprintedAsset = async (suffix: string): Promise<string> => {
        return readFile(join(outputDirectory, fingerprintedAssetUrl(suffix).slice(1)), 'utf8');
      };
      const chatStyles = await readFingerprintedAsset('/package-components/chat/chat/chat.css');
      const composerStyles = await readFingerprintedAsset(
        '/package-components/chat/chat-composer-popover/chat-composer-popover.css',
      );
      const headerStyles = await readFingerprintedAsset(
        '/package-components/chat/chat-conversation-header/chat-conversation-header.css',
      );

      expect(pageHtml).toMatch(
        /\/assets\/[a-f0-9]{64}\/_assets\/entries\/browser-registry-\w+\.js/,
      );
      expect(pageHtml).toMatch(/\/assets\/[a-f0-9]{64}\/package-components\/chat\/chat\/chat\.css/);
      expect(pageHtml).toContain('id="velveteen-data"');
      expect(rendered.has(await staticPageDataPath('/page/chat'))).toBe(true);

      // The canonical documentation page IS /page/<name> now; /c/ is redirected
      // by the hosting configuration and never written to disk.
      expect(rendered.has('/c/chat')).toBe(false);
      expect(pageHtml).toContain('data-component-page');
      expect(pageHtml).toMatch(/<h1[^>]*>.*Chat.*<\/h1>/s);
      expect(rendered.has('/page/chat?preview=1')).toBe(false);
      expect(chatStyles).toContain('.cinder-chat');
      expect(composerStyles).toContain('.chat-composer-popover');
      expect(headerStyles).toContain('.cinder-chat-conversation-header');
      for (const [html, stylesheets] of [
        [
          composerPageHtml,
          [
            '/components/command-menu/command-menu.css',
            '/package-components/chat/chat-composer-popover/chat-composer-popover.css',
          ],
        ],
        [
          headerPageHtml,
          [
            '/components/dropdown/dropdown.css',
            '/package-components/chat/chat-conversation-header/chat-conversation-header.css',
          ],
        ],
      ] as const) {
        for (const suffix of stylesheets) {
          const url = fingerprintedAssetUrl(suffix);
          expect(html).toContain(`href="${url}"`);
          expect(await readFile(join(outputDirectory, url.slice(1)), 'utf8')).not.toBeEmpty();
        }
      }
      expect(rendered.has('/api/manifest/chat')).toBe(true);
      expect(rendered.has('/api/documentation/chat')).toBe(true);
      expect(
        [...rendered].some((url) => url.endsWith('/package-components/chat/chat/chat.css')),
      ).toBe(true);
      expect(
        [...rendered].some((url) => url.endsWith('/components/command-menu/command-menu.css')),
      ).toBe(true);
      expect([...rendered].some((url) => url.endsWith('/components/dropdown/dropdown.css'))).toBe(
        true,
      );
    } finally {
      await rm(outputDirectory, { recursive: true, force: true });
    }
  }, 120_000);
});

describe('assertDocumentationPagesArePreRendered', () => {
  /*
   * The guardrail for the original defect: `/page/<name>` shipped an empty
   * `<div id="app">` plus a bundle, so the deployed site rendered nothing until
   * JavaScript executed — and nothing failed, because the export only checked
   * for a 2xx response.
   */
  const goodPage =
    '<html><body><div id="app"><div data-component-page><h1 id="component-name">Button</h1><div data-readme-code-block><div class="cinder-code-block__highlighted"><pre class="shiki"><code>const x = 1</code></pre></div></div><div id="overview-mount-basic" data-overview-preview-rendered><button>Example</button></div></div></div></body></html>';

  test('accepts pages that carry server-rendered documentation', () => {
    expect(() =>
      assertDocumentationPagesArePreRendered([{ name: 'button', html: goodPage }]),
    ).not.toThrow();
  });

  test('accepts semantic h1 headings inside a server-rendered example', () => {
    const pageWithExampleHeading = goodPage.replace(
      '<button>Example</button>',
      '<section><h1>Example page title</h1></section>',
    );

    expect(() =>
      assertDocumentationPagesArePreRendered([
        { name: 'page-header', html: pageWithExampleHeading },
      ]),
    ).not.toThrow();
  });

  test('accepts an empty page list', () => {
    expect(() => assertDocumentationPagesArePreRendered([])).not.toThrow();
  });

  test('rejects an empty mount root — the original regression', () => {
    expect(() =>
      assertDocumentationPagesArePreRendered([
        { name: 'button', html: '<html><body><div id="app"></div></body></html>' },
      ]),
    ).toThrow(/#app is empty/);
  });

  test('rejects a page missing the documentation root attribute', () => {
    expect(() =>
      assertDocumentationPagesArePreRendered([
        { name: 'badge', html: '<div id="app"><h1>Badge</h1></div>' },
      ]),
    ).toThrow(/data-component-page/);
  });

  test('rejects a page missing its hero heading', () => {
    expect(() =>
      assertDocumentationPagesArePreRendered([
        { name: 'badge', html: '<div id="app"><div data-component-page></div></div>' },
      ]),
    ).toThrow(/<h1/);
  });

  test('rejects documentation code that was exported without syntax highlighting', () => {
    const unhighlighted = goodPage.replace(
      '<pre class="shiki"><code>const x = 1</code></pre>',
      '<pre class="cinder-code-block__pre"><code>const x = 1</code></pre>',
    );

    expect(() =>
      assertDocumentationPagesArePreRendered([{ name: 'button', html: unhighlighted }]),
    ).toThrow(/syntax-highlighted/);
  });

  test('rejects a page when any README code block is unhighlighted', () => {
    const secondHighlightedBlock =
      '<div data-readme-code-block><div class="cinder-code-block__highlighted"><pre class="shiki"><code>const y = 2</code></pre></div></div>';
    const firstUnhighlighted = goodPage
      .replace(
        '<pre class="shiki"><code>const x = 1</code></pre>',
        '<pre class="cinder-code-block__pre"><code>const x = 1</code></pre>',
      )
      .replace('</div></div></body>', `</div>${secondHighlightedBlock}</div></body>`);

    expect(() =>
      assertDocumentationPagesArePreRendered([{ name: 'button', html: firstUnhighlighted }]),
    ).toThrow(/syntax-highlighted/);
  });

  test('accepts plain-text README blocks that have no syntax grammar', () => {
    const plainTextPage = goodPage.replace(
      '<pre class="shiki"><code>const x = 1</code></pre>',
      '<pre data-language="plaintext"><code>key  value</code></pre>',
    );

    expect(() =>
      assertDocumentationPagesArePreRendered([{ name: 'run-step-timeline', html: plainTextPage }]),
    ).not.toThrow();
  });

  test('rejects an overview preview whose exported mount is blank', () => {
    const blankPreview = goodPage.replace(
      '<div id="overview-mount-basic" data-overview-preview-rendered><button>Example</button></div>',
      '<div id="overview-mount-basic"></div>',
    );

    expect(() =>
      assertDocumentationPagesArePreRendered([{ name: 'button', html: blankPreview }]),
    ).toThrow(/overview preview/);
  });

  test('reports every offender and the total, not just the first', () => {
    const error = (() => {
      try {
        assertDocumentationPagesArePreRendered([
          { name: 'button', html: goodPage },
          { name: 'badge', html: '<div id="app"></div>' },
          { name: 'card', html: '<div id="app"></div>' },
        ]);
        return null;
      } catch (thrown) {
        return thrown as Error;
      }
    })();

    expect(error).not.toBeNull();
    expect(error?.message).toContain('2 of 3');
    expect(error?.message).toContain('badge');
    expect(error?.message).toContain('card');
  });
});

describe('assertExactlyOneH1', () => {
  test('accepts one semantic top-level heading', () => {
    expect(() => assertExactlyOneH1('landing', '<main><h1>cinder</h1></main>')).not.toThrow();
  });

  test('rejects duplicate or missing top-level headings', () => {
    expect(() => assertExactlyOneH1('landing', '<h1>cinder</h1><h1>cinder</h1>')).toThrow(
      'landing: expected exactly one h1, found 2',
    );
    expect(() => assertExactlyOneH1('landing', '<main></main>')).toThrow(
      'landing: expected exactly one h1, found 0',
    );
  });
});

test('clears a legacy /c/ tree left by a previous export', async () => {
  const outputDirectory = await mkdtemp(join(tmpdir(), 'cinder-static-export-legacy-'));
  try {
    // Simulate output from before `/c/<name>` became a redirect.
    await mkdir(join(outputDirectory, 'c', 'button'), { recursive: true });
    await writeFile(join(outputDirectory, 'c', 'button', 'index.html'), '<html>stale</html>');

    await runStaticExport({
      outputDirectory,
      sidebarComponents: ['button'],
      allComponents: ['button'],
      publishedVersion: noRegistryVersion,
    });

    // A stale second documentation surface must not survive into build/.
    expect(existsSync(join(outputDirectory, 'c'))).toBe(false);
  } finally {
    await rm(outputDirectory, { recursive: true, force: true });
  }
}, 120_000);
