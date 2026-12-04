import { expect, test } from 'bun:test';
import { env } from 'cloudflare:workers';

const environment = env as unknown as { AUX: { fetch(request: Request): Promise<Response> } };

test('an auxiliary Worker answers through its service binding', async () => {
  const response = await environment.AUX.fetch(new Request('https://auxiliary.test/'));
  expect(await response.text()).toBe('9');
});
