import { expect, test } from 'bun:test';

import { originAllowed } from './origin-policy.ts';

test.each([
  { origin: null, allowed: true },
  { origin: 'https://example.com', allowed: true },
  { origin: 'https://example.com:8443', allowed: true },
  { origin: 'http://localhost', allowed: true },
  { origin: 'http://localhost:5173', allowed: true },
  { origin: 'http://127.0.0.1:3000', allowed: true },
  { origin: 'http://[::1]:3000', allowed: true },
  { origin: 'null', allowed: false },
  { origin: '', allowed: false },
  { origin: 'not an origin', allowed: false },
  { origin: 'http://example.com', allowed: false },
  { origin: 'http://localhost.example.com', allowed: false },
  { origin: 'http://127.0.0.1.example.com', allowed: false },
  { origin: 'https://example.com/', allowed: false },
  { origin: 'https://example.com/path', allowed: false },
  { origin: 'https://user@example.com', allowed: false },
  { origin: 'file:///tmp/page.html', allowed: false },
  { origin: 'chrome-extension://abcdef', allowed: false },
])('an origin of $origin is allowed: $allowed', ({ origin, allowed }) => {
  expect(originAllowed(origin)).toBe(allowed);
});
