/**
 * COR-2273: a panel's tool call runs as the hosted member who opened the panel, judged live, and
 * the member's token reaches nothing that could read it back.
 */
import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import {
  closeHostedFixtures,
  PUBLIC_ORIGIN,
  startHostedHost,
} from './hosted-access.test-support.ts';
import { workspacePlugins } from './plugins.ts';

afterEach(closeHostedFixtures);

// The shipped plugins, whose panels the calls below go through.
const startWithPanels = () => startHostedHost({ plugins: workspacePlugins() });

const HEADERS = { origin: PUBLIC_ORIGIN, 'content-type': 'application/json' };
const CALL = '/host/plugins/inspectors/apps/pending-review/tool-calls';
const list = JSON.stringify({ name: 'bureau.reviews.list', arguments: {} });

describe("a hosted caller's panel tool call", () => {
  test.each(['member', 'administrator'] as const)('is answered for the %s', async (actorId) => {
    const { request, token } = await startWithPanels();
    const assertion = await token(actorId);
    const response = await request(CALL, assertion, {
      method: 'POST',
      headers: HEADERS,
      body: list,
    });
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain(assertion);
  });

  test('is refused once the member is removed', async () => {
    const { request, token, members } = await startWithPanels();
    const assertion = await token('member');
    members.delete('member');
    const response = await request(CALL, assertion, {
      method: 'POST',
      headers: HEADERS,
      body: list,
    });
    await response.body?.cancel();
    expect(response.status).toBe(403);
  });

  test('writes the token to no log and to no audit record', async () => {
    const written: string[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      spyOn(console, method).mockImplementation((...values: unknown[]) => {
        written.push(values.map((value) => Bun.inspect(value)).join(' '));
      }),
    );
    try {
      const { request, token, host } = await startWithPanels();
      const assertion = await token('member');
      const response = await request(CALL, assertion, {
        method: 'POST',
        headers: HEADERS,
        body: list,
      });
      written.push(await response.text());
      const records = await host.bureau.internals.auditTrail?.query({});
      expect(records).not.toEqual([]);
      expect(records).toBeDefined();
      written.push(JSON.stringify(records));
      expect(written.join('\n')).not.toContain(assertion.split('.')[2]!);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
