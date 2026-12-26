import { describe, expect, it } from 'bun:test';
import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { waitUntil } from '@lostgradient/testing/wait-until';

import {
  createDirectories,
  createScenario,
  keyCanary,
  promptCanary,
  prompted,
  runTurn,
  type RunningTurn,
  type Scenario,
} from './claude-host.test-support';
import { createClaudeRunner } from './claude-runner';
import { ClaudeConnectionRefusedError } from './errors';
import {
  behaviorOf,
  claudeMessages,
  expectedInitialization,
  sessionId,
} from './fake-claude.test-support';

async function finish(scenario: Scenario, turn: RunningTurn, index = 0): Promise<unknown> {
  scenario.claude.sessions[index]!.send(claudeMessages.success());
  return turn.ended;
}

const state = { sessionId, connectionId: 'connection-1', account: 'account-label' };

describe('a permitted turn', () => {
  it('yields deltas, messages, tool events and state, and ends once', async () => {
    const scenario = createScenario();
    const turn = runTurn(scenario.runner);
    const session = await prompted(scenario.claude);
    expect(session.prompts).toEqual([
      {
        type: 'user',
        message: { role: 'user', content: promptCanary },
        parent_tool_use_id: null,
        client_composed: true,
      },
    ]);
    session.send(claudeMessages.delta('Hel'));
    session.send(
      claudeMessages.assistant(
        { type: 'text', text: 'Hello' },
        { type: 'tool_use', id: 'call-1', name: 'Read', input: { file_path: 'a.txt' } },
      ),
    );
    session.send(claudeMessages.toolResult('call-1', 'contents'));
    session.send(claudeMessages.success());
    expect(await turn.ended).toBeUndefined();

    const call = { id: 'call-1', name: 'Read', arguments: { file_path: 'a.txt' } };
    expect(turn.events).toEqual([
      { type: 'state', state },
      { type: 'text-delta', delta: 'Hel' },
      { type: 'message', text: 'Hello' },
      { type: 'tool-start', call },
      { type: 'tool', call, outcome: 'success', output: 'contents' },
    ]);
    expect(session.closed).toBe(1);
    await waitUntil(() => session.promptEnded, { message: 'the prompt to end' });
  });

  it('resumes the saved session and yields the same state', async () => {
    const scenario = createScenario();
    const turn = runTurn(scenario.runner, { state });
    const session = await prompted(scenario.claude);
    expect(session.options['resume']).toBe(sessionId);
    expect(session.prompts).toMatchObject([{ client_composed: true }]);
    await finish(scenario, turn);
    expect(await turn.ended).toBeUndefined();
  });

  it('runs an edit only after that tool use is approved', async () => {
    const scenario = createScenario();
    const { directory } = scenario.directories;
    writeFileSync(join(directory, 'a.txt'), 'one');
    const turn = runTurn(scenario.runner);
    const session = await prompted(scenario.claude);
    const input = { file_path: 'a.txt', old_string: 'one', new_string: 'two' };

    const approved = session.ask('Edit', input, 'call-1');
    await waitUntil(() => turn.approvals.requests.length === 1, { message: 'the approval' });
    turn.approvals.requests[0]!.answer('approve');
    expect(await approved).toEqual({
      behavior: 'allow',
      updatedInput: { ...input, file_path: join(directory, 'a.txt') },
    });

    for (const [index, outcome] of (['deny', 'closed'] as const).entries()) {
      const refused = session.ask('Edit', input, `call-${index + 2}`);
      await waitUntil(() => turn.approvals.requests.length === index + 2, {
        message: 'the approval',
      });
      turn.approvals.requests.at(-1)!.answer(outcome);
      expect(await behaviorOf(refused)).toBe('deny');
    }
    // A repeated tool use id is never asked or answered again.
    expect(await behaviorOf(session.ask('Edit', input, 'call-1'))).toBe('deny');
    expect(turn.approvals.requests).toHaveLength(3);
    await finish(scenario, turn);
  });

  it('asks with the file, the hunk and the directory', async () => {
    const scenario = createScenario();
    const { directory } = scenario.directories;
    writeFileSync(join(directory, 'a.txt'), 'one\ntwo');
    const turn = runTurn(scenario.runner);
    const session = await prompted(scenario.claude);
    const edit = session.ask(
      'Edit',
      { file_path: 'a.txt', old_string: 'one\ntwo', new_string: 'three', replace_all: true },
      'edit-1',
    );
    await waitUntil(() => turn.approvals.requests.length === 1, { message: 'the edit' });
    const write = session.ask('Write', { file_path: 'new.txt', content: 'a\nb' }, 'write-1');
    await waitUntil(() => turn.approvals.requests.length === 2, { message: 'the write' });
    const [first, second] = turn.approvals.requests;
    expect(first).toMatchObject({
      protocol: 'claude-agent',
      requestId: 'edit-1',
      action: 'file-change',
      cwd: directory,
      fileCount: 1,
      prompt: 'Claude Agent asks to edit a.txt (every occurrence)',
      changes: [{ path: 'a.txt', diff: '@@ -1,2 +1,1 @@\n-one\n-two\n+three' }],
    });
    expect(second).toMatchObject({
      requestId: 'write-1',
      prompt: 'Claude Agent asks to write new.txt',
      changes: [{ path: 'new.txt', diff: '@@ -0,0 +1,2 @@\n+a\n+b' }],
    });
    first!.answer('deny');
    second!.answer('deny');
    await Promise.all([edit, write]);
    await finish(scenario, turn);
  });

  it('does not clip a long diff', async () => {
    const scenario = createScenario();
    const turn = runTurn(scenario.runner);
    const session = await prompted(scenario.claude);
    const content = 'x'.repeat(20_000);
    const asked = session.ask('Write', { file_path: 'long.txt', content });
    await waitUntil(() => turn.approvals.requests.length === 1, { message: 'the approval' });
    expect(turn.approvals.requests[0]!.changes![0]!.diff).toEndWith(`+${content}`);
    turn.approvals.requests[0]!.answer('deny');
    await asked;
    await finish(scenario, turn);
  });

  it('refuses a change whose diff cannot be built, without asking', async () => {
    const scenario = createScenario();
    const turn = runTurn(scenario.runner);
    const session = await prompted(scenario.claude);
    const unreadable: readonly (readonly [string, unknown])[] = [
      ['Edit', { file_path: 'a.txt', new_string: 'b' }],
      ['Edit', { file_path: 'a.txt', old_string: 'a', new_string: 2 }],
      ['Edit', { file_path: 'a.txt', old_string: 'a', new_string: 'b', replace_all: 'yes' }],
      ['Edit', { old_string: 'a', new_string: 'b' }],
      ['Write', { file_path: 'a.txt' }],
      ['Write', { file_path: 7, content: 'a' }],
      ['Write', 'a.txt'],
      ['Write', null],
    ];
    for (const [index, [name, input]] of unreadable.entries()) {
      expect(await behaviorOf(session.ask(name, input, `call-${index}`))).toBe('deny');
    }
    expect(await behaviorOf(session.ask('Write', { file_path: 'a.txt', content: '' }, ''))).toBe(
      'deny',
    );
    expect(turn.approvals.requests).toHaveLength(0);
    await finish(scenario, turn);
  });
});

