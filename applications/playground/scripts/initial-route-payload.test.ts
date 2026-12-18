import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertInitialRoutePayloadBudgets, initialRoutePayload } from './initial-route-payload';

let outputDirectory: string;

beforeEach(async () => {
  outputDirectory = await mkdtemp(join(tmpdir(), 'initial-route-payload-'));
});

afterEach(async () => {
  await rm(outputDirectory, { recursive: true, force: true });
});

async function writeExport(files: Record<string, string>): Promise<void> {
  for (const [path, contents] of Object.entries(files)) {
    const filePath = join(outputDirectory, path);
    await mkdir(join(filePath, '..'), { recursive: true });
    await writeFile(filePath, contents);
  }
}

const byteLength = (text: string) => new TextEncoder().encode(text).byteLength;
const gzipLength = (text: string) => Bun.gzipSync(new TextEncoder().encode(text)).byteLength;

describe('initialRoutePayload', () => {
  test('records each statically reachable asset with its own sizes and skips dynamic imports', async () => {
    const entry = `import "/chunks/shared.js";\nconst later = () => import("/chunks/deferred.js");\n`;
    const shared = `export const shared = "${'a'.repeat(400)}";\n`;
    const stylesheet = `.page { color: red; }\n`;
    const html = `<!doctype html><link rel="stylesheet" href="/page.css"><script type="module" src="/entry.js"></script>`;
    await writeExport({
      'index.html': html,
      'entry.js': entry,
      'chunks/shared.js': shared,
      'chunks/deferred.js': 'export const deferred = 1;\n',
      'page.css': stylesheet,
    });

    const payload = await initialRoutePayload('/', outputDirectory);

    expect(payload.assets.map((asset) => asset.url).toSorted()).toEqual([
      '/',
      '/chunks/shared.js',
      '/entry.js',
      '/page.css',
    ]);
    expect(payload.urls).toEqual(payload.assets.map((asset) => asset.url).toSorted());
    expect(payload.assets[0]).toEqual({
      url: '/chunks/shared.js',
      decodedBytes: byteLength(shared),
      transferBytes: gzipLength(shared),
    });
    const sizes = new Map(payload.assets.map((asset) => [asset.url, asset]));
    expect(sizes.get('/page.css')).toEqual({
      url: '/page.css',
      decodedBytes: byteLength(stylesheet),
      transferBytes: gzipLength(stylesheet),
    });
    expect(payload.decodedBytes).toBe(
      payload.assets.reduce((sum, asset) => sum + asset.decodedBytes, 0),
    );
    expect(payload.transferBytes).toBe(
      payload.assets.reduce((sum, asset) => sum + asset.transferBytes, 0),
    );
    const decodedSizes = payload.assets.map((asset) => asset.decodedBytes);
    expect(decodedSizes).toEqual(decodedSizes.toSorted((a, b) => b - a));
  });

  test('names the largest asset first with its sizes when a budget is exceeded', async () => {
    const huge = `export const huge = "${'b'.repeat(900_000)}";\n`;
    await writeExport({
      'index.html': `<!doctype html><script type="module" src="/huge.js"></script><link rel="stylesheet" href="/small.css">`,
      'huge.js': huge,
      'small.css': '.a{color:red}\n',
    });

    const failure = await assertInitialRoutePayloadBudgets(outputDirectory, ['/']).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );

    expect(failure).toBeDefined();
    expect(failure).toContain(`Assets: /huge.js ${byteLength(huge)}/${gzipLength(huge)}, `);
    expect(failure!.indexOf('/huge.js')).toBeLessThan(failure!.indexOf('/small.css'));
  });
});
