/**
 * COR-2273: a host route judges its caller again once the body has arrived, in every sign-in mode.
 * Here the caller is a shared-browser-sign-in session, held by a cookie.
 */
import { principalFromApiKey } from '@lostgradient/backchannel';
import type { WorkspaceMembership } from '@lostgradient/bureau';
import { describe, expect, test } from 'bun:test';

import { createHostAuthority } from './host-authority.ts';
import { authorizeHostRoutes } from './host-route-policy.ts';

const ROUTE = '/host/providers/:name/test';
const URL_OF_ROUTE = 'https://shared.example/host/providers/anthropic/test';

async function sharedHost() {
  const members = new Map<string, WorkspaceMembership>([
    [
      'operator',
      {
        version: 1,
        workspaceId: 'workspace',
        actorId: 'operator',
        actorKind: 'user',
        owner: 'owner-operator',
        membershipRevision: 'membership-1',
        capabilities: ['workspace:use', 'workspace:manage'],
      },
    ],
  ]);
  const session = { current: true };
  const authority = await createHostAuthority(
    {
      workspaceId: 'workspace',
      resolveMembership: async ({ subject }) => members.get(subject ?? '') ?? null,
    },
    undefined,
    false,
    {
      matches: (request) => request.headers.has('cookie'),
      authenticate: async () =>
        session.current
          ? {
              method: 'browser-session',
              principal: {
                ...principalFromApiKey({ subject: 'operator', scopes: [] }),
                method: 'browser-session',
              },
            }
          : new Response('Authentication required', { status: 401 }),
    },
  );
  const written: unknown[] = [];
  const route = { broken: false };
  const routes = authorizeHostRoutes(
    {
      [ROUTE]: {
        POST: async (request: Bun.BunRequest<typeof ROUTE>) => {
          const { value } = (await request.json()) as { value: string };
          if (route.broken) throw new Error('the route broke');
          written.push([request.params.name, value]);
          return Response.json({ value });
        },
      },
    },
    authority,
    () => undefined,
  );
  const handler = (routes[ROUTE] as Record<string, (request: Request) => Promise<Response>>)[
    'POST'
  ]!;
  /** Send the body in two parts, running `meanwhile` once the route is waiting for the second. */
  const send = async (meanwhile: () => void) => {
    const waiting = Promise.withResolvers<void>();
    const rest = Promise.withResolvers<void>();
    const encoder = new TextEncoder();
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          pulls += 1;
          if (pulls === 1) return controller.enqueue(encoder.encode('{"value":'));
          waiting.resolve();
          await rest.promise;
          controller.enqueue(encoder.encode('"written"}'));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const request = new Request(URL_OF_ROUTE, {
      method: 'POST',
      body,
      headers: { cookie: 'session=1' },
    });
    // Bun sets a route's parameters on the request it hands the route table.
    const answered = handler(Object.assign(request, { params: { name: 'anthropic' } }));
    const early = await Promise.race([waiting.promise, answered]);
    if (early !== undefined) throw new Error(`Answered ${early.status} before the body arrived.`);
    meanwhile();
    rest.resolve();
    return answered;
  };
  return { members, session, written, route, send };
}

type SharedHost = Awaited<ReturnType<typeof sharedHost>>;

const losses: readonly [string, (host: SharedHost) => void][] = [
  ['is removed', ({ members }) => void members.delete('operator')],
  [
    'is demoted',
    ({ members }) =>
      void members.set('operator', {
        ...members.get('operator')!,
        capabilities: ['workspace:use'],
      }),
  ],
  ['has its session end', ({ session }) => void (session.current = false)],
];

describe('a shared-sign-in caller whose body is still arriving (COR-2273)', () => {
  test.each(losses)('changes nothing when it %s', async (_name, lose) => {
    const host = await sharedHost();
    const response = await host.send(() => lose(host));
    expect(response.ok).toBe(false);
    expect([401, 403]).toContain(response.status);
    expect(host.written).toEqual([]);
  });

  test("is not told it was refused when the route's own work fails", async () => {
    const host = await sharedHost();
    const failure = await host
      .send(() => void (host.route.broken = true))
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(failure).toEqual(new Error('the route broke'));
  });

  test('is served, with its route parameters, while nothing about it changes', async () => {
    const host = await sharedHost();
    const response = await host.send(() => {});
    expect(response.status).toBe(200);
    expect(host.written).toEqual([['anthropic', 'written']]);
  });
});