describe('an approval that arrives late', () => {
  async function pending(scenario = createScenario()) {
    const { directory } = scenario.directories;
    mkdirSync(join(directory, 'sub'));
    writeFileSync(join(directory, 'sub', 'a.txt'), 'one');
    const turn = runTurn(scenario.runner);
    const session = await prompted(scenario.claude);
    const answer = session.ask('Write', { file_path: 'sub/a.txt', content: 'two' });
    await waitUntil(() => turn.approvals.requests.length === 1, { message: 'the approval' });
    return { scenario, turn, session, answer, request: turn.approvals.requests[0]! };
  }

  it('is refused after cancellation, and the question is closed', async () => {
    const { turn, answer, request } = await pending();
    turn.controller.abort();
    expect(request.signal.aborted).toBe(true);
    request.answer('approve');
    expect(await behaviorOf(answer)).toBe('deny');
    expect(await turn.ended).toBeUndefined();
  });

  it('is refused after the turn ends', async () => {
    const { scenario, turn, answer, request } = await pending();
    await finish(scenario, turn);
    expect(request.signal.aborted).toBe(true);
    request.answer('approve');
    expect(await behaviorOf(answer)).toBe('deny');
  });

  const changes: readonly (readonly [string, (scenario: Scenario) => void])[] = [
    ['a revision change', (scenario) => scenario.host.replaceKey('sk-ant-api03-next')],
    ['an epoch change', (scenario) => scenario.host.advanceEpoch()],
    ['a revoked membership', (scenario) => scenario.host.revoke()],
    [
      'the directory moving',
      (scenario) => {
        const { directory, outside } = scenario.directories;
        mkdirSync(join(outside, 'sub'));
        rmSync(directory, { recursive: true });
        symlinkSync(outside, directory);
      },
    ],
    [
      'a parent becoming a link out',
      (scenario) => {
        const { directory, outside } = scenario.directories;
        rmSync(join(directory, 'sub'), { recursive: true });
        symlinkSync(outside, join(directory, 'sub'));
      },
    ],
    [
      'the target becoming a link inside',
      (scenario) => {
        const { directory } = scenario.directories;
        writeFileSync(join(directory, 'b.txt'), 'b');
        rmSync(join(directory, 'sub', 'a.txt'));
        symlinkSync(join(directory, 'b.txt'), join(directory, 'sub', 'a.txt'));
      },
    ],
    [
      'the target being replaced',
      (scenario) => {
        const file = join(scenario.directories.directory, 'sub', 'a.txt');
        const other = join(scenario.directories.directory, 'other');
        writeFileSync(other, 'other');
        // Both exist at once, so the file now at the path cannot reuse the approved one's identity.
        renameSync(other, file);
      },
    ],
    [
      'the target becoming a link to nothing',
      (scenario) => {
        const file = join(scenario.directories.directory, 'sub', 'a.txt');
        rmSync(file);
        symlinkSync(join(scenario.directories.outside, 'gone'), file);
      },
    ],
  ];

  for (const [name, change] of changes) {
    it(`is refused after ${name}`, async () => {
      const { scenario, turn, answer, request } = await pending();
      change(scenario);
      request.answer('approve');
      expect(await behaviorOf(answer)).toBe('deny');
      turn.controller.abort();
      await turn.ended;
    });
  }
});

