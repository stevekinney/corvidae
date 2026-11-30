/** Temporary probe: the stamps of the start and the missed-run notice. Never merged. */
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';

test.use({ baseURL: E2E_SHOWCASE_URL });

test('probe host.started and schedule.missed stamps', async ({ request }) => {
  const response = await request.post('/bureau/jsonrpc', {
    data: {
      jsonrpc: '2.0',
      id: 1,
      method: 'bureau.audit.query',
      params: { types: ['host.started', 'schedule.missed'], limit: 40 },
    },
  });
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as {
    result: { records: { sequence: number; timestamp: string; type: string }[] };
  };
  const lines = body.result.records.map((r) => `${r.timestamp} #${r.sequence} ${r.type}`);
  throw new Error(`PROBE\n${lines.join('\n')}`);
});
