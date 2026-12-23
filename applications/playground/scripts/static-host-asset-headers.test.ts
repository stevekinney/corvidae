import { expect, test } from 'bun:test';

import staticHostConfiguration from '../static-host.json';
import {
  assetHeadersFile,
  headersFor,
  parseStaticHostConfiguration,
} from './static-host-policy.ts';

test('gives assets that skip the Worker the headers the Worker would set', () => {
  const configuration = parseStaticHostConfiguration(staticHostConfiguration);
  const [pattern, ...lines] = assetHeadersFile(configuration).trimEnd().split('\n');
  expect(pattern).toBe('/assets/*');
  // Cloudflare's limit for one line of a `_headers` file.
  for (const line of lines) expect(line.length).toBeLessThanOrEqual(2000);
  const written = lines.map((line) => {
    const separator = line.indexOf(':');
    return [line.slice(0, separator).trim(), line.slice(separator + 1).trim()];
  });
  expect(written).toEqual([...headersFor(configuration, '/assets/0a1b/_assets/chunks/entry.js')]);
  expect(Object.fromEntries(written)).toMatchObject({
    'cache-control': 'public, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
  });
});
