/** What an independent review found: message text, patterns, what a person is shown and fields. */

import { describe, expect, it } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { waitUntil } from '@lostgradient/testing/wait-until';

import { createScenario, prompted, runTurn, type Scenario } from './claude-host.test-support';
import { behaviorOf, claudeMessages, expectedInitialization } from './fake-claude.test-support';

async function started() {
  const scenario = createScenario();
  writeFileSync(join(scenario.directories.directory, 'a.txt'), 'one');
  const turn = runTurn(scenario.runner);
  const session = await prompted(scenario.claude);
  const finish = async (): Promise<void> => {
    session.send(claudeMessages.success());
    await turn.ended;
  };
  return { scenario, turn, session, finish };
}

describe('authorization that changes while it is being checked', () => {
  const changes = [
    [
      'membership ends',
      'credential',
      (scenario: Scenario) => scenario.host.revoke(),
      'not-a-member',
    ],
    [
      'the epoch advances',
      'epoch',
      (scenario: Scenario) => scenario.host.advanceEpoch(),
      'epoch-changed',
    ],
  ] as const;

  for (const [name, point, change, reason] of changes) {
    it(`sends no prompt when ${name}`, async () => {
      const scenario = createScenario();
      const report = Promise.withResolvers<unknown>();
      scenario.claude.initialize = () => report.promise;
      const turn = runTurn(scenario.runner);
      await waitUntil(() => scenario.claude.sessions.length === 1, { message: 'the query' });
      const held = scenario.host.hold(point);
      report.resolve(expectedInitialization);
      await held.reached;
      change(scenario);
      held.release();
      expect(await turn.ended).toMatchObject({ reason });
      expect(scenario.claude.sessions[0]!.prompts).toEqual([]);
    });

    it(`asks nothing when ${name} during the first check of a change`, async () => {
      const { scenario, turn, session } = await started();
      const held = scenario.host.hold(point);
      const answer = session.ask('Write', { file_path: 'a.txt', content: 'x' });
      await held.reached;
      change(scenario);
      held.release();
      expect(await behaviorOf(answer)).toBe('deny');
      expect(turn.approvals.requests).toHaveLength(0);
      expect(await turn.ended).toMatchObject({ reason });
    });

    it(`refuses an approved change when ${name} during the recheck`, async () => {
      const { scenario, turn, session } = await started();
      const answer = session.ask('Write', { file_path: 'a.txt', content: 'x' });
      await waitUntil(() => turn.approvals.requests.length === 1, { message: 'the approval' });
      const held = scenario.host.hold(point);
      turn.approvals.requests[0]!.answer('approve');
      await held.reached;
      change(scenario);
      held.release();
      expect(await behaviorOf(answer)).toBe('deny');
      expect(await turn.ended).toMatchObject({ reason });
    });

    it(`denies a read in the hook when ${name}`, async () => {
      const { scenario, turn, session } = await started();
      const held = scenario.host.hold(point);
      const decision = session.hook('Read', { file_path: 'a.txt' });
      await held.reached;
      change(scenario);
      held.release();
      expect(await decision).toBe('deny');
      expect(await turn.ended).toMatchObject({ reason });
    });

    it(`publishes no further text when ${name}`, async () => {
      const { scenario, turn, session } = await started();
      const held = scenario.host.hold(point);
      session.send(claudeMessages.delta('late'));
      await held.reached;
      change(scenario);
      held.release();
      expect(await turn.ended).toMatchObject({ reason });
      // Neither the message's session nor its text.
      expect(turn.events).toEqual([]);
    });
  }
});

describe('a sign-out during the credential read', () => {
  it('starts no process holding the signed-out key', async () => {
    const scenario = createScenario();
    const held = scenario.host.hold('credential');
    const turn = runTurn(scenario.runner);
    await held.reached;
    scenario.host.advanceEpoch();
    held.release();
    // Whichever comes first, so a runner that starts a process fails here rather than waiting.
    const outcome = await Promise.race([
      turn.ended,
      waitUntil(() => scenario.claude.sessions.length > 0, { message: 'the query' })
        .then(() => 'a process was started')
        .catch(() => 'no process'),
    ]);
    expect(outcome).toMatchObject({ reason: 'epoch-changed' });
    expect(scenario.claude.sessions).toEqual([]);
    turn.controller.abort();
  });
});

