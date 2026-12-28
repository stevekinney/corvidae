/**
 * COR-3265: what a member learns once their use of the administrator's ChatGPT plan has ended. A
 * real host answers every request the agents list, the Edit page and a chat make, first while the
 * plan is there and not theirs, then after the administrator has signed out and there is none. The
 * two sets of answers are the same, so nothing they are sent says there is a plan.
 *
 * It starts a real host, which is why this file is in the slow lane.
 */
import { waitUntil } from '@lostgradient/testing/wait-until';
import { afterEach, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createPayerWorld } from './agent-payer.test-support.ts';

type World = Awaited<ReturnType<typeof createPayerWorld>>;

let world: World | undefined;
afterEach(async () => {
  await world?.dispose();
  world = undefined;
});

const CHAT = 'bobs-chat';
/** An agent file that names the plan, on a host whose members never run Codex (COR-3660). */
const CODEX_FILE = [
  '---',
  'name: Codex helper',
  'model: codex/gpt-5',
  'codex:',
  '  workingDirectory: /tmp',
  '  billing: plan',
  '---',
  'Help.',
  '',
].join('\n');

/** An answer without what differs from one request to the next: identifiers it made and times. */
function settled(answer: { status: number; text: string }): string {
  const text = answer.text
    .replaceAll(/session-\d+-(?=[\da-f]{8}-)/gu, 'session-')
    .replaceAll(/[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/gu, '<id>')
    .replaceAll(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/gu, '<time>')
    .replaceAll(/"timestamp":\d+/gu, '"timestamp":0');
  return `${String(answer.status)} ${text}`;
}

/** Every answer the list, the Edit page and the chat are drawn from, as bob. */
async function answersOf(served: World, throughMessageId: string, round: string) {
  const answers: Record<string, string> = {};
  const call = async (method: string, params: object = {}) => {
    const body = { jsonrpc: '2.0', id: 1, method, params };
    const answer = await served.request('bob', 'POST', '/bureau/jsonrpc', body);
    answers[`${method} ${JSON.stringify(params).replace(round, '')}`] = settled(answer);
    return answer.text;
  };
  for (const method of [
    'bureau.agents.list',
    'bureau.agents.definitions.list',
    'bureau.agents.catalog',
    'bureau.contexts.list',
    'bureau.tasks.list',
    'bureau.reviews.list',
    'interborough.connections.list',
  ])
    await call(method);
  for (const id of ['planned', 'codexed']) {
    for (const method of ['definitions.get', 'definitions.revisions', 'versions.list'])
      await call(`bureau.agents.${method}`, { id });
    await call('bureau.agents.models', { agentName: id });
  }
  for (const method of ['bureau.contexts.get', 'bureau.contexts.window'])
    await call(method, { contextId: CHAT });
  for (const path of [
    `/bureau/ag-ui/threads/${CHAT}/messages`,
    '/host/chatgpt',
    '/host/codex',
    '/host/codex/models',
    '/host/providers',
    '/host/plugins',
    '/host/paths',
  ])
    answers[path] = settled(await served.request('bob', 'GET', path));

  // The chat, a new one, a fork of the first, and what a run in each answers.
  const fork = JSON.parse(
    await call('bureau.contexts.fork', {
      contextId: CHAT,
      throughMessageId,
      commandId: `fork-${round}`,
    }),
  ) as { result?: { contextId: string } };
  const forked = fork.result?.contextId ?? '';
  expect(forked).not.toBe('');
  for (const [name, agent, thread] of [
    ['chat', 'planned', CHAT],
    ['new chat', 'planned', `new-${round}`],
    ['fork', 'planned', forked],
    ['codex chat', 'codexed', `codex-${round}`],
  ] as const) {
    const answer = settled(await served.chat('bob', agent, thread));
    expect(answer, name).toContain('THREAD_NOT_FOUND');
    answers[name] = answer.replace(round, '');
  }
  // The next round's lists hold what this one's did.
  await served.accepted('bob', 'bureau.contexts.delete', { contextId: forked });
  return answers;
}

test('a member whose use of the plan ended is told exactly what they are told where there is no plan', async () => {
  world = await createPayerWorld({ members: true });
  await world.start();
  await world.changeKey('PUT');
  await world.signIn();
  const { error } = await world.create('admin', 'planned', 'plan');
  expect(error).toBeUndefined();
  await writeFile(join(world.home, 'agents', 'codexed.md'), CODEX_FILE);
  await waitUntil(
    async () => {
      const { result } = await world!.operation('admin', 'bureau.agents.definitions.get', {
        id: 'codexed',
      });
      return result?.state === 'invalid';
    },
    { message: 'the Codex agent file to be read' },
  );

  const endGrant = await world.grantPlan('bob');
  const granted = await world.chat('bob', 'planned', CHAT);
  expect(granted.text).toContain('answered');
  const throughMessageId = /"messageId":"([^"]+)"/u.exec(granted.text)![1]!;
  await endGrant();

  const whileThere = await answersOf(world, throughMessageId, 'one');
  // The control: the plan is still there, and its owner is told so.
  const { text: account } = await world.request('admin', 'GET', '/host/chatgpt');
  expect(JSON.parse(account)).toMatchObject({ signedIn: true });

  await world.signOut();
  await waitUntil(
    () =>
      !world!
        .host()
        .bureau.models.catalog()
        .descriptors.some((row) => row.provider === 'chatgpt' && row.availability === 'available'),
    { message: 'the plan to be gone' },
  );
  const whenGone = await answersOf(world, throughMessageId, 'two');

  expect(whileThere).toEqual(whenGone);
  // Nor is there a word of who pays, whose account it is, or what they could sign in to.
  const said = Object.values(whileThere).join('\n');
  expect(said).not.toMatch(/ChatGPT plan|OpenAI API key|sign in|signed in|@example\.test/iu);
  expect(world.counts().plan).toBe(1);
});