describe('the options passed to query', () => {
  it('are exactly the listed ones, with only the key, the homes and the memory switch', async () => {
    const scenario = createScenario({ tools: ['Read', 'Edit'] });
    const turn = runTurn(scenario.runner);
    const session = await prompted(scenario.claude);
    const { directory, stateDirectory } = scenario.directories;
    expect(session.options).toEqual({
      abortController: expect.any(AbortController) as unknown,
      cwd: directory,
      model: 'claude-test',
      includePartialMessages: true,
      persistSession: true,
      env: {
        ANTHROPIC_API_KEY: keyCanary,
        HOME: join(stateDirectory, 'home'),
        CLAUDE_CONFIG_DIR: join(stateDirectory, 'config'),
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      },
      tools: ['Read', 'Edit'],
      settingSources: [],
      strictMcpConfig: true,
      mcpServers: {},
      skills: [],
      plugins: [],
      permissionMode: 'default',
      hooks: { PreToolUse: [{ hooks: [expect.any(Function) as unknown] }] },
      canUseTool: expect.any(Function) as unknown,
    });
    await finish(scenario, turn);
  });

  it('adds the instructions, the executable and the resumed session only when given', async () => {
    const scenario = createScenario({
      instructions: 'Be brief.',
      pathToClaudeCodeExecutable: '/opt/claude',
    });
    const turn = runTurn(scenario.runner, { state });
    const session = await prompted(scenario.claude);
    expect(session.options).toMatchObject({
      systemPrompt: 'Be brief.',
      pathToClaudeCodeExecutable: '/opt/claude',
      resume: sessionId,
    });
    await finish(scenario, turn);
  });
});

