/**
 * COR-2771: a Cinder Table with a custom `stackBelow` brings its stacked form in an inline `<style>`
 * element, so the pages Interborough serves must not carry a content security policy that forbids
 * one. The only policy the host sets is on the isolated tool-source documents
 * (`tool-source-routes.ts`), which render no Cinder Table. The native document template and Svelte
 * components supply the page head. If a page ever gains a policy, it must allow
 * inline styles (`style-src 'unsafe-inline'`, or a nonce the Table's style carries).
 *
 * It walks the host and source directories, so it runs in the slow lane (COR-2846): a tree walk is
 * load-sensitive and never belongs in the fast default suite.
 */
import { describe, expect, test } from 'bun:test';
import { readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';

const hostDirectory = import.meta.dir;
const applicationRoot = join(hostDirectory, '..', '..');

/** Documents the host serves that are not the application's pages, and render no Cinder Table. */
const NON_PAGE_POLICIES = new Set(['src/host/tool-source-routes.ts']);

const POLICY = /content-security-policy/i;

async function hostSources(): Promise<string[]> {
  const entries = await readdir(hostDirectory, { recursive: true });
  return entries
    .filter((entry) => entry.endsWith('.ts') && !/\.(test|test-support)\.ts$/.test(entry))
    .filter((entry) => !entry.includes('.integration.') && !entry.includes('.slow.'))
    .map((entry) => join(hostDirectory, entry));
}

/** Whether a policy's text lets an inline `<style>` element apply. */
function allowsInlineStyle(policy: string): boolean {
  const directives = new Map(
    policy
      .split(';')
      .map((part) => part.trim().split(/\s+/))
      .filter((tokens) => tokens[0] !== undefined && tokens[0] !== '')
      .map((tokens) => [tokens[0]!.toLowerCase(), tokens.slice(1)] as const),
  );
  const styles =
    directives.get('style-src-elem') ??
    directives.get('style-src') ??
    directives.get('default-src');
  return styles === undefined || styles.includes("'unsafe-inline'") || styles.includes('*');
}

/** Examine page-source meta tags, including attributes in either order and either quote style. */
function documentAllowsInlineStyle(source: string): boolean {
  for (const [tag] of source.matchAll(/<meta\b[^>]*>/gi)) {
    const attributes = new Map<string, string>();
    for (const match of tag.matchAll(/([\w-]+)\s*=\s*(["'])(.*?)\2/g)) {
      attributes.set(match[1]!.toLowerCase(), match[3]!);
    }
    if (attributes.get('http-equiv')?.toLowerCase() === 'content-security-policy') {
      const policy = attributes.get('content');
      if (policy === undefined || !allowsInlineStyle(policy)) return false;
    }
  }
  return true;
}

/** Fail closed if Velveteen starts setting a document response policy header. */
function documentResponseHasNoPolicy(source: string): boolean {
  const start = source.indexOf('export function documentResponse(');
  if (start < 0) return false;
  return !POLICY.test(source.slice(start));
}

describe('Interborough page responses and inline styles', () => {
  test('no page the host serves carries a policy that forbids an inline style', async () => {
    const offenders: string[] = [];
    for (const path of await hostSources()) {
      const source = await Bun.file(path).text();
      if (!POLICY.test(source)) continue;
      const name = relative(applicationRoot, path);
      if (!NON_PAGE_POLICIES.has(name)) offenders.push(name);
    }
    expect(offenders).toEqual([]);

    // Native documents use the host template and can add head elements from Svelte components.
    // The builder supplies that template to Velveteen's document response.
    const sourceDirectory = join(applicationRoot, 'src');
    const entries = await readdir(sourceDirectory, { recursive: true });
    const components = entries
      .filter((entry) => entry.endsWith('.svelte'))
      .map((entry) => join(sourceDirectory, entry));
    const responsePath = join(applicationRoot, '../../packages/velveteen/src/server/responses.ts');
    const responseSource = await Bun.file(responsePath).text();
    expect(
      documentResponseHasNoPolicy(responseSource),
      relative(applicationRoot, responsePath),
    ).toBe(true);
    const documentSources = [
      join(hostDirectory, 'native-document-path.ts'),
      join(applicationRoot, 'scripts/build-native-documents.ts'),
      responsePath,
      ...components,
    ];
    for (const path of documentSources) {
      expect(
        documentAllowsInlineStyle(await Bun.file(path).text()),
        relative(applicationRoot, path),
      ).toBe(true);
    }
  });

  test('the policy check reads style-src, falling back to default-src', () => {
    expect(allowsInlineStyle("default-src 'self'")).toBe(false);
    expect(allowsInlineStyle("default-src 'self'; style-src 'self' 'unsafe-inline'")).toBe(true);
    expect(allowsInlineStyle("script-src 'self'")).toBe(true);
  });

  test('the native document check rejects restrictive meta policies in either attribute order', () => {
    expect(
      documentAllowsInlineStyle(
        '<meta content="default-src \'self\'" http-equiv="Content-Security-Policy">',
      ),
    ).toBe(false);
    expect(
      documentAllowsInlineStyle(
        '<meta http-equiv="Content-Security-Policy" content="style-src \'unsafe-inline\'">',
      ),
    ).toBe(true);
    expect(documentAllowsInlineStyle('<meta http-equiv="Content-Security-Policy">')).toBe(false);
  });

  test('the document response source check catches restrictive response headers', () => {
    expect(
      documentResponseHasNoPolicy('export function documentResponse() { return new Response(); }'),
    ).toBe(true);
    expect(
      documentResponseHasNoPolicy(
        'export function documentResponse() { return new Response("", { headers: { "Content-Security-Policy": "default-src self" } }); }',
      ),
    ).toBe(false);
    expect(documentResponseHasNoPolicy('export function dataResponse() {}')).toBe(false);
  });
});
