type HeaderPair = { key: string; value: string };
type HeaderRule = { source: string; headers: HeaderPair[] };
type RedirectRule = { source: string; destination: string; statusCode: number };
type RewriteRule = { source: string; destination: string };

export type StaticHostConfiguration = {
  cleanUrls: boolean;
  rewrites: RewriteRule[];
  redirects: RedirectRule[];
  headers: HeaderRule[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringField(rule: Record<string, unknown>, field: string, owner: string): string {
  const value = rule[field];
  if (typeof value !== 'string' || !value.startsWith('/')) {
    throw new Error(`[static-playground] static-host.json ${owner}.${field} must be a path`);
  }
  return value;
}

function listField(configuration: Record<string, unknown>, field: string): unknown[] {
  const value = configuration[field] ?? [];
  if (!Array.isArray(value))
    throw new Error(`[static-playground] static-host.json ${field} is not a list`);
  return value;
}

/** Read the routing half of a `static-host.json` value, rejecting any shape this host cannot honor. */
export function parseStaticHostConfiguration(value: unknown): StaticHostConfiguration {
  if (!isRecord(value))
    throw new Error('[static-playground] static-host.json must contain an object');
  const records = (field: string) =>
    listField(value, field).map((rule) => {
      if (!isRecord(rule)) throw new Error(`[static-playground] static-host.json ${field} entry`);
      return rule;
    });
  return {
    cleanUrls: value['cleanUrls'] === true,
    rewrites: records('rewrites').map((rule) => ({
      source: stringField(rule, 'source', 'rewrites'),
      destination: stringField(rule, 'destination', 'rewrites'),
    })),
    redirects: records('redirects').map((rule) => {
      const statusCode = rule['statusCode'] ?? (rule['permanent'] === false ? 307 : 308);
      if (typeof statusCode !== 'number' || statusCode < 300 || statusCode > 399) {
        throw new Error('[static-playground] static-host.json redirects.statusCode must be 3xx');
      }
      return {
        source: stringField(rule, 'source', 'redirects'),
        destination: stringField(rule, 'destination', 'redirects'),
        statusCode,
      };
    }),
    headers: records('headers').map((rule) => {
      const pairs = rule['headers'];
      if (
        !Array.isArray(pairs) ||
        !pairs.every(
          (pair): pair is HeaderPair =>
            isRecord(pair) && typeof pair['key'] === 'string' && typeof pair['value'] === 'string',
        )
      ) {
        throw new Error(
          '[static-playground] static-host.json headers entries need key/value pairs',
        );
      }
      return { source: stringField(rule, 'source', 'headers'), headers: pairs };
    }),
  };
}

/**
 * The index of the `)` that closes the group opened at `start`, or -1. Groups nest: Vercel sources
 * such as `/((?!theme-builder/preview$).*)` carry a lookahead inside the outer group.
 */
function closingParenthesis(source: string, start: number): number {
  let depth = 0;
  for (let index = start; index < source.length; index += 1) {
    const character = source[index];
    if (character === '\\') index += 1;
    else if (character === '(') depth += 1;
    else if (character === ')' && --depth === 0) return index;
  }
  return -1;
}

/**
 * Compile a Vercel `source` (path-to-regexp syntax: `:name` parameters and `(...)` groups) into an
 * anchored expression whose named groups carry the parameters.
 */
export function compileRouteSource(source: string): RegExp {
  let pattern = '';
  let index = 0;
  while (index < source.length) {
    const character = source[index]!;
    if (character === ':') {
      const name = /^[A-Za-z_]\w*/.exec(source.slice(index + 1))?.[0];
      if (name === undefined) throw new Error(`[static-playground] bad route source ${source}`);
      pattern += `(?<${name}>[^/]+)`;
      index += name.length + 1;
    } else if (character === '(') {
      const end = closingParenthesis(source, index);
      if (end === -1) throw new Error(`[static-playground] bad route source ${source}`);
      pattern += source.slice(index, end + 1);
      index = end + 1;
    } else {
      pattern += character.replace(/[.*+?^${}|[\]\\/]/g, '\\$&');
      index += 1;
    }
  }
  return new RegExp(`^${pattern}$`);
}

export function substitute(destination: string, match: RegExpExecArray): string {
  return destination.replace(/:([A-Za-z_]\w*)/g, (_whole, name: string) => {
    return match.groups?.[name] ?? `:${name}`;
  });
}

/**
 * The configured headers for an answer. An error is never stored: while a deploy rolls out, an asset
 * can be missing for a moment, and its path's year-long caching would keep that 404 in the browser.
 */
export function headersFor(
  configuration: StaticHostConfiguration,
  pathname: string,
  status: number,
): Headers {
  const headers = new Headers();
  for (const rule of configuration.headers) {
    if (!compileRouteSource(rule.source).test(pathname)) continue;
    for (const { key, value } of rule.headers) headers.set(key, value);
  }
  if (status >= 400) headers.set('Cache-Control', 'no-store');
  return headers;
}

/**
 * The `_headers` file for `/assets/*`, the only paths Cloudflare serves without running the Worker
 * (`run_worker_first` in `wrangler.jsonc`). It carries the headers the Worker would have set, so a
 * `static-host.json` header rule must cover all of `/assets/` or none of it.
 *
 * A `_headers` rule also applies to a 404, so `Cache-Control` names only `assetDirectory`, this
 * build's `/assets/<digest>`. While a deploy spreads, a new page can ask a server that still holds
 * the previous build for its assets, and the browser must not keep that 404 for a year. A file
 * missing from this build's own directory stays missing, because the digest covers every asset.
 */
export function assetHeadersFile(
  configuration: StaticHostConfiguration,
  assetDirectory: string,
): string {
  const everyAsset = headersFor(configuration, '/assets/file', 200);
  const cacheControl = everyAsset.get('Cache-Control');
  everyAsset.delete('Cache-Control');
  const lines = ['/assets/*', ...[...everyAsset].map(([name, value]) => `  ${name}: ${value}`)];
  if (cacheControl !== null) {
    lines.push(`${assetDirectory}/*`, `  cache-control: ${cacheControl}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Resolve a legacy redirect before asking the static host for an asset. */
export function staticRedirect(
  configuration: StaticHostConfiguration,
  url: URL,
): Response | undefined {
  for (const redirect of configuration.redirects) {
    const match = compileRouteSource(redirect.source).exec(url.pathname);
    if (match === null) continue;
    const headers = headersFor(configuration, url.pathname, redirect.statusCode);
    headers.set('Location', `${substitute(redirect.destination, match)}${url.search}`);
    return new Response(null, { status: redirect.statusCode, headers });
  }
  return undefined;
}
