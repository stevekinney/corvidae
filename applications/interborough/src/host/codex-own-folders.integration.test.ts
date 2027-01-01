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
import { mkdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  createCodexHome,
  DELEGATE_AGENT,
  DIRECT_AGENT,
  withEmptyHome,
} from './codex-one-person.test-support.ts';

const MODES = ['commands-only', 'commands-and-file-changes'] as const;
type Mode = (typeof MODES)[number];
const onMacOS = process.platform === 'darwin';
/** The home, a folder in it, and the folder that a link in `plugins` leads to. */
const SPELLED = ['home', 'agents', 'linked'];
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
    // What the link leads to is not there yet: the file that Codex makes in this folder.
    awaited: join(root, 'awaited-plugin'),
  };
  const names = ['agents', 'workflows', 'validators', 'guardrails', 'plugins'] as const;
  const folders: Record<string, string> = {
    home,
    ...Object.fromEntries(names.map((name) => [name, join(home, name)])),
  };
  for (const path of [...Object.values(outside), ...Object.values(folders)]) {
    await mkdir(path, { recursive: true });
  }
  await symlink(outside.linked, join(home, 'plugins', 'linked'));
  await symlink(join(outside.awaited, 'notes.txt'), join(home, 'plugins', 'awaited'));
  // A plugin link that passes through a second link, which lies in a folder that isn't the host's.
  await mkdir(join(root, 'passed-through'));
  await mkdir(join(root, 'end'));
  await symlink('../end', join(root, 'passed-through', 'current'));
  await symlink(join(root, 'passed-through', 'current'), join(home, 'plugins', 'passing'));
  const file = join(home, 'configuration.json');
  const configuration = JSON.parse(await readFile(file, 'utf8').catch(() => '{}')) as object;
  const skills = { sources: [{ id: 'team', kind: 'user', path: outside.skills }], trusted: [] };
  await writeFile(file, JSON.stringify({ ...configuration, skills }));
  return { ...folders, ...outside };
}

interface Review {
  readonly id: string;
  readonly sessionId?: string;
  readonly child?: { readonly hostFolder?: true; readonly rememberScope?: object };
}

/** The reviews a person has answered, so that none is taken for a new question. */
const answered = new Set<string>();

/** What each question of a chat says: that it is about a folder of the host's own, and its offer. */
const questions: Record<string, { ownFolder: boolean; offered: boolean }[]> = {};

/**
 * Whether a person is asked during a turn of `chat` that `begin` starts, and whether the turn then
 * ended with the change or the command accepted. A person approves what is asked.
 */
async function askedDuring(
  home: Home,
  chat: string,
  begin: () => Promise<string>,
  remember = false,
): Promise<boolean> {
  let over = false;
  const turn = begin().finally(() => {
    over = true;
  });
  const pending = async () => {
    const { result } = await home.operation<{ reviews: Review[] }>('member', 'bureau.reviews.list');
    return result?.reviews.find(({ id, sessionId }) => sessionId === chat && !answered.has(id));
  };
  let review: Awaited<ReturnType<typeof pending>>;
  await waitUntil(async () => (review = await pending()) !== undefined || over, {
    message: `the turn of ${chat} to ask or to end`,
  });
  if (review !== undefined) {
    answered.add(review.id);
    (questions[chat] ??= []).push({
      ownFolder: review.child?.hostFolder === true,
      offered: review.child?.rememberScope !== undefined,
    });
    const resolved = await home.operation('member', 'bureau.reviews.resolve', {
      id: review.id,
      decision: 'approve',
      ...(remember ? { remember } : {}),
    });
    if (resolved.error !== undefined) throw new Error(JSON.stringify(resolved.error));
  }
  const text = await turn;
  if (!text.replaceAll('\\', '').includes('{"decision":"accept"}'))
    throw new Error(`The turn of ${chat} was not accepted: ${text}`);
  return review !== undefined;
}