describe('the credential report', () => {
  const another: readonly unknown[] = [
    { account: { apiKeySource: 'none', apiProvider: 'firstParty' } },
    { account: { apiKeySource: 'oauth', apiProvider: 'firstParty' } },
    { account: { apiKeySource: 'apiKeyHelper', apiProvider: 'firstParty' } },
    { account: { apiKeySource: 'ANTHROPIC_API_KEY', apiProvider: 'bedrock' } },
    { account: { apiProvider: 'gateway' } },
  ];
  const unreadable: readonly unknown[] = [
    undefined,
    null,
    'ready',
    {},
    { account: {} },
    { account: { apiKeySource: 'ANTHROPIC_API_KEY' } },
    { account: { apiProvider: 'firstParty' } },
    { account: { apiKeySource: 1, apiProvider: ['firstParty'] } },
    { account: Object.create({ apiKeySource: 'ANTHROPIC_API_KEY', apiProvider: 'firstParty' }) },
  ];

  for (const [reports, reason, failure] of [
    [another, 'credential-source-mismatch', 'account-changed'],
    [unreadable, 'runtime-unavailable', 'runtime-unavailable'],
  ] as const) {
    it(`closes the query with no prompt on ${reason}`, async () => {
      for (const report of reports) {
        const scenario = createScenario();
        scenario.claude.initialize = async () => report;
        const error = await runTurn(scenario.runner).ended;
        expect(error).toBeInstanceOf(ClaudeConnectionRefusedError);
        expect(error).toMatchObject({ reason, failure });
        expect(scenario.claude.sessions[0]!.closed).toBe(1);
        expect(scenario.claude.sessions[0]!.prompts).toEqual([]);
      }
    });
  }

  it('closes the query with no prompt when initialization throws', async () => {
    const scenario = createScenario();
    scenario.claude.initialize = async () => {
      throw new Error(`refused ${keyCanary}`);
    };
    const error = await runTurn(scenario.runner).ended;
    expect(error).toMatchObject({ reason: 'runtime-unavailable' });
    expect(String((error as Error).stack)).not.toContain(keyCanary);
    expect(scenario.claude.sessions[0]!.prompts).toEqual([]);
    expect(scenario.host.reports).toEqual([]);
  });

  it('holds the prompt until the report is read', async () => {
    const scenario = createScenario();
    const report = Promise.withResolvers<unknown>();
    scenario.claude.initialize = () => report.promise;
    const turn = runTurn(scenario.runner);
    await waitUntil(() => scenario.claude.sessions.length === 1, { message: 'the query' });
    expect(scenario.claude.sessions[0]!.prompts).toEqual([]);
    report.resolve(expectedInitialization);
    await prompted(scenario.claude);
    await finish(scenario, turn);
  });

  it('sends no prompt when the key is replaced between admission and prompt', async () => {
    for (const replace of [
      (scenario: Scenario) => scenario.host.replaceKey('sk-ant-api03-next'),
      (scenario: Scenario) => scenario.host.swapKey('sk-ant-api03-next'),
    ]) {
      const scenario = createScenario();
      scenario.claude.initialize = async () => {
        replace(scenario);
        return expectedInitialization;
      };
      const error = await runTurn(scenario.runner).ended;
      expect(error).toMatchObject({ reason: 'stale-revision', failure: undefined });
      expect(scenario.claude.sessions[0]!.prompts).toEqual([]);
      expect(scenario.claude.sessions[0]!.closed).toBe(1);
    }
  });
});

