/**
 * Which file changes a Codex agent's session puts to a person, with real folders and links. A
 * change is asked about unless every file it touches is inside the agent's folder, outside `.git`,
 * `.codex`, `.agents` and `.aws`, and has no second hard link.
 */
import {
  PINNED_CODEX_VERSION,
  type CodexAppServerOptions,
  type CodexTurnEvent,
  type CodexTurnResult,
} from '@lostgradient/codex-app-server';
import type { ChildApprovalRequest, ExternalTurnInput, JSONValue } from '@lostgradient/operative';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Conversation } from 'conversationalist';
import { link, mkdir, mkdtemp, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import {
  createCodexSessionRunner,
  type CodexSessionRunnerOptions,
} from './create-codex-session-runner.ts';
import { createOwnFolders } from './own-folders.ts';

interface PreviewedFile {
  readonly path: string;
  readonly diff: string;
  readonly movePath?: string;
  readonly kind?: 'add' | 'delete';
}
interface Preview {
  readonly fileCount: number;
  readonly complete: boolean;
  readonly changes: readonly PreviewedFile[];
}

let root = '';
/** The agent's folder, as a real path. */
let folder = '';

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'codex-file-changes-'));
  folder = join(root, 'folder');
  for (const directory of [
    join(folder, 'notes'),
    join(folder, '.git', 'hooks'),
    join(folder, 'packages', 'one', '.git'),
    join(root, 'outside'),
    join(root, 'folder-beside'),
    join(root, '.codex', 'agent'),
  ]) {
    await mkdir(directory, { recursive: true });
  }
  await writeFile(join(folder, 'notes', 'today.md'), 'today');
  await writeFile(join(root, 'outside', 'file.md'), 'outside');
  await symlink(folder, join(root, 'folder-link'));
  await symlink(join(root, 'outside'), join(folder, 'link-out'));
  await symlink(join(root, 'outside', 'file.md'), join(folder, 'file-link-out.md'));
  await symlink(join(root, 'outside', 'missing.md'), join(folder, 'link-to-nothing.md'));
  await symlink(join(folder, 'notes'), join(folder, 'link-in'));
  await symlink(join(folder, 'notes'), join(root, 'outside', 'link-back-in'));
  await symlink(join(folder, '.git', 'hooks'), join(folder, 'link-to-hooks'));
  await symlink(join(folder, 'loop'), join(folder, 'loop'));
  await symlink(join(folder, 'packages', 'one'), join(folder, 'link-deep'));
  await symlink(join(folder, 'notes'), join(folder, 'packages', '.codex'));
  await writeFile(join(folder, 'named-twice.md'), 'inside');
  await link(join(folder, 'named-twice.md'), join(folder, 'notes', 'second-name.md'));
  await link(join(root, 'outside', 'file.md'), join(folder, 'name-of-outside.md'));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const files = (...changes: (string | readonly [from: string, to: string])[]): Preview => ({
  fileCount: changes.length,
  complete: true,
  changes: changes.map((change) =>
    typeof change === 'string'
      ? { path: change, diff: '+new' }
      : { path: change[0], diff: '+new', movePath: change[1] },
  ),
});

const FINISHED: CodexTurnResult = {
  status: 'completed',
  turn: {
    id: 'turn-1',
    rootTurnId: null,
    items: [],
    itemsView: 'full',
    status: 'completed',
    error: null,
    startedAt: null,
    completedAt: null,
    durationMs: null,
  },
};

type CommandRequest = Parameters<
  NonNullable<NonNullable<CodexAppServerOptions['approvals']>['commandExecution']>
>[0];
type Question = Omit<ChildApprovalRequest, 'parentRunId' | 'childRunId'>;
interface Asked {
  /** What Codex is told. */
  readonly answer: unknown;
  /** What the person is shown, when the change is asked about. */
  readonly question: Question | undefined;
  /** What the host keeps while the question is open. */
  readonly checkpoints: JSONValue[];
}

