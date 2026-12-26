/** What an independent review found: sign-out, a stuck start, a failed open, logins and prompts. */

import { describe, expect, it } from 'bun:test';

import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { waitUntil } from '@lostgradient/testing/wait-until';

import {
  createCopilotHost,
  createScenario,
  createStateDirectory,
  prompted,
  runTurn,
  tokenCanary,
} from './copilot-host.test-support';
import { createCopilotRunner } from './copilot-runner';
import { copilotEvents, createFakeCopilot } from './fake-copilot.test-support';

describe('a sign-out during the credential read', () => {
  it('starts no client and answers no models', async () => {
    const host = createCopilotHost();
    const copilot = createFakeCopilot();
    const binding = host.binding(copilot);
    const held = host.holdCredential();
    const listed = rejectionOf(binding.listModels());
    await held.reached;
    host.advanceEpoch();
    held.release();
    expect(await listed).toMatchObject({ reason: 'epoch-changed' });
    expect(copilot.clients).toEqual([]);
  });

  it('starts no client for a turn', async () => {
    const { host, copilot, runner } = createScenario();
    const held = host.holdCredential();
    const turn = runTurn(runner);
    await held.reached;
    host.advanceEpoch();
    held.release();
    expect(await turn.ended).toMatchObject({ reason: 'epoch-changed' });
    expect(copilot.clients).toEqual([]);
  });
});

describe('a start that never settles', () => {
  it('is stopped when the turn is canceled', async () => {
    const { copilot, runner } = createScenario();
    copilot.start = () => Promise.withResolvers<void>().promise;
    const turn = runTurn(runner);
    await waitUntil(() => copilot.clients.length === 1, { message: 'the client' });
    turn.controller.abort();
    expect(await turn.ended).toBeUndefined();
    expect(copilot.clients[0]!.stopped).toBe(1);
  });

  it('is stopped when the model list is canceled', async () => {
    const host = createCopilotHost();
    const copilot = createFakeCopilot();
    copilot.start = () => Promise.withResolvers<void>().promise;
    const controller = new AbortController();
    const listed = rejectionOf(host.binding(copilot).listModels({ signal: controller.signal }));
    await waitUntil(() => copilot.clients.length === 1, { message: 'the client' });
    controller.abort();
    await listed;
    expect(copilot.clients[0]!.stopped).toBe(1);
  });

  it('is stopped again when it settles after the cancel', async () => {
    const { copilot, runner } = createScenario();
    const start = Promise.withResolvers<void>();
    copilot.start = () => start.promise;
    const turn = runTurn(runner);
    await waitUntil(() => copilot.clients.length === 1, { message: 'the client' });
    turn.controller.abort();
    await turn.ended;
    start.resolve();
    await waitUntil(() => copilot.clients[0]!.stopped === 2, { message: 'the second stop' });
  });
});

describe('a session that will not open', () => {
  it('is an uncertain completion the host does not record', async () => {
    const { host, copilot, runner } = createScenario();
    copilot.opening = async () => {
      throw new Error(tokenCanary);
    };
    const error = await runTurn(runner).ended;
    expect(error).toMatchObject({ reason: 'provider-failure', failure: 'uncertain-completion' });
    expect(Bun.inspect(error)).not.toContain(tokenCanary);
    expect(host.reports).toEqual([]);
  });
});

describe('a login spelled in another case', () => {
  it('is the same person, for a turn and for resuming it', async () => {
    const host = createCopilotHost();
    const copilot = createFakeCopilot();
    const stateDirectory = createStateDirectory();
    const tools = [
      { name: 'lookup', description: 'Looks up', parameters: {}, execute: async () => null },
    ];
    const runnerFor = (account: string) =>
      createCopilotRunner({
        binding: host.bindingFor(copilot, { account, stateDirectory }),
        model: 'gpt-test',
        tools,
      });

    const first = runTurn(runnerFor('OctoCat'));
    const opened = await prompted(copilot, 0);
    opened.emit(copilotEvents.idle());
    expect(await first.ended).toBeUndefined();
    const saved = first.events.find((event) => event.type === 'state');

    const second = runTurn(runnerFor('OCTOCAT'), { state: saved!.state });
    const resumed = await prompted(copilot, 1);
    resumed.emit(copilotEvents.idle());
    expect(await second.ended).toBeUndefined();
    expect(copilot.clients[1]!.options.runtime.baseDirectory).toBe(
      copilot.clients[0]!.options.runtime.baseDirectory,
    );
  });
});

describe('an argument that would read as something else', () => {
  it('is shown with its hidden characters written out, and runs as given', async () => {
    const { copilot, runner, executed } = createScenario();
    const turn = runTurn(runner);
    const session = await prompted(copilot);
    const input = { path: 'a\u202Etxt.exe\u200B' };
    const called = session.call('lookup', input);
    await waitUntil(() => turn.requests.length === 1, { message: 'the approval' });
    expect(turn.requests[0]).toMatchObject({
      command: 'lookup {"path":"a⟨U+202E⟩txt.exe⟨U+200B⟩"}',
    });
    turn.requests[0]!.answer('approve');
    await called;
    expect(executed).toEqual([input]);
    session.emit(copilotEvents.idle());
    await turn.ended;
  });
});