describe('the tool gates', () => {
  async function running() {
    const scenario = createScenario({ tools: ['Read', 'Glob', 'Grep', 'Write'] });
    const { directory, outside } = scenario.directories;
    writeFileSync(join(directory, 'a.txt'), 'a');
    mkdirSync(join(directory, 'sub'));
    writeFileSync(join(outside, 'secret'), 'secret');
    symlinkSync(outside, join(directory, 'out'));
    symlinkSync(join(outside, 'secret'), join(directory, 'secret-link'));
    symlinkSync(join(outside, 'missing'), join(directory, 'dangling'));
    const turn = runTurn(scenario.runner);
    const session = await prompted(scenario.claude);
    return { scenario, turn, session };
  }

  const refused = (directory: string, outside: string): readonly (readonly [string, unknown])[] => [
    // With no wildcard a search starts in the parent, and finds the name anywhere below it.
    ['Glob', { pattern: directory }],
    ['Glob', { pattern: `${directory}*` }],
    ['Edit', { file_path: 'a.txt', old_string: 'a', new_string: 'b' }],
    ['Bash', { command: 'ls' }],
    ['WebFetch', { url: 'https://example.com' }],
    ['mcp__server__tool', {}],
    ['read', { file_path: 'a.txt' }],
    ['Read', { file_path: '../outside/secret' }],
    ['Read', { file_path: join(outside, 'secret') }],
    ['Read', { file_path: 'out/secret' }],
    ['Read', { file_path: 'secret-link' }],
    ['Read', { file_path: 'dangling' }],
    ['Read', { file_path: 'out/../a.txt' }],
    ['Read', { file_path: 'sub/../../outside/secret' }],
    ['Read', { file_path: '~/secret' }],
    ['Read', { file_path: ` ${join(outside, 'secret')}` }],
    ['Read', { file_path: 'a.txt\u0000' }],
    ['Read', { file_path: '' }],
    ['Read', {}],
    ['Read', 'a.txt'],
    ['Glob', { pattern: '../**' }],
    ['Glob', { pattern: `${outside}/*` }],
    ['Glob', { pattern: '/*' }],
    ['Glob', { pattern: 'out/*' }],
    ['Glob', { pattern: '{/etc,sub}/*' }],
    ['Glob', { pattern: '{..,sub}/*' }],
    ['Glob', { pattern: '~/*' }],
    ['Glob', { pattern: '\\.\\./*' }],
    ['Glob', { pattern: '*', path: 'out' }],
    ['Glob', { pattern: '*', path: 7 }],
    ['Glob', { path: 'sub' }],
    ['Grep', { pattern: 'x', path: '..' }],
    ['Grep', { pattern: 'x', path: 'out' }],
    ['Grep', { pattern: 'x', glob: '../*' }],
    ['Grep', { pattern: 'x', glob: 3 }],
    ['Grep', {}],
    ['Write', { file_path: '.', content: 'x' }],
    ['Write', { file_path: 'sub', content: 'x' }],
    ['Write', { file_path: 'dangling', content: 'x' }],
    ['Write', { file_path: join(outside, 'new'), content: 'x' }],
  ];

  for (const gate of ['the PreToolUse hook', 'canUseTool'] as const) {
    const decide = async (
      session: Awaited<ReturnType<typeof prompted>>,
      name: unknown,
      input: unknown,
      index: number,
    ): Promise<string> =>
      gate === 'canUseTool'
        ? behaviorOf(session.ask(name, input, `call-${index}`))
        : session.hook(name, input);

    it(`${gate} denies what is not granted, outside the directory or unreadable`, async () => {
      const { scenario, turn, session } = await running();
      const cases = refused(scenario.directories.directory, scenario.directories.outside);
      const allowed: string[] = [];
      for (const [index, [name, input]] of cases.entries()) {
        if ((await decide(session, name, input, index)) !== 'deny') {
          allowed.push(`${name} ${JSON.stringify(input)}`);
        }
      }
      expect(allowed).toEqual([]);
      expect(turn.approvals.requests).toHaveLength(0);
      await finish(scenario, turn);
    });

    it(`${gate} allows a read inside the directory`, async () => {
      const { scenario, turn, session } = await running();
      const reads: readonly (readonly [string, unknown])[] = [
        ['Read', { file_path: 'a.txt' }],
        ['Read', { file_path: join(scenario.directories.directory, 'a.txt') }],
        ['Glob', { pattern: '**/*.ts' }],
        ['Glob', { pattern: `${scenario.directories.directory}/sub/*`, path: 'sub' }],
        ['Grep', { pattern: '\\.\\./', glob: '*.ts' }],
      ];
      for (const [index, [name, input]] of reads.entries()) {
        expect(await decide(session, name, input, index)).toBe('allow');
      }
      await finish(scenario, turn);
    });

    it(`${gate} denies every call once the host no longer authorizes`, async () => {
      const { scenario, turn, session } = await running();
      scenario.host.revoke();
      expect(await decide(session, 'Read', { file_path: 'a.txt' }, 1)).toBe('deny');
      expect(await turn.ended).toMatchObject({ reason: 'not-a-member' });
      expect(session.closed).toBe(1);
    });

    it(`${gate} denies every call once the turn has ended`, async () => {
      const { scenario, turn, session } = await running();
      await finish(scenario, turn);
      expect(await decide(session, 'Read', { file_path: 'a.txt' }, 1)).toBe('deny');
    });
  }

  it('refuses a write to a file with a second name', async () => {
    const { scenario, turn, session } = await running();
    const { directory, outside } = scenario.directories;
    const { linkSync } = await import('node:fs');
    linkSync(join(outside, 'secret'), join(directory, 'twin'));
    expect(await behaviorOf(session.ask('Write', { file_path: 'twin', content: 'x' }))).toBe(
      'deny',
    );
    expect(turn.approvals.requests).toHaveLength(0);
    await finish(scenario, turn);
  });
});

