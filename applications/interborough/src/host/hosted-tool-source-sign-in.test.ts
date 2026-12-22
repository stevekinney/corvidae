/**
 * COR-2273: a hosted administrator signs a tool source in. The authorization server sends the
 * browser back to the public origin, which is the only address that browser can reach.
 */
import { afterEach, describe, expect, test } from 'bun:test';

import {
  closeHostedFixtures,
  PUBLIC_ORIGIN,
  startHostedHost,
} from './hosted-access.test-support.ts';
import { startOAuthMcpServer, type TestServer } from './tool-source-servers.test-support.ts';

const servers: TestServer[] = [];

afterEach(async () => {
  await closeHostedFixtures();
  for (const server of servers.splice(0)) await server.stop();
});

describe('a hosted tool source sign-in', () => {
  test('returns to the public origin and is completed there', async () => {
    const oauth = await startOAuthMcpServer();
    servers.push(oauth);
    const { host, request, token } = await startHostedHost();
    const assertion = await token('administrator');
    const send = async (method: string, path: string, body: object) => {
      const { configurationRevision } = await host.toolSources.snapshot();
      return request(path, assertion, {
        method,
        headers: { origin: PUBLIC_ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          ...body,
          operationId: crypto.randomUUID(),
          expectedRevision: configurationRevision,
        }),
      });
    };
    const saved = await send('PUT', '/host/tool-sources/calendar', {
      source: {
        id: 'calendar',
        kind: 'mcp',
        transport: { type: 'http', url: `${oauth.origin}/`, authentication: { type: 'oauth' } },
      },
    });
    expect(saved.status).toBe(200);
    const started = await send('POST', '/host/tool-sources/calendar/authorize', {});
    const { authorizationUrl } = (await started.json()) as { authorizationUrl: string };

    const redirect = await fetch(authorizationUrl, { redirect: 'manual' });
    const location = new URL(redirect.headers.get('location') ?? '');
    expect(location.origin).toBe(PUBLIC_ORIGIN);

    // The browser follows the authorization server's redirect, a navigation from another site.
    const callback = await request(`${location.pathname}${location.search}`, assertion, {
      headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' },
    });
    expect(callback.status).toBe(200);
    const { sources } = await host.toolSources.snapshot();
    expect(sources[0]).toMatchObject({ authorized: true });
  });
});
