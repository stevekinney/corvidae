/**
 * COR-3265: a Codex turn that waits for an approval while its host is stopped goes on only on the
 * payer it started on. The real host runs over one home; the stand-in for Codex writes down every
 * method it is sent, and `thread/resume` is the one that hands it the turn again.
 *
 * Codex's server outlives the host, and a file beside it says which payer it was last started with.
 * A turn cannot be rejoined on a server of another payer, but another chat may have started the
 * server on the new one first. So each case here leaves the file as such a chat does.
 *
 * The hosts run at module scope, off the per-test clock, and each test reads what was recorded.
 */
import { createFakeIssuer } from '@lostgradient/chatgpt-sign-in/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { cp, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createCodexHome, DIRECT_AGENT, withEmptyHome } from './codex-one-person.test-support.ts';

type Payer = 'plan' | 'api-key';
type Home = Awaited<ReturnType<typeof createCodexHome>>;

const THREAD = 'waiting-thread';

/** Every turn starts on the plan, with an API key saved beside it. */
const CASES = {
  same: { named: 'plan', edited: 'plan', after: 'plan' },
  sameUnnamed: { named: undefined, edited: undefined, after: 'plan' },
  changed: { named: 'plan', edited: 'plan', after: 'api-key' },
  changedAndEdited: { named: 'plan', edited: 'api-key', after: 'api-key' },
  changedUnnamed: { named: undefined, edited: undefined, after: 'api-key' },
} as const satisfies Record<
  string,
  { named: Payer | undefined; edited: Payer | undefined; after: Payer }
>;

/** Signs the running host in with ChatGPT, through the issuer's fake. */
async function signIn(home: Home, issuer: Awaited<ReturnType<typeof createFakeIssuer>>) {
  const begun = await home.request('administrator', 'POST', '/host/chatgpt/sign-in');
  const { authorizationUrl } = JSON.parse(begun.text) as { authorizationUrl: string };
  const url = new URL(authorizationUrl);
  const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
  await fetch(`${redirect.origin}${redirect.pathname}?${issuer.authorize(url)}`);
  await waitUntil(
    async () => {
      const { text } = await home.request('administrator', 'GET', '/host/codex');
      return text.includes('"billing":"plan-token"');
    },
    { message: 'Codex to use the plan' },
  );
}

/** Has the agent's file name `payer`, or none. */
async function name(home: Home, payer: Payer | undefined): Promise<void> {
  const file = join(home.home, 'agents', `${DIRECT_AGENT}.md`);
  const text = await readFile(file, 'utf8');
  const without = text.replace(/^\s+billing: .*\n/mu, '');
  const named = without.replace(/^codex:\n/mu, `$&  billing: ${payer}\n`);
  await writeFile(file, payer === undefined ? without : named);
}

/** Starts a turn on the plan, stops the host while it waits, and starts the host again. */
async function restarted({ named, edited, after }: (typeof CASES)[keyof typeof CASES]) {
  const home = await createCodexHome();
  const issuer = await createFakeIssuer({ now: () => Date.now() });
  const plan = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () =>
      Response.json({ models: [{ slug: 'gpt-5', display_name: 'GPT-5', visibility: 'list' }] }),
  });
  const extra = {
    chatgptPlan: {
      issuerFetch: issuer.fetch,
      planBaseURL: `http://127.0.0.1:${plan.port}/v1`,
      now: () => Date.now(),
      wait: () => Promise.resolve(),
    },
  };
  const secrets = join(home.home, 'secrets');
  const keyOnly = join(home.root, 'secrets-with-a-key-only');
  const binding = join(home.sessions, 'interborough-daemon-binding');
  try {
    await home.setUp('one-person');
    await home.stop();
    await cp(secrets, keyOnly, { recursive: true });
    await home.start('one-person', extra);
    await signIn(home, issuer);
    await home.stop();

    await name(home, named);
    await home.start('one-person', extra);
    // This answer ends with its host.
    home.send('member', DIRECT_AGENT, THREAD, 'approve-command').catch(() => undefined);
    await home.pendingReview(THREAD);
    const startedOn = await readFile(binding, 'utf8');
    await home.stop();

    await name(home, edited);
    if (after === 'api-key') {
      await rename(secrets, `${secrets}-on-the-plan`);
      await rename(keyOnly, secrets);
      const digest = createHash('sha256').update('api-key\0made-up-key').digest('hex');
      await writeFile(binding, `api-key:${digest}`, { mode: 0o600 });
    }
    await home.forget();
    await home.start('one-person', extra);
    let task: { status: string; statusMessage: string | null } | undefined;
    let waits = false;
    await waitUntil(
      async () => {
        const { result } = await home.operation<{
          tasks: { contextId: string; status: string; statusMessage: string | null }[];
        }>('member', 'bureau.tasks.list');
        task = result?.tasks.find(({ contextId }) => contextId === THREAD);
        const listed = await home.operation<{ reviews: { sessionId?: string }[] }>(
          'member',
          'bureau.reviews.list',
        );
        waits = listed.result?.reviews.some(({ sessionId }) => sessionId === THREAD) === true;
        return waits || task?.status === 'failed';
      },
      { message: 'the turn to be rejoined or refused' },
    );
    const status = await home.request('administrator', 'GET', '/host/codex');
    return {
      startedOn: startedOn.split(':')[0],
      now: (JSON.parse(status.text) as { billing: string }).billing,
      rejoined: waits,
      message: task?.statusMessage ?? null,
      methods: home.methods(),
    };
  } finally {
    await home.dispose();
    await plan.stop(true);
  }
}

const evidence = await withEmptyHome(async () => ({
  same: await restarted(CASES.same),
  sameUnnamed: await restarted(CASES.sameUnnamed),
  changed: await restarted(CASES.changed),
  changedAndEdited: await restarted(CASES.changedAndEdited),
  changedUnnamed: await restarted(CASES.changedUnnamed),
}));

test.each(['same', 'sameUnnamed'] as const)('on the same payer it is rejoined: %s', (name) => {
  const found = evidence[name];
  expect(found).toMatchObject({ startedOn: 'plan-token', now: 'plan-token', rejoined: true });
  expect(found.methods).toContain('thread/resume');
});

const PLAN_NOT_USED =
  'This agent is set to use your ChatGPT plan, but Codex isn’t using it now. Sign in with ChatGPT to run it.';

test.each([
  ['changed', PLAN_NOT_USED],
  ['changedAndEdited', PLAN_NOT_USED],
  [
    'changedUnnamed',
    'This run started on another account than the one its agent uses now, so it did not go on. Send the message again to start a new run.',
  ],
] as const)('on another payer Codex is never handed it: %s', (name, message) => {
  const found = evidence[name];
  expect(found).toMatchObject({ startedOn: 'plan-token', now: 'api-key', rejoined: false });
  expect(found.methods.filter((method) => /^(?:thread|turn)\//u.test(method))).toEqual([]);
  expect(found.message).toBe(message);
});
