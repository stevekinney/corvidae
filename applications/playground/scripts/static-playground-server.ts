/**
 * A static host for the exported Playground that behaves like the Cloudflare Worker serving it.
 *
 * It serves one directory and nothing else: no development server, no compiler. Routing comes
 * from `applications/playground/static-host.json`, read at startup rather than copied, so a change to
 * the deployed `cleanUrls`, `rewrites`, `redirects`, or `headers` changes what the gate checks.
 * The order is: redirects first, then the filesystem (with clean URLs), then rewrites,
 * and a path that matches no file is a 404 with the export's own `404.html`, as the Worker's
 * `not_found_handling: "404-page"` serves it. Configured headers apply to every matching response,
 * including redirects and 404s, except that an error answer is always `no-store`.
 *
 * `scripts/check-static-playground.ts` runs this as its own child process, so the server's death
 * is a real event the runner must notice:
 *
 *   bun scripts/static-playground-server.ts --directory build --port-file <file>
 */
import { exitWhenOrphaned } from '@lostgradient/testing/exit-when-orphaned';
import { realpathSync, statSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { extname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import {
  compileRouteSource,
  headersFor,
  parseStaticHostConfiguration,
  staticRedirect,
  substitute,
  type StaticHostConfiguration,
} from './static-host-policy.ts';

const PLAYGROUND_ROOT = join(import.meta.dirname, '..');
const STATIC_HOST_CONFIGURATION_PATH = join(PLAYGROUND_ROOT, 'static-host.json');

export async function loadStaticHostConfiguration(
  path = STATIC_HOST_CONFIGURATION_PATH,
): Promise<StaticHostConfiguration> {
  return parseStaticHostConfiguration(await Bun.file(path).json());
}

const CONTENT_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
};

/** The file a decoded path names inside `root`, or undefined when it escapes or is not a file. */
function fileInside(root: string, pathname: string): string | undefined {
  if (pathname.includes('\0') || pathname.split('/').includes('..')) return undefined;
  const candidate = resolve(root, `.${pathname}`);
  try {
    if (!statSync(candidate).isFile()) return undefined;
    const real = relative(realpathSync(root), realpathSync(candidate));
    if (real === '..' || real.startsWith(`..${sep}`)) return undefined;
    return candidate;
  } catch {
    return undefined;
  }
}

function filesystemMatch(
  configuration: StaticHostConfiguration,
  root: string,
  pathname: string,
): string | undefined {
  const trimmed = pathname.replace(/\/+$/, '');
  const candidates = configuration.cleanUrls
    ? [pathname, `${trimmed}.html`, `${trimmed}/index.html`]
    : [pathname, `${trimmed}/index.html`];
  for (const candidate of candidates) {
    if (!candidate.startsWith('/') || candidate.endsWith('/')) continue;
    const file = fileInside(root, candidate);
    if (file !== undefined) return file;
  }
  return undefined;
}

/** Answer one request the way the deployed host would. */
function respondStatically(
  configuration: StaticHostConfiguration,
  root: string,
  request: Request,
): Response {
  const url = new URL(request.url);
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return new Response('Bad Request', {
      status: 400,
      headers: headersFor(configuration, '/', 400),
    });
  }
  const redirect = staticRedirect(configuration, url);
  if (redirect !== undefined) return redirect;
  if (configuration.cleanUrls && pathname.endsWith('.html')) {
    const headers = headersFor(configuration, url.pathname, 308);
    const clean = pathname.replace(/(?:\/index)?\.html$/, '') || '/';
    headers.set('Location', `${clean}${url.search}`);
    return new Response(null, { status: 308, headers });
  }
  let file = filesystemMatch(configuration, root, pathname);
  if (file === undefined) {
    for (const rewrite of configuration.rewrites) {
      const match = compileRouteSource(rewrite.source).exec(url.pathname);
      if (match === null) continue;
      file = fileInside(root, decodeURIComponent(substitute(rewrite.destination, match)));
      if (file !== undefined) break;
    }
  }
  const status = file === undefined ? 404 : 200;
  const headers = headersFor(configuration, url.pathname, status);
  if (file === undefined) {
    // The Worker's `not_found_handling: "404-page"` serves the export's own 404.html.
    const notFound = fileInside(root, '/404.html');
    if (notFound === undefined) return new Response('Not Found', { status, headers });
    headers.set('Content-Type', 'text/html; charset=utf-8');
    return new Response(Bun.file(notFound), { status, headers });
  }
  if (!headers.has('Content-Type')) {
    headers.set(
      'Content-Type',
      CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
    );
  }
  return new Response(Bun.file(file), { status, headers });
}

export type StaticServer = { origin: string; port: number; stop: () => Promise<void> };

export function startStaticServer(options: {
  directory: string;
  configuration: StaticHostConfiguration;
  port?: number;
}): StaticServer {
  const root = resolve(options.directory);
  if (!statSync(root).isDirectory()) {
    throw new Error(`[static-playground] ${root} is not a directory`);
  }
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: options.port ?? 0,
    fetch: (request) => respondStatically(options.configuration, root, request),
  });
  const port = server.port;
  if (port === undefined) throw new Error('[static-playground] the static server bound no port');
  return { origin: `http://127.0.0.1:${port}`, port, stop: () => server.stop(true) };
}

/** Write the port through a rename, so a reader never sees a partial file. */
export async function writePortFile(path: string, port: number): Promise<void> {
  const partial = `${path}.partial`;
  await Bun.write(partial, `${port}\n`);
  await rename(partial, path);
}

async function main(): Promise<void> {
  // The check that starts this server stops it; a check killed outright must not leave it behind.
  exitWhenOrphaned();
  const { values } = parseArgs({
    options: {
      directory: { type: 'string' },
      port: { type: 'string' },
      'port-file': { type: 'string' },
      'static-host-config': { type: 'string' },
    },
    strict: true,
  });
  const portFile = values['port-file'];
  const port = values.port === undefined ? 0 : Number(values.port);
  if (
    values.directory === undefined ||
    (values.port === undefined) === (portFile === undefined) ||
    (values.port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535))
  ) {
    throw new Error(
      'usage: static-playground-server.ts --directory <dir> (--port <port> | --port-file <file>)',
    );
  }
  const server = startStaticServer({
    directory: values.directory,
    port,
    configuration: await loadStaticHostConfiguration(values['static-host-config']),
  });
  if (portFile !== undefined) await writePortFile(portFile, server.port);
  process.stdout.write(`[static-playground] static server listening at ${server.origin}\n`);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
