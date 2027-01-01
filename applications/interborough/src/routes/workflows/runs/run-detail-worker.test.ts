/**
 * The paired Worker a run uses, at `/runs/:run` (COR-3671): its name in the Details rail, and what
 * the run waits for it for under the run's status, both as the task serves them to this reader.
 */
import { HttpClient } from '@lostgradient/weft';
import { cleanup, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, test } from 'bun:test';

import { USAGE_COPY } from '~/src/application/copy/cost.ts';
import RouteOutletHarness from '~/src/application/shell/route-outlet.test-harness.svelte';
import { taskFixture } from '~/src/lib/bureau-fixtures.test-support.ts';
import type { TaskView } from '~/src/lib/bureau-tasks.ts';
import {
  emptyBureauWorld,
  installBureauWorld,
  type BureauWorldStub,
} from '~/src/lib/bureau-world.test-support.ts';
import { landAt } from '~/src/lib/route-component.test-support.ts';
import { AUTHORIZATION_SCOPES } from '~/src/lib/scopes.svelte.ts';

let stub: BureauWorldStub | undefined;

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  stub?.restore();
  stub = undefined;
  sessionStorage.clear();
});

const WORKER_NAME = 'W'.repeat(128);
const OWNERS = `Waiting for ${WORKER_NAME}. Start the Worker on Interborough's computer. Nothing has been sent.`;
const EVERYONES = 'Waiting for its Worker to start. Nothing has been sent.';
const WORKER = {
  installationId: '742839c3-c8cf-4b11-b747-0c8f85e8751f',
  label: WORKER_NAME,
  connection: 'openai',
  billing: 'api-key' as const,
};

const run = (extra: Partial<TaskView>): TaskView =>
  taskFixture({
    id: 'run-1',
    contextId: 'session-1',
    agentName: 'echo',
    status: 'working',
    usage: {
      promptTokens: 700,
      completionTokens: 800,
      totalTokens: 1500,
      costUsd: 0.12,
      costBasis: 'estimated',
      billing: ['api-key'],
      runtime: 'customer-managed',
    },
    ...extra,
  });

function open(task: TaskView) {
  const world = emptyBureauWorld({ tasks: [task] });
  stub = installBureauWorld(world);
  stub.on('bureau.goals.list', () => ({ goals: [], nextOffset: null }));
  stub.on('bureau.contexts.list', () => ({ contexts: [], nextOffset: null }));
  stub.on('bureau.agents.list', () => ({ agents: [] }));
  landAt('/runs/run-1');
  const view = render(RouteOutletHarness, {
    props: {
      client: new HttpClient({ baseUrl: 'http://localhost/api' }),
      scopes: AUTHORIZATION_SCOPES,
    },
  } as never);
  return { world, view, stream: () => stub?.streams.at(-1) };
}

/** The line under the run's status, and the facts of the rail in their order. */
const wait = (container: HTMLElement) =>
  container.querySelector('[data-run-waiting]')?.textContent ?? '';
const facts = (rail: HTMLElement) =>
  [...rail.querySelectorAll('dt')].map((term) => [
    term.textContent.trim(),
    term.nextElementSibling?.textContent?.trim() ?? '',
  ]);

test('AC11: whoever paired the Worker reads its name after the location, and its wait under the status', async () => {
  const { view } = open(
    run({ worker: WORKER, waiting: { reason: 'worker-offline', message: OWNERS } }),
  );

  const rail = await view.findByRole('complementary');
  await waitFor(() => expect(wait(view.container)).toBe(OWNERS));
  const read = facts(rail);
  const at = read.findIndex(([term]) => term === USAGE_COPY.reportedLocation);
  expect(read[at + 1]).toEqual(['Worker', WORKER_NAME]);
  // Said once on the page, and no identifier or connection with it.
  expect(view.container.textContent?.split(OWNERS)).toHaveLength(2);
  expect(view.container.textContent).not.toContain(WORKER.installationId);
});

test('AC11: anybody else reads the same facts with no Worker named', async () => {
  const { view } = open(run({ waiting: { reason: 'worker-offline', message: EVERYONES } }));

  const rail = await view.findByRole('complementary');
  await waitFor(() => expect(wait(view.container)).toBe(EVERYONES));
  const terms = facts(rail).map(([term]) => term);
  expect(terms).toContain(USAGE_COPY.reportedLocation);
  expect(terms).not.toContain('Worker');
});

test('a run that ended says nothing of the wait it was last read with', async () => {
  const { view, stream, world } = open(
    run({ worker: WORKER, waiting: { reason: 'worker-offline', message: OWNERS } }),
  );
  await waitFor(() => expect(wait(view.container)).toBe(OWNERS));
  await waitFor(() => expect(stream()).toBeDefined());

  // The stream says the run ended before the run itself can be read again.
  world.tasks = [];
  stream()?.push({
    kind: 'task.snapshot',
    cursor: '9',
    taskId: 'run-1',
    status: 'canceled',
    finishReason: 'aborted',
    message: null,
  });

  await waitFor(() => expect(wait(view.container)).toBe(''));
});