describe('ending a turn', () => {
  it('makes no call when canceled before it starts', async () => {
    const scenario = createScenario();
    const controller = new AbortController();
    controller.abort();
    const events: unknown[] = [];
    for await (const event of scenario.runner.runTurn({
      runId: 'run-1',
      message: promptCanary,
      history: undefined as never,
      state: undefined,
      approvals: { request: async () => 'deny' },
      claimInput: async () => [],
      signal: controller.signal,
    })) {
      events.push(event);
    }
    expect(events).toEqual([]);
    expect(scenario.claude.sessions).toHaveLength(0);
  });

  it('closes a query that is canceled while it is being made', async () => {
    const scenario = createScenario();
    const turn = runTurn(scenario.runner);
    scenario.claude.onQuery = () => turn.controller.abort();
    expect(await turn.ended).toBeUndefined();
    expect(scenario.claude.sessions[0]!.closed).toBe(1);
    expect(scenario.claude.sessions[0]!.prompts).toEqual([]);
    expect(scenario.host.reports).toEqual([]);
  });

  it('ends a canceled turn with no error while initialization is pending', async () => {
    const scenario = createScenario();
    scenario.claude.initialize = () => new Promise(() => undefined);
    const turn = runTurn(scenario.runner);
    await waitUntil(() => scenario.claude.sessions.length === 1, { message: 'the query' });
    turn.controller.abort();
    expect(await turn.ended).toBeUndefined();
    expect(scenario.claude.sessions[0]!.closed).toBe(1);
    expect(scenario.host.reports).toEqual([]);
  });

  it('stops when the host detaches, and records nothing', async () => {
    const scenario = createScenario();
    const detaching = new AbortController();
    const turn = runTurn(scenario.runner, { detaching: detaching.signal });
    const session = await prompted(scenario.claude);
    detaching.abort();
    expect(await turn.ended).toBeUndefined();
    expect(session.closed).toBe(1);
    expect(scenario.host.reports).toEqual([]);
  });

  it('closes the query when the consumer stops reading', async () => {
    const scenario = createScenario();
    const events = scenario.runner.runTurn({
      runId: 'run-1',
      message: promptCanary,
      history: undefined as never,
      state: undefined,
      approvals: { request: async () => 'deny' },
      claimInput: async () => [],
      signal: new AbortController().signal,
    });
    const iterator = events[Symbol.asyncIterator]();
    const next = iterator.next();
    const session = await prompted(scenario.claude);
    session.send(claudeMessages.delta('a'));
    const first = await next;
    expect(first.value).toMatchObject({ type: 'state' });
    await iterator.return?.();
    expect(session.closed).toBe(1);
  });

  const losses: readonly (readonly [string, (scenario: Scenario) => void])[] = [
    ['a thrown stream', (scenario) => scenario.claude.sessions[0]!.fail(new Error(keyCanary))],
    ['an ended stream', (scenario) => scenario.claude.sessions[0]!.end()],
  ];
  for (const [name, lose] of losses) {
    it(`fails once on ${name}, closing the open approval`, async () => {
      const scenario = createScenario();
      const turn = runTurn(scenario.runner);
      const session = await prompted(scenario.claude);
      const answer = session.ask('Write', { file_path: 'a.txt', content: 'x' });
      await waitUntil(() => turn.approvals.requests.length === 1, { message: 'the approval' });
      lose(scenario);
      const error = await turn.ended;
      expect(error).toMatchObject({ reason: 'runtime-unavailable' });
      expect(String((error as Error).stack)).not.toContain(keyCanary);
      expect(turn.approvals.requests[0]!.signal.aborted).toBe(true);
      expect(await behaviorOf(answer)).toBe('deny');
      expect(await session.hook('Read', { file_path: 'a.txt' })).toBe('deny');
      expect(session.closed).toBe(1);
      expect(scenario.claude.sessions).toHaveLength(1);
    });
  }

  it('closes the query when the credential is replaced mid-stream', async () => {
    const scenario = createScenario();
    const turn = runTurn(scenario.runner);
    const session = await prompted(scenario.claude);
    scenario.host.replaceKey('sk-ant-api03-next');
    session.send(claudeMessages.delta('late'));
    expect(await turn.ended).toMatchObject({ reason: 'stale-revision' });
    expect(turn.events).toEqual([]);
    expect(session.closed).toBe(1);
    expect(session.prompts).toHaveLength(1);
  });

  it('records no failure for a cancel during approval, and allows no later tool', async () => {
    const scenario = createScenario();
    const turn = runTurn(scenario.runner);
    const session = await prompted(scenario.claude);
    const answer = session.ask('Write', { file_path: 'a.txt', content: 'x' });
    await waitUntil(() => turn.approvals.requests.length === 1, { message: 'the approval' });
    turn.controller.abort();
    expect(await behaviorOf(answer)).toBe('deny');
    expect(await turn.ended).toBeUndefined();
    expect(await session.hook('Read', { file_path: 'a.txt' })).toBe('deny');
    expect(session.closed).toBe(1);
    expect(scenario.host.reports).toEqual([]);
  });
});

