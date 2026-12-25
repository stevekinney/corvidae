/** Verify both theme documents and their browser entry against the real request handler. */
import { describe, expect, it } from 'bun:test';

import { assertThemeBuilderPages } from '../scripts/static-export.ts';
import { handleRequest, PORT } from './playground-server.ts';
import { SITE_ORIGIN } from './site-origin.ts';

/** Another host than the published one, which every canonical link must still name. */
const ORIGIN = `http://localhost:${PORT}`;

/** The thirteen approved regression routes. */
const REGRESSION_ROUTES = [
  '/',
  '/page/button',
  '/page/input',
  '/page/select',
  '/page/checkbox',
  '/page/tabs',
  '/page/callout',
  '/page/table',
  '/page/line-chart',
  '/page/modal',
  '/page/popover',
  '/theme-builder',
  '/theme-builder/preview',
] as const;

type CapturedResponse = {
  status: number;
  contentType: string | null;
  cacheControl: string | null;
  body: string;
};

async function capture(path: string): Promise<CapturedResponse> {
  const response = await handleRequest(new Request(`${ORIGIN}${path}`));
  return {
    status: response.status,
    contentType: response.headers.get('Content-Type'),
    cacheControl: response.headers.get('Cache-Control'),
    body: await response.text(),
  };
}

const captured = new Map<string, CapturedResponse>();
for (const path of [...REGRESSION_ROUTES, '/theme-builder-bundle/theme-runtime-worker.js']) {
  captured.set(path, await capture(path));
}
const builder = captured.get('/theme-builder')!.body;
const registryUrl = /data-velveteen-start>import \{start\} from "([^"]+)"/.exec(builder)?.[1];
if (registryUrl === undefined) throw new Error('Theme builder did not include a Velveteen entry');
captured.set(registryUrl, await capture(registryUrl));

function get(path: string): CapturedResponse {
  const response = captured.get(path);
  if (response === undefined) throw new Error(`[routes.test] ${path} was not captured`);
  return response;
}
const html = (path: string): string => get(path).body;

describe('the thirteen regression routes', () => {
  it('lists exactly thirteen routes', () => {
    expect(new Set(REGRESSION_ROUTES).size).toBe(13);
  });

  it.each([...REGRESSION_ROUTES])('%s answers 200 HTML on a direct request', (path) => {
    const response = get(path);
    expect(response.status).toBe(200);
    expect(response.contentType).toContain('text/html');
    expect(response.body.startsWith('<!DOCTYPE html>')).toBe(true);
  });
});

describe('/theme-builder', () => {
  it('has its own canonical URL and is indexable', () => {
    const page = html('/theme-builder');
    expect(page).toContain(`<link rel="canonical" href="${SITE_ORIGIN}/theme-builder"/>`);
    expect(page.split('rel="canonical"')).toHaveLength(2);
    expect(page).not.toContain('noindex');
  });

  it('starts Velveteen into the workbench route', () => {
    const page = html('/theme-builder');
    expect(page).toContain('id="theme-builder-root"');
    expect(page).toContain('data-velveteen-start');
    expect(page).not.toContain('/shell-bundle/');
    expect(page).not.toContain('/page-bundle/');
  });
});

describe('/theme-builder/preview', () => {
  it('is noindex and declares no canonical URL', () => {
    const page = html('/theme-builder/preview');
    expect(page).toContain('<meta name="robots" content="noindex"/>');
    expect(page).not.toContain('rel="canonical"');
    expect(page).toContain('id="theme-preview-root"');
    expect(page).toContain('data-velveteen-start');
  });

  it('is rejected by the static export guard when it is indexable or canonical', () => {
    const builder = html('/theme-builder');
    const preview = html('/theme-builder/preview');
    expect(() => assertThemeBuilderPages(builder, preview, SITE_ORIGIN)).not.toThrow();
    const indexable = preview.replace('noindex', 'index');
    expect(() => assertThemeBuilderPages(builder, indexable, SITE_ORIGIN)).toThrow(
      'must be noindex',
    );
    const canonical = preview.replace(
      '</head>',
      `<link rel="canonical" href="${SITE_ORIGIN}/theme-builder/preview"/></head>`,
    );
    expect(() => assertThemeBuilderPages(builder, canonical, SITE_ORIGIN)).toThrow('canonical');
    expect(() => assertThemeBuilderPages(preview, preview, SITE_ORIGIN)).toThrow('canonical');
  });
});

describe('the theme builder assets', () => {
  it('serves the Velveteen entry and the evaluation worker as JavaScript', () => {
    for (const path of [registryUrl, '/theme-builder-bundle/theme-runtime-worker.js']) {
      const response = get(path);
      expect(response.status).toBe(200);
      expect(response.contentType).toContain('javascript');
      expect(response.body.length).toBeGreaterThan(0);
    }
  });
});