/** Sends `prompt` twice in one chat, and says for each whether a person was asked. */
async function askedTwice(home: Home, agent: string, prompt: string, remember: boolean) {
  const chat = `${agent}-${prompt}`;
  const begin = async () => {
    const { text } = await home.send('member', agent, chat, prompt);
    return text;
  };
  const first = await askedDuring(home, chat, begin, remember);
  return [first, await askedDuring(home, chat, begin, remember)];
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
      const agent = `${name}-${MODES[0]}`;
      const command = await askedTwice(home, agent, 'approve-command', false);
      own[name] = {
        asked: { ...asked, command },
        said: questions[`${agent}-approve-file`]?.concat(
          questions[`${agent}-approve-command`] ?? [],
        ),
        savedByKey: await refusalOf(
          bureau.agents.create(`${name}-by-key`, definitionIn(folder, MODES[1]), {
            approvalChanges: 'stricter',
          }),
        ),
        startedByKey: await refusalOf(bureau.tasks.start(agent, 'hello', byKey)),
      };
    }

    const passedThrough = definitionIn(join(home.root, 'passed-through'), 'commands-only');
    await bureau.agents.create('passed', passedThrough);
    const onTheWay = {
      change: await askedTwice(home, 'passed', 'approve-file', false),
      command: await askedTwice(home, 'passed', 'approve-command', false),
      said: questions['passed-approve-command'],
      startedByKey: await refusalOf(bureau.tasks.start('passed', 'hello', byKey)),
    };

    // The same folders by their numbers, a spelling that only macOS opens.
    const spelled: Record<string, unknown> = {};
    for (const [name, folder] of Object.entries(folders)) {
      if (!onMacOS || !SPELLED.includes(name)) continue;
      const { dev, ino } = await stat(folder, { bigint: true });
      const spelling = `/.vol/${dev}/${ino}`;
      const id = `spelled-${name}`;
      await bureau.agents.create(id, definitionIn(spelling, MODES[0]));
      spelled[name] = {
        savedByKey: await refusalOf(
          bureau.agents.create(`${id}-by-key`, definitionIn(spelling, MODES[1]), {
            approvalChanges: 'stricter',
          }),
        ),
        command: await askedTwice(home, id, 'approve-command', false),
        said: questions[`${id}-approve-command`],
        startedByKey: await refusalOf(bureau.tasks.start(id, 'hello', byKey)),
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
    const keyAsked = await askedDuring(home, contextId, async () => {
      const task = await bureau.tasks.start(DIRECT_AGENT, 'approve-command', {
        ...byKey,
        contextId,
      });
      const { content } = await task.result();
      return content;
    });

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
      onTheWay,
      spelled,
      elsewhere,
      keyAsked,
      delegated,
    };
  } finally {
    await home.dispose();
  }
});

test.each(Object.entries(recorded.folders))(
  '%s: a person is asked about each change and command, and a key neither saves nor starts an agent there',
  (name, folder) => {
    const refused = expect.stringContaining(`"${folder}"`);
    const each = [true, true];
    expect(recorded.own[name]).toEqual({
      asked: { 'commands-only': each, 'commands-and-file-changes': each, command: each },
      said: Array.from({ length: 4 }, () => ({ ownFolder: true, offered: false })),
      savedByKey: refused,
      startedByKey: refused,
    });
  },
);

test('a folder with a link that a plugin link passes through: each command is asked about', () => {
  expect(recorded.onTheWay).toEqual({
    change: [false, false],
    command: [true, true],
    said: Array.from({ length: 2 }, () => ({ ownFolder: true, offered: false })),
    startedByKey: expect.stringContaining('passed-through'),
  });
});

// Another system has no second spelling of this kind, so there is nothing to compare there.
test.skipIf(!onMacOS).each(SPELLED)(
  '%s, spelled as only macOS opens it, is the same folder to a key and to a command',
  (name) => {
    const refused = expect.stringContaining('the host keeps its own files there');
    expect(recorded.spelled[name]).toEqual({
      savedByKey: refused,
      startedByKey: refused,
      command: [true, true],
      said: Array.from({ length: 2 }, () => ({ ownFolder: true, offered: false })),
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

test('a turn with the Codex tool ends once a person approves the change it makes in the home', () => {
  expect(recorded.delegated).toBe('completed');
});
