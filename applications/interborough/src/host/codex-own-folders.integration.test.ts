/**
 * Which folders a Codex agent works in on a real host, and which changes a person is asked about:
 * each change in the home, in a `--plugin` folder, in a configured skill directory and in a folder
 * a plugin link leads to, and no more than the agent's own setting asks for anywhere else.
 *
 * The host and the stand-in for Codex run at module scope, off the per-test clock, and each test
 * reads what was recorded. `HOME` is empty and `PATH` holds no Codex.
 */
import { ANONYMOUS_LOCAL_OWNER } from '@lostgradient/bureau';
import { waitUntil } from '@lostgradient/testing/wait-until';
import { expect, test } from 'bun:test';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  createCodexHome,
  DELEGATE_AGENT,
  DIRECT_AGENT,
  withEmptyHome,
} from './codex-one-person.test-support.ts';

const MODES = ['commands-only', 'commands-and-file-changes'] as const;
type Mode = (typeof MODES)[number];
type Home = Awaited<ReturnType<typeof createCodexHome>>;

const definitionIn = (workingDirectory: string, approvals: Mode) => ({
  name: 'Notes',
  model: 'codex/gpt-5',
  codex: { workingDirectory, approvals },
  instructions: 'Help with the notes.',
});

/** The host's own folders by what they are, made on the disk and configured. */
async function makeFolders({ root, home }: Home) {
  const outside = {
    development: join(root, 'development-plugin'),
    skills: join(root, 'skills'),
    linked: join(root, 'linked-plugin'),
  };
  const names = ['agents', 'workflows', 'validators', 'guardrails', 'plugins'] as const;
  const folders: Record<string, string> = Object.fromEntries(
    names.map((name) => [name, join(home, name)]),
  );
  for (const path of [...Object.values(outside), ...Object.values(folders)]) {
    await mkdir(path, { recursive: true });
  }
  await symlink(outside.linked, join(home, 'plugins', 'linked'));
  const file = join(home, 'configuration.json');
  const configuration = JSON.parse(await readFile(file, 'utf8').catch(() => '{}')) as object;
  const skills = { sources: [{ id: 'team', kind: 'user', path: outside.skills }], trusted: [] };
  await writeFile(file, JSON.stringify({ ...configuration, skills }));
  return { ...folders, ...outside };
}

/** Sends `prompt` twice in one chat, and says for each whether a person was asked. */
async function askedTwice(home: Home, agent: string, prompt: string, remember: boolean) {
  const chat = `${agent}-${prompt}`;
  const asked: boolean[] = [];
  let earlier: string | undefined;
  for (let turn = 0; turn < 2; turn += 1) {
    let over = false;
    const answer = home.send('member', agent, chat, prompt).finally(() => {
      over = true;
    });
    const pending = async () => {
      const { result } = await home.operation<{ reviews: { id: string; sessionId?: string }[] }>(
        'member',
        'bureau.reviews.list',
      );
      return result?.reviews.find(({ id, sessionId }) => sessionId === chat && id !== earlier);
    };
    let review: Awaited<ReturnType<typeof pending>>;
    await waitUntil(async () => (review = await pending()) !== undefined || over, {
      message: `the turn of ${chat} to ask or to end`,
    });
    asked.push(review !== undefined);
    if (review !== undefined) {
      earlier = review.id;
      const resolved = await home.operation('member', 'bureau.reviews.resolve', {
        id: review.id,
        decision: 'approve',
        ...(remember ? { remember } : {}),
      });
      if (resolved.error !== undefined) throw new Error(JSON.stringify(resolved.error));
    }
    const { text } = await answer;
    if (!text.includes(String.raw`{\"decision\":\"accept\"}`))
      throw new Error(`The turn of ${chat} was not accepted: ${text}`);
  }
  return asked;
}

const recorded = await withEmptyHome(async () => {
  const home = await createCodexHome();
  try {
    await home.setUp('one-person');
    await home.stop();
    const folders = await makeFolders(home);
    await home.start('one-person', { developmentPlugins: [folders.development] });
    const { bureau } = home.host();
    const byKey = { startedBy: 'api-key', principal: ANONYMOUS_LOCAL_OWNER } as const;
    const refusalOf = (work: Promise<unknown>) =>
      work.then(
        () => undefined,
        (error: unknown) => String(error),
      );

    const own: Record<string, unknown> = {};
    for (const [name, folder] of Object.entries(folders)) {
      const asked: Record<string, boolean[]> = {};
      for (const mode of MODES) {
        const id = `${name}-${mode}`;
        await bureau.agents.create(id, definitionIn(folder, mode));
        asked[mode] = await askedTwice(home, id, 'approve-file', false);
      }
      own[name] = {
        asked,
        savedByKey: await refusalOf(
          bureau.agents.create(`${name}-by-key`, definitionIn(folder, MODES[1]), {
            approvalChanges: 'stricter',
          }),
        ),
        startedByKey: await refusalOf(bureau.tasks.start(`${name}-${MODES[0]}`, 'hello', byKey)),
      };
    }

    // Anywhere else, the agent of the set-up works in the folder `work` beside the home.
    const work = join(home.root, 'work');
    await bureau.agents.create('free', definitionIn(work, 'commands-only'));
    const elsewhere = {
      free: await askedTwice(home, 'free', 'approve-file', false),
      remembered: await askedTwice(home, DIRECT_AGENT, 'approve-file', true),
      command: await askedTwice(home, DIRECT_AGENT, 'approve-command', true),
      savedByKey: await refusalOf(
        bureau.agents.create('by-key', definitionIn(work, MODES[1]), {
          approvalChanges: 'stricter',
        }),
      ),
    };

    // A key's run in the chat where a person allowed the command for the rest of it.
    const contextId = `${DIRECT_AGENT}-approve-command`;
    const task = await bureau.tasks.start(DIRECT_AGENT, 'approve-command', { ...byKey, contextId });
    const review = await home.pendingReview(contextId);
    await home.approve(review);
    await task.result();

    // A person answers the call of the tool, and then the change Codex makes inside it.
    const { call, answer } = await home.chat(DELEGATE_AGENT, 'delegated', 'approve-file');
    const change = await home.pendingReview('delegated', call);
    await home.approve(change);
    await answer;
    let delegated: unknown;
    await waitUntil(
      async () => {
        const context = await bureau.contexts.get('delegated');
        delegated = context?.metadata['lastRunStatus'];
        return delegated !== 'running';
      },
      { message: 'the turn with the Codex tool to end' },
    );
    return {
      folders,
      own,
      elsewhere,
      keyAsked: review !== '',
      delegated,
    };
  } finally {
    await home.dispose();
  }
});

test.each(Object.entries(recorded.folders))(
  '%s: a person is asked about each change, and a key neither saves nor starts an agent there',
  (name, folder) => {
    const refused = expect.stringContaining(`"${folder}"`);
    expect(recorded.own[name]).toEqual({
      asked: { 'commands-only': [true, true], 'commands-and-file-changes': [true, true] },
      savedByKey: refused,
      startedByKey: refused,
    });
  },
);

test('in any other folder a person is asked as often as the agent says, and a key may use it', () => {
  expect(recorded.elsewhere).toEqual({
    free: [false, false],
    remembered: [true, false],
    command: [true, false],
    savedByKey: undefined,
  });
});

test('a key’s run asks again for a command a person allowed for the rest of the chat', () => {
  expect(recorded.keyAsked).toBe(true);
});

test('the Codex tool still works in its own folder in the home', () => {
  expect(recorded.delegated).toBe('completed');
});
