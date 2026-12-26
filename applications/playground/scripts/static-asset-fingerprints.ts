import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, extname, join, posix, relative } from 'node:path';

const IMMUTABLE_EXTENSIONS = new Set([
  '.avif',
  '.css',
  '.gif',
  '.ico',
  '.jpeg',
  '.jpg',
  '.js',
  '.mjs',
  '.otf',
  '.png',
  '.svg',
  '.ttf',
  '.webp',
  '.woff',
  '.woff2',
]);
const TEXT_EXTENSIONS = new Set(['', '.css', '.html', '.js', '.json', '.mjs', '.txt', '.xml']);
// Bump this whenever rewriteReferences changes. The final emitted bytes include
// rewritten URLs, so this version makes a transformation-only change produce a
// fresh immutable URL even when source assets are unchanged.
const REWRITE_TRANSFORMATION_VERSION = '2';

export type StaticAssetFingerprintResult = {
  /** Maps an exported mutable path to the content-addressed URL that replaces it. */
  fingerprintedUrlBySourceUrl: ReadonlyMap<string, string>;
  /** The URL path that holds every fingerprinted asset: `/assets/<digest>`. */
  assetDirectory: string;
};

function outputUrl(outputDirectory: string, filePath: string): string {
  return `/${relative(outputDirectory, filePath).replaceAll('\\', '/')}`;
}

async function filesIn(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries
      .toSorted((left, right) => left.name.localeCompare(right.name))
      .map(async (entry) => {
        const filePath = join(directory, entry.name);
        return entry.isDirectory() ? filesIn(filePath) : [filePath];
      }),
  );
  return nested.flat();
}

function immutableAsset(filePath: string): boolean {
  return IMMUTABLE_EXTENSIONS.has(extname(filePath).toLowerCase());
}

function textualAsset(filePath: string): boolean {
  return TEXT_EXTENSIONS.has(extname(filePath).toLowerCase());
}

function urlFromCssSpecifier(sourceUrl: string, specifier: string): string | null {
  if (/^(?:data:|https?:|#)/u.test(specifier)) return null;
  const base = new URL(`https://static-export.local${sourceUrl}`);
  return new URL(specifier, base).pathname;
}

function rewriteCssReferences(
  css: string,
  sourceUrl: string,
  fingerprintedUrlBySourceUrl: ReadonlyMap<string, string>,
): string {
  const replacement = (match: string, specifier: string): string => {
    const source = urlFromCssSpecifier(sourceUrl, specifier);
    const fingerprinted = source === null ? undefined : fingerprintedUrlBySourceUrl.get(source);
    return fingerprinted === undefined ? match : match.replace(specifier, fingerprinted);
  };

  return css
    .replace(/@import\s+(?:url\(\s*)?['"]?([^'"\s)]+)['"]?/gu, replacement)
    .replace(/url\(\s*['"]?([^'"\s)]+)['"]?\s*\)/gu, replacement);
}

function rewriteReferences(
  contents: string,
  sourceUrl: string,
  fingerprintedUrlBySourceUrl: ReadonlyMap<string, string>,
): string {
  // A stylesheet's references are resolved against the stylesheet, never matched as text: a
  // relative import such as `../../components/x.css` ends in the absolute URL
  // `/components/x.css`, so a textual replacement would splice the fingerprint into the middle
  // of the relative path and the browser would resolve it to a doubled `/assets/<hash>/assets/…`
  // URL that does not exist.
  if (extname(sourceUrl).toLowerCase() === '.css') {
    return rewriteCssReferences(contents, sourceUrl, fingerprintedUrlBySourceUrl);
  }
  let rewritten = contents;
  for (const [source, fingerprinted] of fingerprintedUrlBySourceUrl) {
    rewritten = rewritten.replaceAll(source, fingerprinted);
  }
  return rewritten;
}

// Svelte injects scoped CSS into each document. Extracting it through the route
// bundle would also load styles for examples the reader hasn't opened.
async function minifyComponentStyles(html: string): Promise<string> {
  let css = '';
  return new HTMLRewriter()
    .on('style[id^="svelte-"]', {
      async text(chunk) {
        css += chunk.text;
        if (!chunk.lastInTextNode) {
          chunk.remove();
          return;
        }
        // Keep URLs relative to the document. Bun caches virtual inputs by path.
        const path = join(import.meta.dir, `${Bun.hash(css)}.css`);
        const result = await Bun.build({
          entrypoints: [path],
          files: { [path]: css },
          external: ['*'],
          // The `browser` target rewrites `light-dark()` to toggles this page never defines, which
          // drops the declaration. `bun` minifies and leaves the CSS as written.
          target: 'bun',
          minify: true,
        });
        if (!result.success)
          throw new AggregateError(result.logs, 'Could not minify component CSS');
        const output = await result.outputs[0]!.text();
        chunk.replace(output.replaceAll('</', '<\\/'), { html: true });
        css = '';
      },
    })
    .transform(new Response(html))
    .text();
}

/**
 * Replaces every emitted JS, CSS, font, and image with an URL containing the
 * complete static asset set's SHA-256 digest. A shared digest ensures that an
 * asset whose rewritten imports change also receives a new URL. Textual
 * references are rewritten before the old files are removed, so an immutable
 * URL can never serve changed bytes after a deploy.
 */
export async function fingerprintStaticAssets(
  outputDirectory: string,
): Promise<StaticAssetFingerprintResult> {
  const files = await filesIn(outputDirectory);
  const fingerprintedUrlBySourceUrl = new Map<string, string>();
  const bytesBySourceUrl = new Map<string, Uint8Array>();
  const assetSetHash = createHash('sha256');
  assetSetHash.update(`rewrite-transformation:${REWRITE_TRANSFORMATION_VERSION}\0`);

  for (const filePath of files) {
    if (!immutableAsset(filePath)) continue;
    const sourceUrl = outputUrl(outputDirectory, filePath);
    const bytes = new Uint8Array(await readFile(filePath));
    bytesBySourceUrl.set(sourceUrl, bytes);
    assetSetHash.update(sourceUrl).update('\0').update(bytes).update('\0');
  }

  const assetDirectory = `/assets/${assetSetHash.digest('hex')}`;
  for (const sourceUrl of bytesBySourceUrl.keys()) {
    fingerprintedUrlBySourceUrl.set(sourceUrl, posix.join(assetDirectory, sourceUrl));
  }

  for (const filePath of files) {
    if (!textualAsset(filePath)) continue;
    const sourceUrl = outputUrl(outputDirectory, filePath);
    const contents = await readFile(filePath, 'utf8');
    const source = extname(filePath) === '.html' ? await minifyComponentStyles(contents) : contents;
    const rewritten = rewriteReferences(source, sourceUrl, fingerprintedUrlBySourceUrl);
    if (rewritten !== contents) await writeFile(filePath, rewritten);
  }

  for (const [sourceUrl, fingerprintedUrl] of fingerprintedUrlBySourceUrl) {
    const outputPath = join(outputDirectory, fingerprintedUrl.slice(1));
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, await readFile(join(outputDirectory, sourceUrl.slice(1))));
  }

  await Promise.all(
    [...fingerprintedUrlBySourceUrl.keys()].map((sourceUrl) =>
      rm(join(outputDirectory, sourceUrl.slice(1))),
    ),
  );
  return { fingerprintedUrlBySourceUrl, assetDirectory };
}