describe('sessions', () => {
  it('refuses a second live turn on one session, and allows the next one', async () => {
    const scenario = createScenario();
    const first = runTurn(scenario.runner, { state });
    await prompted(scenario.claude);
    const second = runTurn(scenario.runner, { state });
    expect(await second.ended).toMatchObject({ reason: 'session-busy' });
    expect(scenario.claude.sessions).toHaveLength(1);
    await finish(scenario, first);
    const third = runTurn(scenario.runner, { state });
    await prompted(scenario.claude, 1);
    await finish(scenario, third, 1);
  });

  it('refuses a resume of the session a new turn is still running', async () => {
    const scenario = createScenario();
    const first = runTurn(scenario.runner);
    const session = await prompted(scenario.claude);
    session.send(claudeMessages.delta('a'));
    await waitUntil(() => first.events.length === 2, { message: 'the state' });
    expect(await runTurn(scenario.runner, { state }).ended).toMatchObject({
      reason: 'session-busy',
    });
    await finish(scenario, first);
  });

  it('fails a resumed turn that reports another session', async () => {
    const scenario = createScenario();
    const turn = runTurn(scenario.runner, { state: { ...state, sessionId: 'session-2' } });
    const session = await prompted(scenario.claude);
    session.send(claudeMessages.delta('a'));
    expect(await turn.ended).toMatchObject({ reason: 'runtime-unavailable' });
  });

  it('refuses saved state from another connection or account, or unreadable state', async () => {
    const scenario = createScenario();
    for (const saved of [
      { ...state, connectionId: 'connection-2' },
      { ...state, account: 'someone-else' },
      { ...state, sessionId: '../escape' },
      { connectionId: state.connectionId, account: state.account },
      'session-1',
      null,
    ]) {
      expect(await runTurn(scenario.runner, { state: saved }).ended).toMatchObject({
        reason: 'state-mismatch',
      });
    }
    expect(scenario.claude.sessions).toHaveLength(0);
  });
});

describe('the directories and tools', () => {
  it('are checked when the runner is made, naming the field and not the value', () => {
    const scenario = createScenario();
    const { directory, stateDirectory } = createDirectories();
    mkdirSync(join(directory, 'state'));
    mkdirSync(join(stateDirectory, 'work'));
    const make = (overrides: Record<string, unknown>) => () =>
      createClaudeRunner({
        binding: scenario.host.binding(),
        query: scenario.claude.query,
        model: 'claude-test',
        directory,
        stateDirectory,
        tools: ['Read'],
        ...overrides,
      });
    expect(make({})).not.toThrow();
    for (const [overrides, field] of [
      [{ directory: undefined }, 'directory'],
      [{ directory: 'relative' }, 'directory'],
      [{ directory: join(directory, 'absent') }, 'directory'],
      [{ stateDirectory: undefined }, 'stateDirectory'],
      [{ stateDirectory: 'relative' }, 'stateDirectory'],
      [{ stateDirectory: join(directory, 'state') }, 'contain'],
      [{ directory: join(stateDirectory, 'work') }, 'contain'],
      [{ directory: stateDirectory }, 'contain'],
      [{ tools: [] }, 'tools'],
      [{ tools: ['Bash'] }, 'tools'],
      [{ tools: ['Read', 'Read'] }, 'tools'],
      [{ model: '' }, 'model'],
      [{ instructions: '' }, 'instructions'],
      [{ pathToClaudeCodeExecutable: '' }, 'pathToClaudeCodeExecutable'],
      [{ query: undefined }, 'query'],
      [{ binding: { ...scenario.host.binding() } }, 'binding'],
    ] as const) {
      expect(make(overrides)).toThrow(TypeError);
      expect(make(overrides)).toThrow(field);
    }
  });
});