/** One host: a runner whose Codex asks about one file change in each turn. */
function host(options: Partial<CodexSessionRunnerOptions> = {}) {
  let ask: (options: CodexAppServerOptions) => Promise<void> = async () => {};
  const allowedByCodex = new Set<string>();
  const turnOf = (configuration: CodexAppServerOptions) => {
    const done = Promise.withResolvers<CodexTurnResult>();
    return {
      id: 'turn-1',
      result: done.promise,
      steer: async () => {},
      interrupt: async () => {},
      // eslint-disable-next-line require-yield -- the turn only asks its question
      async *[Symbol.asyncIterator](): AsyncGenerator<CodexTurnEvent> {
        await ask(configuration);
        done.resolve(FINISHED);
      },
    };
  };
  const start: CodexSessionRunnerOptions['start'] = async (configuration) => {
    const thread = { id: 'thread-1', startTurn: async () => turnOf(configuration) };
    return {
      startThread: async () => thread,
      resumeThread: async () => thread,
      forkThread: async () => ({ id: 'fork' }),
      close: async () => {},
    };
  };
  const runnerWith = (more: Partial<CodexSessionRunnerOptions>) =>
    createCodexSessionRunner({
      directory: folder,
      model: 'gpt-5',
      approvals: 'commands-only',
      client: { codexHome: '/codex-home' },
      start,
      connectTurn: start,
      reconnectTurn: async (configuration) => ({
        resumeActiveTurn: async () => turnOf(configuration),
        close: async () => {},
      }),
      ...options,
      ...more,
    });
  const runner = runnerWith({});

  return async function change(
    fileChange: Preview | undefined,
    {
      chat = 'chat-1',
      remember = false,
      mayRemember,
      grantRoot = null,
      restore,
      again,
      command,
    }: {
      /** Codex asks to run a command instead of changing files, with these parts of the request. */
      command?: Partial<CommandRequest>;
      /** `null` for a run outside a chat. */
      chat?: string | null;
      remember?: boolean;
      /** What the host says about remembered answers for this run. */
      mayRemember?: () => Promise<boolean>;
      grantRoot?: string | null;
      /** Continues a turn from what an earlier host kept. */
      restore?: JSONValue;
      /** Resolves the agent again, as a rescan of the agent files does. */
      again?: Partial<CodexSessionRunnerOptions>;
    } = {},
  ): Promise<Asked> {
    let answer: unknown;
    let question: Question | undefined;
    const checkpoints: JSONValue[] = [];
    ask = async (configuration) => {
      if (command !== undefined) {
        const { networkApprovalContext, ...request } = {
          command: 'rm -rf build',
          cwd: folder,
          kind: 'command' as const,
          environmentId: null,
          networkApprovalContext: null,
          proposedExecpolicyAmendment: ['rm', '-rf', 'build'],
          ...command,
        };
        // Codex runs a command it was told to accept for the session without asking again.
        const allowed = JSON.stringify([request.command, request.cwd]);
        if (allowedByCodex.has(allowed)) {
          answer = 'accept';
          return;
        }
        answer = await configuration.approvals?.commandExecution?.(
          {
            threadId: 'thread-1',
            turnId: 'turn-1',
            itemId: 'item-1',
            startedAtMs: 1,
            networkApprovalContext,
            ...request,
          },
          { requestId: 7 },
        );
        if (answer === 'acceptForSession') allowedByCodex.add(allowed);
        return;
      }
      answer = await configuration.approvals?.fileChange?.(
        { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-1', startedAtMs: 1, grantRoot },
        { requestId: 7, ...(fileChange === undefined ? {} : { fileChange }) },
      );
    };
    const input: ExternalTurnInput = {
      runId: 'run',
      sessionId: chat ?? undefined,
      message: 'Change the notes.',
      history: new Conversation().current,
      state: undefined,
      approvals: {
        request: async () => 'deny',
        requestDecision: async (request) => {
          question = request;
          return { outcome: 'approve', ...(remember ? { remember: true as const } : {}) };
        },
        ...(mayRemember === undefined ? {} : { mayRemember }),
      },
      checkpoint: async (state) => {
        if (state !== undefined) checkpoints.push(structuredClone(state));
      },
      claimInput: async () => [],
      signal: new AbortController().signal,
    };
    const using = again === undefined ? runner : runnerWith(again);
    await Array.fromAsync(
      restore === undefined ? using.runTurn(input) : using.resumeTurn!(input, restore),
    );
    return { answer, question, checkpoints };
  };
}

const unasked = { answer: 'accept', question: undefined };
const askedAbout = { answer: 'accept', question: { action: 'file-change' } };

describe('commands only: changes that go unasked', () => {
  const cases: [name: string, change: () => Preview, directory?: () => string][] = [
    ['an existing file', () => files(join(folder, 'notes', 'today.md'))],
    ['a new file in folders that do not exist', () => files(join(folder, 'a', 'b', 'new.md'))],
    ['a path relative to the folder', () => files('notes/today.md')],
    ['a path with .. that stays in the folder', () => files('notes/../new.md')],
    ['a link that stays in the folder', () => files(join(folder, 'link-in', 'new.md'))],
    ['a move inside the folder', () => files([join(folder, 'notes/today.md'), 'moved.md'])],
    ['a name that only starts like .git', () => files('.gitignore', '.github/ci.yml')],
    [
      'a folder that is a link, by its own path',
      () => files(join(root, 'folder-link', 'new.md')),
      () => join(root, 'folder-link'),
    ],
    [
      'a folder that is a link, by its real path',
      () => files(join(folder, 'new.md')),
      () => join(root, 'folder-link'),
    ],
    [
      'a folder below a .codex folder',
      () => files(join(root, '.codex', 'agent', 'new.md')),
      () => join(root, '.codex', 'agent'),
    ],
    [
      'all 32 files of a full preview',
      () => files(...Array.from({ length: 32 }, (_, index) => `many/${index}.md`)),
    ],
  ];
  for (const [name, change, directory] of cases) {
    test(name, async () => {
      const asked = await host({ directory: directory?.() ?? folder })(change());
      expect(asked).toMatchObject(unasked);
    });
  }
});

describe('commands only: changes that are asked about', () => {
  const cases: [name: string, change: () => Preview | undefined, directory?: () => string][] = [
    ['a file outside the folder', () => files(join(root, 'outside', 'file.md'))],
    ['a folder whose name starts the same', () => files(join(root, 'folder-beside', 'new.md'))],
    ['the folder itself', () => files(folder)],
    ['a path that leaves by ..', () => files('../outside/new.md')],
    ['a path that leaves through a link and ..', () => files('link-out/../new.md')],
    ['a link to a folder outside', () => files(join(folder, 'link-out', 'new.md'))],
    ['a link to a file outside', () => files(join(folder, 'file-link-out.md'))],
    ['a link to a file outside that is missing', () => files(join(folder, 'link-to-nothing.md'))],
    ['a move out of the folder', () => files(['notes/today.md', join(root, 'outside', 'new.md')])],
    ['a move into the folder', () => files([join(root, 'outside', 'file.md'), 'new.md'])],
    ['a file in .git before an ordinary one', () => files('.git/x', 'notes.md')],
    ['a file in .git after an ordinary one', () => files('notes.md', '.git/x')],
    [
      'a file with a second name between ordinary ones',
      () => files('new.md', 'named-twice.md', 'other.md'),
    ],
    ['a move out of .git before an ordinary file', () => files(['.git/x', 'x.md'], 'notes.md')],
    ['a file outside before an ordinary one', () => files('../outside/new.md', 'new.md')],
    ['one file outside among others', () => files('new.md', '../outside/new.md', 'other.md')],
    ['a file in .git', () => files('.git/hooks/pre-commit')],
    ['a file in .codex, which does not exist', () => files('.codex/config.toml')],
    ['a file in .agents', () => files('.agents/skills/new.md')],
    ['a file in .aws', () => files('.aws/credentials')],
    ['a .aws deeper in the folder', () => files('packages/one/.aws/config')],
    ['.aws in other letter case', () => files('.AWS/config')],
    ['a file named .git', () => files('notes/.git')],
    ['a .git deeper in the folder', () => files('packages/one/.git/config')],
    ['.git in other letter case', () => files('.GIT/config')],
    ['.codex in other letter case', () => files('notes/.Codex/config.toml')],
    ['.agents in a spelling a file system may fold', () => files('.agent\u{17f}/new.md')],
    ['a link into .git', () => files(join(folder, 'link-to-hooks', 'pre-commit'))],
    ['a move into .git', () => files(['notes/today.md', '.git/hooks/pre-commit'])],
    ['a link that leads to itself', () => files('loop/new.md')],
    ['a file used as a folder', () => files('notes/today.md/new.md')],
    ['a path that is not text', () => files('notes/\u{fffd}.md')],
    ['a path with a null character', () => files('notes/\0.md')],
    ['an empty path', () => files('')],
    ['an empty move target', () => files(['new.md', ''])],
    [
      'a .git in a folder that is a link',
      () => files(join(root, 'folder-link', '.git', 'config')),
      () => join(root, 'folder-link'),
    ],
    ['a folder that does not exist', () => files('new.md'), () => join(root, 'missing')],
    [
      'a folder that is not a full path',
      () => files(join(folder, 'new.md')),
      () => relative(process.cwd(), folder),
    ],
    ['a file with a second name outside the folder', () => files('name-of-outside.md')],
    ['a file with a second name inside the folder', () => files('named-twice.md')],
    ['a link to a file with a second name', () => files('link-in/second-name.md')],
    ['a move onto a file with a second name', () => files(['new.md', 'named-twice.md'])],
    ['a protected name with a character nobody sees', () => files('.g\u{200c}it/config')],
    ['a link with a protected name', () => files('packages/.codex/new.md')],
    ['a path that leaves a missing folder by ..', () => files('missing/../new.md')],
    [
      'a path that is inside only when its link is followed before ..',
      () => files('link-deep/../../new.md'),
    ],
    [
      'a path that is inside only when .. is dropped before its link is followed',
      () => files('link-out/../inside-by-spelling.md'),
    ],
    ['no preview', () => undefined],
    ['a preview without files', () => files()],
    [
      '33 files, one more than the preview holds',
      () => ({
        ...files(...Array.from({ length: 32 }, (_, index) => `many/${index}.md`)),
        fileCount: 33,
        complete: false,
      }),
    ],
    ['a preview that says it is not complete', () => ({ ...files('new.md'), complete: false })],
    ['a preview with fewer files than it counts', () => ({ ...files('new.md'), fileCount: 2 })],
  ];
  for (const [name, change, directory] of cases) {
    test(name, async () => {
      const { question } = await host({ directory: directory?.() ?? folder })(change());
      expect(question).toMatchObject({ action: 'file-change' });
      expect(question?.rememberScope).toBeUndefined();
    });
  }

  test('extra write access, whatever files change', async () => {
    const { question } = await host()(files('new.md'), { grantRoot: folder });
    expect(question).toMatchObject({ cwd: folder });
    expect(question?.rememberScope).toBeUndefined();
  });

  test('a turn restored with a stored preview shows it and still asks', async () => {
    const stored = {
      threadId: 'thread-1',
      activeTurnId: 'turn-1',
      directory: folder,
      model: 'gpt-5',
      files: [
        {
          requestId: '7',
          fileCount: 2,
          changes: [
            { path: 'notes/today.md', diff: '+new', movePath: 'moved.md' },
            { path: 'old.md', diff: 'old', kind: 'delete' },
          ],
        },
      ],
    };
    const { question } = await host()(undefined, { restore: stored });
    expect(question).toMatchObject({ fileCount: 2, changes: stored.files[0]!.changes });
    expect(question?.rememberScope).toBeUndefined();
  });
});

test('a question says which files are new or go away, and the host keeps that', async () => {
  const changes = [
    { path: '../outside/new.md', diff: 'new', kind: 'add' as const },
    { path: 'old.md', diff: 'old', kind: 'delete' as const },
  ];
  const { question, checkpoints } = await host()({ fileCount: 2, complete: true, changes });
  expect(question?.changes).toEqual(changes);
  expect(checkpoints).toMatchObject([{ files: [{ requestId: '7', changes }] }]);
});

describe('a question names the folder of the files only when they are all inside it', () => {
  const cases: [name: string, change: () => Preview | undefined, inside: true | undefined][] = [
    ['a file in .git', () => files('.git/config'), true],
    ['a file with a second name', () => files('new.md', 'named-twice.md'), true],
    ['a file outside', () => files('../outside/new.md'), undefined],
    ['a file outside after one in .git', () => files('.git/config', '../outside/a'), undefined],
    ['a move out', () => files(['notes/today.md', '../outside/new.md']), undefined],
    ['files that are not known', () => undefined, undefined],
  ];
  for (const [name, change, inside] of cases) {
    test(name, async () => {
      const { question } = await host()(change());
      expect(question).toMatchObject({ cwd: folder });
      expect(question?.insideFolder).toBe(inside);
    });
  }

  test('extra write access to another folder', async () => {
    const outside = join(root, 'outside');
    const inside = await host()(files('new.md'), { grantRoot: outside });
    expect(inside.question).toMatchObject({ cwd: folder, grantRoot: outside, insideFolder: true });
    const beyond = await host()(files('../outside/new.md'), { grantRoot: outside });
    expect(beyond.question).toMatchObject({ cwd: folder, grantRoot: outside });
    expect(beyond.question?.insideFolder).toBeUndefined();
  });
});

test('a question about a move carries both ends to the person and to what the host keeps', async () => {
  const outside = join(root, 'outside', 'moved.md');
  const { question, checkpoints } = await host()(files(['notes/today.md', outside]));
  const moved = [{ path: 'notes/today.md', diff: '+new', movePath: outside }];
  expect(question?.changes).toEqual(moved);
  expect(checkpoints).toMatchObject([{ files: [{ requestId: '7', changes: moved }] }]);
});

describe('commands and file changes', () => {
  const both = { approvals: 'commands-and-file-changes' } as const;

  test('asks about every change, and offers the rest of the chat only for one inside the folder', async () => {
    const change = host(both);
    const inside = await change(files('new.md'));
    expect(inside).toMatchObject({
      answer: 'accept',
      question: { rememberScope: { kind: 'file-change' } },
    });
    expect(await change(files('new.md'))).toMatchObject(askedAbout);
    for (const preview of [files('../outside/new.md'), files('.git/config'), undefined]) {
      const { question } = await change(preview);
      expect(question).toBeDefined();
      expect(question?.rememberScope).toBeUndefined();
    }
  });

  test('a remembered answer covers later turns of the chat inside the folder, and nothing else', async () => {
    const change = host(both);
    // Codex is told to accept this one change; the host applies the rest of the answer.
    expect(await change(files('first.md'), { remember: true })).toMatchObject({ answer: 'accept' });
    expect(await change(files('second.md'))).toMatchObject(unasked);
    for (const preview of [
      files('../outside/new.md'),
      files('.git/config'),
      files('named-twice.md'),
      undefined,
    ]) {
      expect(await change(preview)).toMatchObject(askedAbout);
    }
    expect(await change(files('new.md'), { grantRoot: folder })).toMatchObject(askedAbout);
    expect(await change(files('new.md'), { chat: 'chat-2' })).toMatchObject(askedAbout);
    expect(await host(both)(files('new.md'))).toMatchObject(askedAbout);
  });

  test('a run outside a chat is not offered the rest of the chat', async () => {
    const { question } = await host(both)(files('new.md'), { chat: null });
    expect(question).toBeDefined();
    expect(question?.rememberScope).toBeUndefined();
  });

  test('a remembered answer is neither used nor offered while the host says it does not count', async () => {
    const change = host(both);
    await change(files('first.md'), { remember: true });
    for (const mayRemember of [
      async () => false,
      async () => {
        throw new Error('The host cannot tell.');
      },
    ]) {
      const { question } = await change(files('second.md'), { mayRemember });
      expect(question).toBeDefined();
      expect(question?.rememberScope).toBeUndefined();
    }
    expect(await change(files('third.md'), { mayRemember: async () => true })).toMatchObject(
      unasked,
    );
  });

  test('a remembered answer ends when the folder leads somewhere else', async () => {
    const directory = join(root, 'moving-link');
    await symlink(folder, directory);
    const change = host({ ...both, directory });
    await change(files('first.md'), { remember: true });
    expect(await change(files('second.md'))).toMatchObject(unasked);
    await rm(directory);
    await symlink(join(root, 'folder-beside'), directory);
    expect(await change(files('third.md'))).toMatchObject(askedAbout);
  });

  test('a remembered answer lasts when the agent is resolved again, for its folder alone', async () => {
    const rememberedAnswers = new Set<string>();
    const change = host({ ...both, rememberedAnswers });
    await change(files('first.md'), { remember: true });
    expect(await change(files('second.md'), { again: {} })).toMatchObject(unasked);
    const elsewhere = await change(files('new.md'), {
      again: { directory: join(root, 'outside') },
    });
    expect(elsewhere.question).toBeDefined();
  });
});

describe("the host's own folders", () => {
  /** A host whose own folder is `<root>/<name>`, with an agent that works in `directory`. */
  async function besideOwn(name: string, directory: string, more = {}) {
    const own = join(root, name);
    await mkdir(join(own, 'agents'), { recursive: true });
    return {
      own,
      change: host({ directory, ownFolders: createOwnFolders(async () => [own]), ...more }),
    };
  }
  const modes = ['commands-only', 'commands-and-file-changes'] as const;

  for (const approvals of modes) {
    test(`${approvals}: a change in one is asked about each time, and never remembered`, async () => {
      const directory = join(root, `around-${approvals}`);
      const { own, change } = await besideOwn(`around-${approvals}/home`, directory, { approvals });
      // A remembered answer for the folder around it covers the rest of the folder alone.
      await change(files('notes.md'), { remember: true });
      expect(await change(files('notes.md'))).toMatchObject(unasked);
      for (const preview of [
        files('home/agents/new.md'),
        files(join(own, 'plugins', 'new', 'plugin.ts')),
        files('notes.md', 'home/configuration.json'),
        files(['notes.md', 'home/agents/notes.md']),
      ]) {
        const { question } = await change(preview, { remember: true });
        expect(question).toMatchObject({
          action: 'file-change',
          insideFolder: true,
          hostFolder: true,
        });
        expect(question?.rememberScope).toBeUndefined();
      }
      expect(await change(files('home/agents/new.md'))).toMatchObject(askedAbout);
      // Any other file it asks about is not one of the host's.
      const { question } = await change(files('.git/config'));
      expect(question).toMatchObject({ insideFolder: true });
      expect(question?.hostFolder).toBeUndefined();
    });

    test(`${approvals}: an agent that works in one is asked about every change`, async () => {
      const name = `inside-${approvals}`;
      const { change } = await besideOwn(name, join(root, name, 'agents'), { approvals });
      expect(await change(files('new.md'), { remember: true })).toMatchObject(askedAbout);
      expect(await change(files('new.md'))).toMatchObject(askedAbout);
    });
  }

  test('a link to one made after the start is asked about', async () => {
    const directory = join(root, 'linked-later');
    await mkdir(directory);
    const { own, change } = await besideOwn('linked-later-home', directory);
    expect(await change(files('later/new.md'))).toMatchObject(unasked);
    await symlink(join(own, 'agents'), join(directory, 'later'));
    expect(await change(files('later/new.md'))).toMatchObject(askedAbout);
  });

  test('a folder that leads to one since the start is asked about', async () => {
    const directory = join(root, 'repointed');
    await symlink(folder, directory);
    const { own, change } = await besideOwn('repointed-home', directory);
    expect(await change(files('new.md'))).toMatchObject(unasked);
    await rm(directory);
    await symlink(own, directory);
    expect(await change(files('new.md'))).toMatchObject(askedAbout);
  });

  test('one that moved into the folder since the start is asked about', async () => {
    const directory = join(root, 'moved-into');
    await mkdir(directory);
    const { own, change } = await besideOwn('moving-home', directory);
    await rename(own, join(directory, 'home'));
    await symlink(join(directory, 'home'), own);
    expect(await change(files('home/agents/new.md'))).toMatchObject(askedAbout);
    expect(await change(files('beside.md'))).toMatchObject(unasked);
  });

  test('a change that makes the missing folder a link leads to is asked about', async () => {
    const directory = join(root, 'builds-a-plugin');
    await mkdir(join(directory, 'dist'), { recursive: true });
    const { own, change } = await besideOwn('linking-home', directory);
    await symlink(join(directory, 'dist'), join(own, 'mine'));
    expect(await change(files('dist/plugin.ts'))).toMatchObject(askedAbout);
    await rm(join(directory, 'dist'), { recursive: true });
    for (const _again of [1, 2]) {
      const { question } = await change(files('dist/plugin.ts'), { remember: true });
      expect(question).toMatchObject({ action: 'file-change', hostFolder: true });
      expect(question?.rememberScope).toBeUndefined();
    }
    expect(await change(files('source.ts'))).toMatchObject(unasked);
  });

  describe('a command in, around or beside one', () => {
    const run = (change: ReturnType<typeof host>, more: Partial<CommandRequest> = {}) =>
      change(undefined, { command: { command: 'sh build.sh', ...more }, remember: true });
    const offered = { rememberScope: { kind: 'command' } };

    for (const [where, directoryOf, cwdOf] of [
      ['in one', (own: string) => join(own, 'agents'), undefined],
      ['around one', () => root, undefined],
      ['that runs in one', () => folder, (own: string) => join(own, 'agents')],
      ['whose agent works around one', () => root, () => folder],
    ] as const) {
      test(`${where} is asked about each time, and says why`, async () => {
        const name = `commands-${where.replaceAll(' ', '-')}`;
        const { own, change } = await besideOwn(name, directoryOf(join(root, name)));
        for (const _again of [1, 2]) {
          const { question } = await run(change, { cwd: cwdOf?.(own) ?? directoryOf(own) });
          expect(question).toMatchObject({ action: 'command', hostFolder: true });
          expect(question?.rememberScope).toBeUndefined();
        }
      });
    }

    test('beside one is offered for the rest of the chat, until a link in one leads there', async () => {
      const directory = join(root, 'commands-beside');
      await mkdir(directory);
      const { own, change } = await besideOwn('commands-beside-home', directory);
      const { question } = await run(change, { cwd: directory });
      expect(question).toMatchObject(offered);
      expect(question?.hostFolder).toBeUndefined();
      expect(await run(change, { cwd: directory })).toMatchObject(unasked);
      await symlink(join(directory, 'dist'), join(own, 'mine'));
      const asked = await run(change, { cwd: directory });
      expect(asked.question).toMatchObject({ hostFolder: true });
      expect(asked.question?.rememberScope).toBeUndefined();
    });

    test('is asked about each time while the folders cannot be read', async () => {
      let readable = true;
      const change = host({
        ownFolders: createOwnFolders(async () => {
          if (!readable) throw new Error('The list cannot be read.');
          return [];
        }),
      });
      await run(change);
      expect(await run(change)).toMatchObject(unasked);
      readable = false;
      const { question } = await run(change);
      expect(question).toMatchObject({ action: 'command', hostFolder: 'unknown' });
      expect(question?.rememberScope).toBeUndefined();
    });
  });

  test('every change is asked about while the folders cannot be read', async () => {
    const change = host({
      ownFolders: createOwnFolders(async () => {
        throw new Error('The list cannot be read.');
      }),
    });
    const { question } = await change(files('new.md'));
    expect(question).toMatchObject({ insideFolder: true, hostFolder: 'unknown' });
    expect(question?.rememberScope).toBeUndefined();
  });

  test('a change of several files counts as the one nearest to the host, in any order', async () => {
    const directory = join(root, 'several-files');
    const { change } = await besideOwn('several-files/home', directory);
    const paths = ['notes.md', 'home/agents/new.md', '.git/config'];
    for (const first of paths) {
      const { question } = await change(files(first, ...paths.filter((path) => path !== first)));
      expect(question).toMatchObject({ insideFolder: true, hostFolder: true });
    }
  });

  test('a link deeper in one is asked about, though it leads into the agent’s folder', async () => {
    const directory = join(root, 'linked-from-deep');
    await mkdir(directory);
    await writeFile(join(directory, 'index.ts'), '');
    const { own, change } = await besideOwn('deep-home', directory);
    const deeper = join(own, 'agents', 'index.ts');
    await symlink(join(directory, 'index.ts'), deeper);
    const { question } = await change(files(deeper));
    expect(question).toMatchObject({ hostFolder: true });
    expect(await change(files('index.ts'))).toMatchObject(unasked);
  });

  // Another system has no second spelling of this kind, so there is nothing to compare there.
  test.skipIf(process.platform !== 'darwin')(
    'a command in one, spelled as only macOS opens it, is asked about each time',
    async () => {
      const { own, change } = await besideOwn('spelled-home', folder);
      const { dev, ino } = await stat(join(own, 'agents'), { bigint: true });
      const cwd = `/.vol/${dev}/${ino}`;
      for (const again of [{ directory: cwd }, {}]) {
        const { question } = await change(undefined, { command: { cwd }, again, remember: true });
        expect(question).toMatchObject({ action: 'command', hostFolder: true });
        expect(question?.rememberScope).toBeUndefined();
      }
    },
  );

  test('a link in one that cannot be followed: each change and command says that nobody can tell', async () => {
    const directory = join(root, 'beside-unfollowed');
    await mkdir(directory);
    const { own, change } = await besideOwn('unfollowed-home', directory);
    await symlink('x'.repeat(300), join(own, 'mine'));
    const changed = await change(files('new.md'), { remember: true });
    const ran = await change(undefined, { command: { cwd: directory }, remember: true });
    for (const { question } of [changed, ran]) {
      expect(question).toMatchObject({ hostFolder: 'unknown' });
      expect(question?.rememberScope).toBeUndefined();
    }
  });

  describe('a folder with a link on the way to one', () => {
    const layouts: [name: string, make: (own: string, directory: string) => Promise<string>][] = [
      [
        'that a link in one passes through',
        async (own, directory) => {
          await symlink(join(directory, 'current'), join(own, 'mine'));
          return own;
        },
      ],
      ['that is one itself', async (_own, directory) => join(directory, 'current')],
    ];
    test.each(layouts)('%s: a command is never remembered', async (name, make) => {
      const base = join(root, name.replaceAll(' ', '-'));
      const directory = join(base, 'project');
      for (const path of ['project', 'home', 'store']) {
        await mkdir(join(base, path), { recursive: true });
      }
      await symlink('../store', join(directory, 'current'));
      const listed = await make(join(base, 'home'), directory);
      const change = host({ directory, ownFolders: createOwnFolders(async () => [listed]) });
      for (const _again of [1, 2]) {
        const { question } = await change(undefined, {
          command: { command: 'sh build.sh', cwd: directory },
          remember: true,
        });
        expect(question).toMatchObject({ action: 'command', hostFolder: true });
        expect(question?.rememberScope).toBeUndefined();
      }
      expect(await change(files('notes.md'))).toMatchObject(unasked);
    });

    test('a change of the link is asked about, though it leads elsewhere in the folder', async () => {
      const base = join(root, 'replaces-a-link');
      const directory = join(base, 'project');
      await mkdir(join(directory, 'store'), { recursive: true });
      await writeFile(join(directory, 'store', 'mode.txt'), '');
      await symlink('store/mode.txt', join(directory, 'current'));
      const ownFolders = createOwnFolders(async () => [`${directory}/current/../later`]);
      const change = host({ directory, ownFolders });
      const { question } = await change(files('current'));
      expect(question).toMatchObject({ hostFolder: true });
      expect(await change(files('notes.md'))).toMatchObject(unasked);
    });
  });
});

describe('a command allowed for the rest of the chat', () => {
  const run = (change: ReturnType<typeof host>, more: Parameters<typeof change>[1] = {}) =>
    change(undefined, { command: {}, ...more });
  const offered = { kind: 'command', program: 'rm' };

  test('is kept by the host, so Codex is told to accept the one command', async () => {
    const change = host();
    const first = await run(change, { remember: true });
    expect(first).toMatchObject({ answer: 'accept', question: { rememberScope: offered } });
    expect(await run(change)).toMatchObject(unasked);
  });

  test('asks again when a run may use no remembered answer, and offers none', async () => {
    const change = host();
    await run(change, { remember: true });
    for (const mayRemember of [
      async () => false,
      async () => {
        throw new Error('The host cannot tell.');
      },
    ]) {
      const { question } = await run(change, { mayRemember, remember: true });
      expect(question).toMatchObject({ action: 'command' });
      expect(question?.rememberScope).toBeUndefined();
    }
    // The answers in between changed nothing for a run that may use the first one.
    expect(await run(change, { mayRemember: async () => true })).toMatchObject(unasked);
  });

  test('covers that command in that folder and chat, and nothing else', async () => {
    const change = host();
    await run(change, { remember: true });
    for (const more of [
      { chat: 'chat-2' },
      { command: { command: 'rm -rf notes' } },
      { command: { cwd: join(folder, 'notes') } },
      { command: { environmentId: 'other' } },
      { command: { reason: 'Run it outside the sandbox.' } },
      { command: { approvalId: 'part-of-it' } },
      { command: { networkApprovalContext: { host: 'example.com', protocol: 'https' as const } } },
      { command: { kind: 'writeStdin' as const } },
      { command: { command: null } },
    ]) {
      expect(await run(change, more)).toMatchObject({ question: { action: 'command' } });
    }
    expect(await run(host())).toMatchObject({ question: { rememberScope: offered } });
    // It says nothing about file changes.
    expect(await change(files('../outside/new.md'))).toMatchObject(askedAbout);
  });

  test('covers the reason it was asked with, and no other', async () => {
    const change = host();
    const cache = { command: { reason: 'Read the cache.' } };
    await run(change, { ...cache, remember: true });
    expect(await run(change, cache)).toMatchObject(unasked);
    for (const reason of ['Run without the sandbox.', '', null]) {
      expect(await run(change, { command: { reason } })).toMatchObject({
        question: { rememberScope: offered },
      });
    }
  });

  test('ends when the folder leads somewhere else', async () => {
    const directory = join(root, 'moving-command-link');
    await symlink(folder, directory);
    const change = host({ directory });
    await run(change, { remember: true });
    await rm(directory);
    await symlink(join(root, 'folder-beside'), directory);
    expect(await run(change)).toMatchObject({ question: { action: 'command' } });
  });

  test('lasts when the agent is resolved again, and is not offered outside a chat', async () => {
    const change = host({ rememberedAnswers: new Set<string>() });
    await run(change, { remember: true });
    expect(await run(change, { again: {} })).toMatchObject(unasked);
    const { question } = await run(host(), { chat: null });
    expect(question).toBeDefined();
    expect(question?.rememberScope).toBeUndefined();
  });
});

test('the protected names were compared with this release of Codex', () => {
  // When the pin moves, compare the names in file-change-scope.ts with the new release's source.
  expect(PINNED_CODEX_VERSION).toBe('0.174.0');
});
