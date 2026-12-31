/**
 * COR-3670 — whoever didn't pair a Worker gets one whole answer about an agent on it, and about an
 * agent above that one, whatever the Worker can do now: the answer for a Worker that isn't paired.
 */
import { AUTHORIZATION_SCOPES } from '@lostgradient/weft';
import { principalFromApiKey } from '@lostgradient/backchannel';
import { afterEach, describe, expect, it } from 'bun:test';
import { z } from 'zod';

import type { WorkerStanding } from '../agent-file-worker.ts';
import { KNOWN_MODEL } from '../testing/agent-file-fixtures.test-support.ts';
import { BUREAU_SCOPES } from './bureau-scopes.ts';
import { BUREAU_HANDLER_OPERATIONS, createBureauHandler } from './create-bureau-handler.ts';
import {
  callAs,
  disposeServed,
  serve,
} from './management/agent-definitions-fixtures.test-support.ts';

afterEach(disposeServed);

/**
 * Every operation whose answer names agents, and why it says no more of a withheld agent than of one
 * whose model the deployment doesn't have. The test below fails for one that isn't here, so an operation
 * added later is judged before it is served:
 *
 * - `catalog`: it reads the agents through `seenBy()`, which leaves withheld ones out.
 * - `definition`: its answer is one of `DESCRIPTIONS`.
 * - `record`: it names the agent that work or a saved record was made with. What that agent can do
 *   now is no part of it. A feed names them so too: the one event that says which agents changed is
 *   on the operator's feed, and a hook is told it as its owner sees it.
 * - `request`: it repeats the identifier it was given, or answers for a write `seenBy()` judges.
 */
const OPERATIONS_NAMING_AGENTS: Readonly<
  Record<string, 'catalog' | 'definition' | 'record' | 'request'>
> = {
  'bureau.deployment.get': 'catalog',
  'bureau.agents.list': 'catalog',
  'bureau.agents.models': 'catalog',
  'bureau.agents.catalog': 'catalog',
  'bureau.agents.definitions.list': 'definition',
  'bureau.agents.definitions.get': 'definition',
  'bureau.agents.versions.list': 'definition',
  'bureau.agents.definitions.revisions': 'record',
  'bureau.agents.overrides.get': 'record',
  'bureau.agents.references': 'request',
  'bureau.agents.definitions.renameimpact': 'request',
  'bureau.agents.definitions.create': 'request',
  'bureau.agents.definitions.update': 'request',
  'bureau.agents.definitions.addreference': 'request',
  'bureau.agents.definitions.rename': 'request',
  'bureau.agents.definitions.delete': 'request',
  'bureau.agents.definitions.duplicate': 'request',
  'bureau.agents.versions.restore': 'request',
  'bureau.agents.overrides.update': 'request',
  'bureau.agents.disable': 'request',
  'bureau.agents.enable': 'request',
  'bureau.agents.try': 'request',
  'bureau.checks.list': 'record',
  'bureau.contexts.get': 'record',
  'bureau.contexts.list': 'record',
  'bureau.contexts.share.status': 'record',
  'bureau.goals.create': 'request',
  'bureau.goals.get': 'record',
  'bureau.goals.list': 'record',
  'bureau.health.attention': 'record',
  'bureau.notifications.list': 'record',
  'bureau.reviews.get': 'record',
  'bureau.reviews.list': 'record',
  'bureau.schedules.create': 'request',
  'bureau.schedules.get': 'record',
  'bureau.schedules.list': 'record',
  'bureau.tasks.cancel': 'record',
  'bureau.tasks.get': 'record',
  'bureau.tasks.inspect': 'record',
  'bureau.tasks.list': 'record',
  'bureau.workflows.get': 'record',
  'bureau.workflows.list': 'record',
  'bureau.workflows.runs.get': 'record',
  'bureau.workflows.runs.list': 'record',
  'bureau.events': 'record',
  'bureau.tasks.events': 'record',
  'operative.runs.events': 'record',
  'bureau.settings.events': 'record',
};

/** The keys an answer names an agent under, anywhere in it. */
function agentKeysOf(schema: unknown): string[] {
  const found = new Set<string>();
  const walk = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) return;
    const properties = (value as { properties?: Record<string, unknown> }).properties;
    for (const key of Object.keys(properties ?? {})) {
      if (/agent|^users$|^userApprovals$/i.test(key)) found.add(key);
    }
    for (const child of Object.values(value)) walk(child);
  };
  walk(schema);
  return [...found];
}

