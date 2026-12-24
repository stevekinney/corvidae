import { expect, test } from 'bun:test';

import staticHostConfiguration from '../static-host.json';
import {
  assetHeadersFile,
  headersFor,
  parseStaticHostConfiguration,
} from './static-host-policy.ts';

const configuration = parseStaticHostConfiguration(staticHostConfiguration);
const assetDirectory = '/assets/0a1b';

/** The headers a `_headers` file gives a path, for the trailing `*` patterns this file uses. */
function headersFromFile(file: string, pathname: string): Record<string, string> {
  const headers: Record<string, string> = {};
  let applies = false;
  for (const line of file.trimEnd().split('\n')) {
    // Cloudflare's limit for one line of a `_headers` file.
    expect(line.length).toBeLessThanOrEqual(2000);
    if (line.startsWith('/')) {
      expect(line).toEndWith('/*');
      applies = pathname.startsWith(line.slice(0, -1));
      continue;
    }
    const separator = line.indexOf(':');
    if (applies) headers[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }
  return headers;
}

test('gives assets that skip the Worker the headers the Worker would set', () => {
  const pathname = `${assetDirectory}/_assets/chunks/entry.js`;
  const written = headersFromFile(assetHeadersFile(configuration, assetDirectory), pathname);
  expect(written).toEqual(Object.fromEntries(headersFor(configuration, pathname, 200)));
  expect(written).toMatchObject({
    'cache-control': 'public, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
  });
});

test('never lets a browser keep the 404 for an asset of another build', () => {
  const file = assetHeadersFile(configuration, assetDirectory);
  for (const pathname of ['/assets/2c3d/_assets/chunks/entry.js', '/assets/missing.js']) {
    const written = headersFromFile(file, pathname);
    expect(written).not.toHaveProperty('cache-control');
    expect(written).toHaveProperty('content-security-policy');
  }
});
