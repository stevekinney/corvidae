import { describe, expect, test } from 'bun:test';

import { rejectionOf } from '@lostgradient/testing/promise-outcome';

import { judgeActive, observeAttempt, sendCommand } from './controller-port.ts';
import { Refusal } from './enrollment-store.ts';
import type { WorkerController, WorkerControllerView } from './types.ts';
import {
  GRANT_END,
  identifier,
  ORIGIN,
  OTHER_ORIGIN,
  OWNER,
  SCOPE,
} from './worker-host.test-support.ts';

const destination = { origin: ORIGIN, scopeId: SCOPE, installationId: identifier(1) };
const attemptId = identifier(2);
const credential = { keyId: identifier(3), secret: 'machine-secret' };
const view = {
  status: { version: 1, ...destination, attemptId, generation: 2, state: 'active' },
  principalId: OWNER,
  grantExpiresAt: GRANT_END,
} as const satisfies WorkerControllerView;

function answering(answer: unknown): WorkerController {
  return {
    readGeneration: async () => 0,
    observe: async () => answer as WorkerControllerView,
    send: async () => answer as { ok: boolean },
    position: async () => answer as { accepted: boolean },
  };
}

const observe = (answer: unknown) =>
  observeAttempt(answering(answer), destination, attemptId, credential);

describe('controller answers', () => {
  test('reads an answer about this attempt, or none', async () => {
    expect(await observe(view)).toEqual(view);
    expect(await observe(undefined)).toBeUndefined();
  });

  test.each([
    ['another attempt', { ...view, status: { ...view.status, attemptId: identifier(9) } }],
    ['another origin', { ...view, status: { ...view.status, origin: OTHER_ORIGIN } }],
    ['another scope', { ...view, status: { ...view.status, scopeId: identifier(9) } }],
    [
      'another installation',
      { ...view, status: { ...view.status, installationId: identifier(9) } },
    ],
    ['an unknown field', { ...view, token: 'x' }],
    ['an inherited answer', Object.create(view)],
    ['a principal that is not an identifier', { ...view, principalId: 'sk-not-a-principal' }],
  ])('refuses an answer about %s', async (_name, answer) => {
    expect(await rejectionOf(observe(answer))).toEqual(new Refusal('controller_refused'));
  });

  test('counts only an own ok: true as accepted', async () => {
    const command = { version: 1, kind: 'revoke', ...destination, generation: 1 } as const;
    const send = (answer: unknown) => sendCommand(answering(answer), command, {});
    expect(await send({ ok: true })).toBe(true);
    for (const answer of [{ ok: 'true' }, Object.create({ ok: true }), undefined, null]) {
      expect(await send(answer)).toBe(false);
    }
  });

  test.each([
    ['current', view, 'current'],
    ['no answer', undefined, 'unusable'],
    ['a newer generation', { ...view, status: { ...view.status, generation: 3 } }, 'superseded'],
    [
      'an older revocation',
      { ...view, status: { ...view.status, generation: 1, state: 'revoked' } },
      'unusable',
    ],
    ['a revocation', { ...view, status: { ...view.status, state: 'revoked' } }, 'revoked'],
    ['no grant expiry', { status: view.status, principalId: OWNER }, 'unusable'],
    [
      'an unclaimed attempt',
      { ...view, status: { ...view.status, state: 'confirmed' } },
      'unusable',
    ],
    ['another principal', { ...view, principalId: identifier(9) }, 'principal'],
  ] as const)('judges %s', (_name, answer, kind) => {
    const binding = { generation: 2, principalId: OWNER };
    expect(judgeActive(answer as WorkerControllerView | undefined, binding).kind).toBe(kind);
  });
});
