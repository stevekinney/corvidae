import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test';

import { latestPublishedVersion } from './latest-published-version.ts';

let console_: Array<Mock<(...data: unknown[]) => void>>;

beforeEach(() => {
  console_ = [spyOn(console, 'warn'), spyOn(console, 'error'), spyOn(console, 'log')];
});

afterEach(() => {
  for (const spy of console_) spy.mockRestore();
});

/** A `fetch` that answers `response`, or throws it, and records the URL it was asked for. */
function registry(response: Response | Error) {
  const urls: string[] = [];
  const fetcher = (async (input: string | URL | Request) => {
    urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (response instanceof Error) throw response;
    return response;
  }) as unknown as typeof fetch;
  return { fetcher, urls };
}

describe('latestPublishedVersion', () => {
  test('answers the version the registry names as latest, asking for the scoped name encoded', async () => {
    const { fetcher, urls } = registry(
      Response.json({ name: '@lostgradient/cinder', version: '1.2.3' }),
    );
    expect(await latestPublishedVersion('@lostgradient/cinder', fetcher)).toBe('1.2.3');
    expect(urls).toEqual(['https://registry.npmjs.org/@lostgradient%2Fcinder/latest']);
  });

  test.each([
    { row: 'an unpublished package', response: new Response('{}', { status: 404 }) },
    { row: 'a registry error', response: new Response('down', { status: 503 }) },
    { row: 'a registry that cannot be reached', response: new TypeError('fetch failed') },
    { row: 'an answer that is not JSON', response: new Response('<html>') },
    { row: 'an answer with no version', response: Response.json({ name: 'x' }) },
    { row: 'an answer with an empty version', response: Response.json({ version: '' }) },
  ])('answers null for $row, and says nothing', async ({ response }) => {
    expect(await latestPublishedVersion('terminal', registry(response).fetcher)).toBeNull();
    for (const spy of console_) expect(spy).not.toHaveBeenCalled();
  });
});