describe('a binary that would not deliver the text as written', () => {
  for (const [name, version] of [
    ['is older than the field', '2.1.247'],
    ['is an older minor', '2.0.999'],
    ['reports no version', undefined],
    ['reports a malformed version', 'latest'],
  ] as const) {
    it(`is closed with no prompt when it ${name}`, async () => {
      const scenario = createScenario();
      scenario.claude.initialize = async () => ({
        ...expectedInitialization,
        claude_code_version: version,
      });
      const turn = runTurn(scenario.runner);
      // Whichever comes first, so a runner that sends the prompt fails here rather than waiting.
      const outcome = await Promise.race([
        turn.ended,
        prompted(scenario.claude).then(() => 'the prompt was sent'),
      ]);
      expect(outcome).toMatchObject({ reason: 'runtime-unavailable' });
      expect(scenario.claude.sessions[0]!.prompts).toEqual([]);
      turn.controller.abort();
    });
  }

  for (const version of ['2.1.248', '2.2.0', '3.0.0']) {
    it(`is not ${version}`, async () => {
      const scenario = createScenario();
      scenario.claude.initialize = async () => ({
        ...expectedInitialization,
        claude_code_version: version,
      });
      const turn = runTurn(scenario.runner);
      const session = await prompted(scenario.claude);
      session.send(claudeMessages.success());
      expect(await turn.ended).toBeUndefined();
    });
  }
});

describe('a pattern with nested braces', () => {
  it('is refused by both gates', async () => {
    const { scenario, session, finish } = await started();
    const { outside } = scenario.directories;
    const cases = [
      ['Glob', { pattern: `{{a},${outside}}/*` }],
      ['Glob', { pattern: `{{a,b},${outside}}/*` }],
      ['Grep', { pattern: 'x', glob: `{{a},${outside}}/*` }],
      ['Glob', { pattern: `{a,{b},/etc}/*` }],
      // Each of these spells `..` without writing it.
      ['Glob', { pattern: '.{.,x}/*' }],
      ['Glob', { pattern: '{.,x}{.,y}/*' }],
      ['Glob', { pattern: '.[.]/*' }],
      ['Glob', { pattern: '.@(.)/*' }],
    ] as const;
    for (const [index, [name, input]] of cases.entries()) {
      expect(await session.hook(name, input)).toBe('deny');
      expect(await behaviorOf(session.ask(name, input, `call-${index}`))).toBe('deny');
    }
    expect(await session.hook('Glob', { pattern: '**/*.{ts,tsx}' })).not.toBe('deny');
    await finish();
  });
});

describe('what a person is shown', () => {
  it('makes hidden and reordering characters visible', async () => {
    const { scenario, turn, session, finish } = await started();
    const name = 'a\u202Etxt.exe';
    const answer = session.ask('Write', {
      file_path: name,
      content: 'safe\u001b[2K\u202Eevil\r\n\ttabbed\u200B',
    });
    await waitUntil(() => turn.approvals.requests.length === 1, { message: 'the approval' });
    const request = turn.approvals.requests[0]!;
    expect(request.changes).toEqual([
      {
        path: 'a⟨U+202E⟩txt.exe',
        diff: '@@ -0,0 +1,2 @@\n+safe⟨U+001B⟩[2K⟨U+202E⟩evil⟨U+000D⟩\n+\ttabbed⟨U+200B⟩',
      },
    ]);
    expect(request.prompt).toBe('Claude Agent asks to write a⟨U+202E⟩txt.exe');
    request.answer('approve');
    // What runs is the file the input names, not the text shown for it.
    expect(await answer).toMatchObject({
      behavior: 'allow',
      updatedInput: { file_path: join(scenario.directories.directory, name) },
    });
    await finish();
  });
});

describe('an input field the tool does not have', () => {
  it('refuses the call without asking', async () => {
    const { turn, session, finish } = await started();
    const cases = [
      ['Read', { file_path: 'a.txt', command: 'x' }],
      ['Glob', { pattern: '*', follow: true }],
      ['Grep', { pattern: 'x', pre: 'x' }],
      ['Edit', { file_path: 'a.txt', old_string: 'one', new_string: 'two', also_write: '/x' }],
      ['Write', { file_path: 'a.txt', content: 'x', mode: '777' }],
      ['Write', JSON.parse('{"file_path":"a.txt","content":"x","__proto__":{}}')],
    ] as const;
    for (const [index, [name, input]] of cases.entries()) {
      expect(await session.hook(name, input)).toBe('deny');
      expect(await behaviorOf(session.ask(name, input, `call-${index}`))).toBe('deny');
    }
    expect(turn.approvals.requests).toHaveLength(0);
    await finish();
  });
});