describe('the operations that name agents', () => {
  it('each say why they tell nothing of a withheld one', () => {
    const naming = BUREAU_HANDLER_OPERATIONS.flatMap((operation): string[] => {
      const { name } = operation;
      // A feed's payloads are open, so each feed is judged as a whole.
      if ('eventSchema' in operation) return [name];
      const { outputSchema: schema } = operation as { outputSchema?: z.ZodType };
      const keys =
        schema === undefined
          ? []
          : agentKeysOf(z.toJSONSchema(schema, { io: 'output', unrepresentable: 'any' }));
      return name.startsWith('bureau.agents.') || keys.length > 0 ? [name] : [];
    });
    expect(naming.length).toBeGreaterThan(40);
    expect(Object.keys(OPERATIONS_NAMING_AGENTS).toSorted()).toEqual(naming.toSorted());
  });

  it('answer the same whatever the Worker of a withheld agent can do', async () => {
    const installation = '742839c3-c8cf-4b11-b747-0c8f85e8751f';
    let revision = 1;
    let standing: WorkerStanding | undefined;
    let runsWords: boolean | 'its-owners' = true;
    const served = await serve({
      overrides: {
        workerFileAgents: {
          revision: () => revision,
          standing: () => standing,
          onlyOwnersWords: () => runsWords !== true,
          runsWordsOf: (_choice, author) =>
            runsWords === 'its-owners' ? author === 'worker-owner' : runsWords,
          answersFor: () => true,
          generate: () => async () => ({ content: 'ok', toolCalls: [] }),
        },
      },
    });
    const { agents } = served.bureau;
    await served.put(
      'helper.md',
      `---\nname: Helper\nmodel: worker/openai/gpt-5\nworker:\n  installation: ${installation}\n  billing: plan\na2a: true\n---\nWork.\n`,
    );
    await served.put(
      'lead.md',
      `---\nname: Lead\nmodel: ${KNOWN_MODEL}\ntools: [lookup-order]\napprovals:\n  lookup-order: always\nchildren: [helper]\na2a: true\n---\nLead.\n`,
    );
    await served.put(
      'other.md',
      `---\nname: Other\nmodel: ${KNOWN_MODEL}\ntools: [lookup-order]\n---\nWork.\n`,
    );
    await served.put(
      'top.md',
      `---\nname: Top\nmodel: ${KNOWN_MODEL}\nchildren: [lead]\n---\nTop.\n`,
    );
    const judged = async (
      next: WorkerStanding | undefined,
      words: boolean | 'its-owners' = true,
    ) => {
      standing = next;
      runsWords = words;
      revision += 1;
      await agents.refresh();
    };
    const stateOf = (id: string) => agents.list().find((agent) => agent.id === id)?.state;

    const caller = (method: 'browser-session' | 'api-key') =>
      createBureauHandler(served.bureau, {
        hiddenModels: async () => (row) => row.worker !== undefined,
        authenticateRequest: async () => ({
          method,
          principal: {
            ...principalFromApiKey({
              subject: 'someone-else',
              scopes: [...AUTHORIZATION_SCOPES, ...BUREAU_SCOPES],
            }),
            method,
          },
        }),
      });
    const callers = [caller('browser-session'), caller('api-key')];
    /** Every read that says something of the agents as they are now, as each caller gets it. */
    const answers = () =>
      Promise.all(
        callers.flatMap((handler) =>
          [
            ['bureau.deployment.get', {}],
            ['bureau.agents.list', {}],
            ['bureau.agents.catalog', {}],
            ['bureau.agents.definitions.list', {}],
            ['bureau.health.attention', {}],
            ...['helper', 'lead', 'top'].flatMap((id) => [
              ['bureau.agents.models', { agentName: id }],
              ['bureau.agents.definitions.get', { id }],
              ['bureau.agents.definitions.revisions', { id }],
              ['bureau.agents.versions.list', { id }],
              ['bureau.agents.references', { agentName: id }],
              ['bureau.agents.overrides.get', { id }],
            ]),
          ].map(async ([method, input]) => [
            method,
            input,
            await callAs(handler, method as string, input),
          ]),
        ),
      );

    // The Worker's owner saved the helper as it is, and neither agent above it.
    await agents.refresh();
    const helper = await agents.detail('helper');
    await agents.update(
      'helper',
      {
        name: 'Helper',
        model: 'worker/openai/gpt-5',
        worker: { installation, billing: 'plan' },
        a2a: true,
        instructions: 'Work.\n',
      },
      { savedBy: 'worker-owner', expectedHash: helper!.definitionHash!, expectedReferences: [] },
    );
    await judged('worker-not-paired');
    const unpaired = await answers();
    expect(stateOf('lead')).toBe('invalid');
    const [deployment, listed, catalog] = unpaired.map(([, , answer]) => JSON.stringify(answer));
    for (const answer of [deployment, listed]) {
      expect(answer).toContain('other');
      expect(answer).not.toContain('helper');
      expect(answer).not.toContain('"lead"');
    }
    expect(catalog).toContain('"users":["other"]');

    for (const [next, words, ofHelper, above] of [
      [undefined, true, 'ready', 'ready'],
      ['worker-choice-not-offered', true, 'invalid', 'invalid'],
      [undefined, false, 'invalid', 'invalid'],
      // Only the files above the helper wait for a save, which is for the Worker's owner to know.
      [undefined, 'its-owners', 'ready', 'invalid'],
    ] as const) {
      await judged(next, words);
      expect(['helper', 'lead', 'top'].map(stateOf)).toEqual([ofHelper, above, above]);
      expect(await answers()).toEqual(unpaired);
    }
  });
});
