/**
 * Serves the static export in `build/` with clean URLs (`/theme-builder` answers from
 * `theme-builder/index.html`) and literal files. It applies none of `static-host.json`: no response
 * headers, redirects or rewrites. It exists so the browser tests can drive the exported site; it
 * is not a deployment.
 *
 * Usage: bun scripts/serve-static-export.ts --port 54232
 */

import { exitWhenOrphaned } from '@lostgradient/testing/exit-when-orphaned';
import { stat } from 'node:fs/promises';
import { join, normalize, sep } from 'node:path';

const buildDirectory = join(import.meta.dirname, '..', 'build');

function parsePort(): number {
  const flag = process.argv.indexOf('--port');
  const port = Number(flag === -1 ? Number.NaN : process.argv[flag + 1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('serve-static-export: pass --port <1-65535>');
  }
  return port;
}

async function isFile(path: string): Promise<boolean> {
  try {
    const entry = await stat(path);
    return entry.isFile();
  } catch {
    return false;
  }
}

async function resolveFile(pathname: string): Promise<ReturnType<typeof Bun.file> | null> {
  const target = normalize(join(buildDirectory, decodeURIComponent(pathname)));
  if (target !== buildDirectory && !target.startsWith(buildDirectory + sep)) return null;
  for (const candidate of [target, join(target, 'index.html'), `${target}.html`]) {
    if (await isFile(candidate)) return Bun.file(candidate);
  }
  return null;
}

const port = parsePort();
// Playwright starts this server; a run killed outright must not leave it behind.
exitWhenOrphaned();
Bun.serve({
  hostname: '127.0.0.1',
  port,
  async fetch(request) {
    const file = await resolveFile(new URL(request.url).pathname);
    if (file !== null) return new Response(file);
    // As the deployed host does, an address no file serves gets the export's own 404 page.
    const notFound = await resolveFile('/404.html');
    if (notFound === null) return new Response('Not Found', { status: 404 });
    return new Response(notFound, {
      status: 404,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  },
});
process.stdout.write(`[serve-static-export] http://127.0.0.1:${port}\n`);
