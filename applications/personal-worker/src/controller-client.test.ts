import { describe, expect, test } from 'bun:test';

import type { WorkerPairingCommand } from '@lostgradient/backchannel/worker-contracts';

import { createControllerClient, ownerCodeHeader } from './controller-client.ts';
import { scopeId } from './pairing-controller.test-support.ts';

const origin = 'https://control.example.test';
const destination = { origin, scopeId, installationId: scopeId };
const credential = { keyId: scopeId, secret: 'MARKER-secret' };

function client(answer: (request: Request) => Response) {
  const requests: Request[] = [];
  const deadlines: number[] = [];
  let cancelled = 0;
  const made = createControllerClient({
    origin,
    ownerCode: async () => 'MARKER-code',
    startDeadline: (milliseconds) => {
      deadlines.push(milliseconds);
      return { signal: new AbortController().signal, cancel: () => (cancelled += 1) };
    },
    transport: async (request) => {
      requests.push(request);
      return answer(request);
    },
  });
  return { ...made, requests, deadlines, cancelled: () => cancelled };
}

const command = (kind: 'start' | 'claim' | 'revoke'): WorkerPairingCommand => ({
  ...destination,
  version: 1,
  ...(kind === 'start'
    ? { kind, attemptId: scopeId, previousGeneration: 0 }
    : kind === 'claim'
      ? { kind, attemptId: scopeId, generation: 1 }
      : { kind, generation: 1 }),
});

describe('the controller client', () => {
  test('sends the owner code only with start and revoke, and never in a URL', async () => {
    const made = client(() => Response.json({ ok: true }));
    for (const kind of ['start', 'claim', 'revoke'] as const)
      await made.controller.send(command(kind), { credential });
    expect(made.requests.map((request) => request.headers.get(ownerCodeHeader))).toEqual([
      'MARKER-code',
      null,
      'MARKER-code',
    ]);
    expect(made.requests.map((request) => request.url).join()).not.toContain('MARKER');
    expect(made.requests.every((request) => request.redirect === 'manual')).toBe(true);
    expect(made.report.claim).toBe('accepted');
  });

  test('carries a rotation replacement in the body', async () => {
    const made = client(() => Response.json({ ok: true }));
    await made.controller.send(
      { ...destination, version: 1, kind: 'rotate', generation: 1 },
      { credential, replacement: { keyId: scopeId, secret: 'next' } },
    );
    expect(await made.requests[0]!.json()).toMatchObject({ replacement: { secret: 'next' } });
  });

  test('proves who presents a position, and reports only a 404 as unknown', async () => {
    let answer = () => Response.json({ accepted: false });
    const made = client(() => answer());
    const request = {
      ...destination,
      attemptId: scopeId,
      count: 3,
      marker: scopeId,
      mode: 'take',
    } as const;
    expect(await made.controller.position(request, credential)).toEqual({ accepted: false });
    expect(made.report.unknownPositions).toBeUndefined();
    const [sent] = made.requests;
    expect(sent!.url).toBe(`${origin}/worker-pairing/v1/position`);
    expect(await sent!.json()).toEqual(request);
    expect(sent!.headers.get('authorization')).toBe(`Bearer ${credential.secret}`);
    answer = () => new Response(null, { status: 404 });
    expect(await made.controller.position(request, credential)).toBeUndefined();
    expect(made.report.unknownPositions).toBe(1);
    answer = () => new Response(null, { status: 503 });
    expect(await made.controller.position(request, credential).catch(() => 'threw')).toBe('threw');
    expect(made.report.unknownPositions).toBe(1);
  });

  test('bounds every request and ends its deadline', async () => {
    const made = client(() => Response.json({ generation: 4 }));
    expect(await made.controller.readGeneration(destination)).toBe(4);
    expect(made.deadlines).toEqual([15_000]);
    expect(made.cancelled()).toBe(1);
  });

  test.each([
    ['a redirect', () => new Response(null, { status: 307 })],
    ['an error status', () => Response.json({ ok: true }, { status: 500 })],
    ['an oversized answer', () => Response.json({ ok: true, padding: 'x'.repeat(70_000) })],
    ['text that is not JSON', () => new Response('nonsense')],
  ])('refuses %s', async (_name, answer) => {
    const made = client(answer);
    expect(
      await made.controller.send(command('start'), { credential }).then(
        () => 'ok',
        () => 'refused',
      ),
    ).toBe('refused');
    expect(made.cancelled()).toBe(1);
  });

  test.each([
    ['code_used', 'code_used'],
    ['MARKER\u001b[2J', 'refused'],
    [undefined, 'refused'],
  ])('keeps the refusal reason %j as %s', async (reason, kept) => {
    const made = client(() => Response.json({ ok: false, reason }));
    expect(await made.controller.send(command('claim'), { credential })).toEqual({ ok: false });
    expect(made.report).toEqual({ claim: 'refused', refusal: kept as 'refused' });
  });
});
