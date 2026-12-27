/**
 * COR-3265: a Codex turn that waits for an approval while its host is stopped goes on only on the
 * payer it started on, whichever of the two that is. The real host runs over one home; the stand-in
 * for Codex writes down every method it is sent, and `thread/resume` is the one that hands it the
 * turn again.
 *
 * Codex's server outlives the host, and a file beside it says which payer it was last started with.
 * A turn cannot be rejoined on a server of another payer, but another chat may have started the
 * server on the new one first. So each case here leaves the file as such a chat does.
 *
 * The hosts run at module scope, off the per-test clock, and each test reads what was recorded.
 */
import { createFakeIssuer } from '@lostgradient/chatgpt-sign-in/testing';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { describe, expect, test } from 'bun:test';
import { cp, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { filesOf } from './agent-payer.test-support.ts';
import { createCodexHome, DIRECT_AGENT, withEmptyHome } from './codex-one-person.test-support.ts';

type Payer = 'plan' | 'api-key';
type Home = Awaited<ReturnType<typeof createCodexHome>>;

const THREAD = 'waiting-thread';
const KEY = 'made-up-key';
/** What the host calls each payer, and the provider half of the model a run records. */
const BILLING = { plan: 'plan-token', 'api-key': 'api-key' } as const;
const RECORDED = { plan: 'chatgpt/gpt-5', 'api-key': 'openai/gpt-5' } as const;

interface Case {
  /** Who pays when the turn starts, and once the host is back. */
  readonly started: Payer;
  readonly after: Payer;
  /** Whom the agent's file names when the turn starts, and once the host is back. */
  readonly named: Payer | undefined;
  readonly edited: Payer | undefined;
}

const other = (payer: Payer): Payer => (payer === 'plan' ? 'api-key' : 'plan');

const casesFrom = (started: Payer) =>
  ({
    same: { started, after: started, named: started, edited: started },
    sameUnnamed: { started, after: started, named: undefined, edited: undefined },
    changed: { started, after: other(started), named: started, edited: started },
    changedAndEdited: { started, after: other(started), named: started, edited: other(started) },
    changedUnnamed: { started, after: other(started), named: undefined, edited: undefined },
  }) satisfies Record<string, Case>;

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

/** What the administrator is answered about the agent and its runs. */
async function answersOf(home: Home): Promise<string> {
  const answers: unknown[] = [];
  for (const method of ['agents.definitions.list', 'audit.query', 'tasks.list'])
    answers.push(await home.operation('administrator', `bureau.${method}`));
  for (const method of ['definitions.get', 'definitions.revisions', 'versions.list'])
    answers.push(
      await home.operation('administrator', `bureau.agents.${method}`, { id: DIRECT_AGENT }),
    );
  return JSON.stringify(answers);
}

/** Starts a turn on one payer, stops the host while it waits, and starts the host again. */
async function restarted({ started, after, named, edited }: Case) {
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
  const binding = join(home.sessions, 'interborough-daemon-binding');
  /** What the home keeps while each pays: its secrets, and the file its Codex server leaves. */
  const kept = (payer: Payer) => join(home.root, `secrets-for-the-${payer}`);
  const bindings: Record<Payer, string> = { plan: '', 'api-key': '' };
  /** Has one chat start Codex's server on whoever pays now, and keeps what that leaves. */
  async function keep(payer: Payer): Promise<void> {
    await home.send('member', DIRECT_AGENT, `earlier-on-the-${payer}`, 'hello');
    bindings[payer] = await readFile(binding, 'utf8');
    await home.stop();
    await cp(secrets, kept(payer), { recursive: true });
  }
  let swaps = 0;
  /** Has `payer` pay from the next start, as after another chat has run on it. */
  async function use(payer: Payer): Promise<void> {
    swaps += 1;
    await rename(secrets, join(home.root, `secrets-before-${swaps}`));
    await cp(kept(payer), secrets, { recursive: true });
    await writeFile(binding, bindings[payer], { mode: 0o600 });
  }
  try {
    await home.setUp('one-person');
    await keep('api-key');
    await home.start('one-person', extra);
    await signIn(home, issuer);
    await keep('plan');

    await use(started);
    await name(home, named);
    await home.start('one-person', extra);
    // This answer ends with its host.
    home.send('member', DIRECT_AGENT, THREAD, 'approve-command').catch(() => undefined);
    await home.pendingReview(THREAD);
    const startedOn = await readFile(binding, 'utf8');
    await home.stop();

    if (after !== started) await use(after);
    await name(home, edited);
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
    const methods = home.methods();
    const answers = await answersOf(home);
    await home.stop();
    const files = await filesOf(home.home);
    return {
      startedOn: startedOn.split(':')[0],
      now: (JSON.parse(status.text) as { billing: string }).billing,
      rejoined: waits,
      message: task?.statusMessage ?? null,
      methods,
      answers,
      files: [...files.keys()],
      stored: Buffer.concat([...files.values()]),
      secrets: [KEY, ...issuer.issuedTokens, '@example.test'],
    };
  } finally {
    await home.dispose();
    await plan.stop(true);
  }
}

async function allFrom(started: Payer) {
  const cases = casesFrom(started);
  return {
    same: await restarted(cases.same),
    sameUnnamed: await restarted(cases.sameUnnamed),
    changed: await restarted(cases.changed),
    changedAndEdited: await restarted(cases.changedAndEdited),
    changedUnnamed: await restarted(cases.changedUnnamed),
  };
}

const evidence = await withEmptyHome(async () => ({
  plan: await allFrom('plan'),
  'api-key': await allFrom('api-key'),
}));

const NOT_USED = {
  plan: 'This agent is set to use your ChatGPT plan, but Codex isn’t using it now. Sign in with ChatGPT to run it.',
  'api-key':
    'This agent is set to use your OpenAI API key, but Codex isn’t using it now. Sign out of ChatGPT to run it.',
} as const;

describe.each(['plan', 'api-key'] as const)('a turn that started on the %s', (started) => {
  test.each(['same', 'sameUnnamed'] as const)('is rejoined on the same payer: %s', (name) => {
    const found = evidence[started][name];
    expect(found).toMatchObject({
      startedOn: BILLING[started],
      now: BILLING[started],
      rejoined: true,
    });
    expect(found.methods).toContain('thread/resume');
  });

  test.each([
    ['changed', NOT_USED[started]],
    ['changedAndEdited', NOT_USED[started]],
    [
      'changedUnnamed',
      'This run started on another account than the one its agent uses now, so it did not go on. Send the message again to start a new run.',
    ],
  ] as const)('is never handed to Codex on the other payer: %s', (name, message) => {
    const found = evidence[started][name];
    expect(found).toMatchObject({
      startedOn: BILLING[started],
      now: BILLING[other(started)],
      rejoined: false,
    });
    expect(found.methods.filter((method) => /^(?:thread|turn)\//u.test(method))).toEqual([]);
    expect(found.message).toBe(message);
  });

  test('leaves no key, token or account address in what the agent, its runs or the trail record', () => {
    const { secrets, answers, stored, files } = evidence[started].changed;
    expect(secrets.length).toBeGreaterThan(3);
    // The scan reads the records it is about: the agent's file, its snapshot and its run's reference.
    expect(files).toContain(`agents/${DIRECT_AGENT}.md`);
    for (const record of [
      `bureau-agent-snapshot:v1:${DIRECT_AGENT}:`,
      'bureau-agent-run:v1:',
      `"resolvedModel":"${RECORDED[started]}"`,
      `"billing":"${started}"`,
    ])
      expect(stored.includes(record), record).toBe(true);
    expect(answers).toContain(`"billing":"${started}"`);
    for (const [index, secret] of secrets.entries()) {
      expect(answers.includes(secret), `an answer holds value ${index}`).toBe(false);
      expect(stored.includes(secret), `a file holds value ${index}`).toBe(false);
    }
  });
});
