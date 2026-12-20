import { expect, test } from 'bun:test';

import { unresolvedRequestFailures } from './static-playground-browser-diagnostics.ts';

test('only a healthy matching native media load explains a Chromium cancellation', () => {
  const url = 'http://localhost/media/example.mp3';
  const aborted = { url, resourceType: 'media', error: 'net::ERR_ABORTED' };
  const healthy = { currentSrc: url, readyState: 1, hasError: false };
  const check = (failure = aborted, media = [healthy], browser = 'chromium') =>
    unresolvedRequestFailures([failure], media, 'http://localhost', browser);

  expect(check()).toEqual([]);
  expect(check(aborted, [])).toHaveLength(1);
  expect(check(aborted, [{ ...healthy, currentSrc: `${url}?other` }])).toHaveLength(1);
  expect(check(aborted, [{ ...healthy, readyState: 0 }])).toHaveLength(1);
  expect(check(aborted, [{ ...healthy, hasError: true }])).toHaveLength(1);
  expect(check(aborted, [healthy, { ...healthy, hasError: true }])).toHaveLength(1);
  expect(check(aborted, [healthy, { ...healthy, readyState: 0 }])).toEqual([]);
  expect(check({ ...aborted, resourceType: 'script' })).toHaveLength(1);
  expect(check({ ...aborted, error: 'net::ERR_FAILED' })).toHaveLength(1);
  expect(check(aborted, [healthy], 'firefox')).toHaveLength(1);
  expect(check({ ...aborted, url: 'https://other.example/a' })).toEqual([]);
});
