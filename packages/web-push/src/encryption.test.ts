import { expect, test } from 'bun:test';
import { encryptRfcExample, RFC_8291 } from './rfc8291.test-support.ts';

test('reproduces the RFC 8291 example byte for byte', async () => {
  expect(await encryptRfcExample()).toBe(RFC_8291.body);
});
