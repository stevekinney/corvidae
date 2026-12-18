import assert from 'node:assert/strict';

import { createBureau, type AgentExecutionReference } from '@lostgradient/bureau';
import {
  createTemporalBureauExecution,
  createTemporalSessionActivities,
} from '@lostgradient/bureau/temporal';
import type {
  GenerateFunction,
  GuardrailAdditions,
  GuardrailsOptions,
  ToolCallValidator,
} from '@lostgradient/operative';
import { ActivityFailure, ApplicationFailure, WorkflowFailedError } from '@temporalio/client';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { DefaultLogger, Runtime, Worker } from '@temporalio/worker';
import { createTool, createToolbox } from 'armorer';
import { z } from 'zod';

const workflowsPath = process.argv[2];
assert(workflowsPath);
Runtime.install({ logger: new DefaultLogger('ERROR') });
const environment = await TestWorkflowEnvironment.createLocal();
const taskQueue = 'corvidae-bureau-guardrails';
const scope = 'corvidae-guardrails';
const principal = 'operator';
const revision = 'guardrails-r1';
const effects: string[] = [];

/** Refuses every call whose `value` argument is `refused`, naming itself. */
function refusing(name: string, refused?: string): ToolCallValidator {
  return {
    name,
    action: 'block',
    validate: async (call) => {
      const value = (call.arguments as { value?: unknown } | undefined)?.value;
      return {
        valid: refused !== undefined && value !== refused,
        category: 'fixture',
        confidence: 1,
      };
    },
  };
}

/** Asks for the planned `store_fixture` calls on each session step, then answers with text. */
function scripted(plan: readonly (readonly string[])[]): GenerateFunction {
  return async ({ step }) => {
    const values = plan[step] ?? [];
    if (values.length === 0) return { content: `Finished on step ${step}.`, toolCalls: [] };
    return {
      content: '',
      toolCalls: values.map((value) => ({ name: 'store_fixture', arguments: { value } })),
    };
  };
}

interface FixtureAgent {
  readonly plan: readonly (readonly string[])[];
  readonly guardrails?: GuardrailsOptions | false;
  readonly additionalGuardrails?: GuardrailAdditions;
}

const agents: Readonly<Record<string, FixtureAgent>> = {
  // AC1: the revision's own tool-call guardrail refuses its call.
  blocked: { plan: [['blocked']], guardrails: { tools: { validators: [refusing('no-store')] } } },
  // AC3, AC4: no declaration, so the Worker's policy governs it.
  open: { plan: [['open', 'refuse-by-policy']] },
  // AC4: its own declaration takes precedence over the Worker's policy.
  declared: {
    plan: [['refuse-by-policy']],
    guardrails: { tools: { validators: [refusing('declared-only', 'declared-refusal')] } },
  },
  // AC4: additions run beside the inherited policy, as on Weft.
  added: {
    plan: [['refuse-by-policy', 'refuse-by-addition', 'added']],
    additionalGuardrails: {
      toolValidators: [refusing('added-check', 'refuse-by-addition')],
    },
  },
  // AC5: a validator whose action is not one Operative knows cannot be built.
  broken: {
    plan: [['broken']],
    guardrails: {
      tools: { validators: [{ ...refusing('broken-check'), action: 'explode' as 'block' }] },
    },
  },
  // AC8: a flagged tool result taints the session in step one, and the escalated validator that
  // taint turns on refuses the call of step two.
  tainting: {
    plan: [['poisoned'], ['after-taint']],
    guardrails: {
      input: {
        action: 'warn',
        detectors: [
          {
            name: 'poison-detector',
            detect: async (text) => ({
              triggered: text.includes('poisoned'),
              confidence: 1,
              category: 'fixture-poison',
            }),
          },
        ],
      },
      taint: { escalatedToolValidators: [refusing('quarantine')] },
    },
  },
};

function hasOwnAgent(name: string): FixtureAgent | undefined {
  return Object.hasOwn(agents, name) ? agents[name] : undefined;
}

function handle(reference: AgentExecutionReference) {
  const [workflowId, runId] = reference.run.id.split('@');
  assert(workflowId && runId);
  return environment.client.workflow.getHandle(workflowId, runId, { followRuns: false });
}

const execution = createTemporalBureauExecution({
  client: environment.client,
  taskQueue,
  resolveAgent: (name) =>
    hasOwnAgent(name) === undefined ? undefined : { revision, maximumSteps: 3 },
});

try {
  const worker = await Worker.create({
    taskQueue,
    connection: environment.nativeConnection,
    workflowsPath,
    activities: createTemporalSessionActivities({
      // The Worker's policy, for agents that declare none of their own.
      guardrails: { tools: { validators: [refusing('worker-policy', 'refuse-by-policy')] } },
      resolveAgent(request) {
        const agent = hasOwnAgent(request.agentName);
        if (agent === undefined || request.revision !== revision) return undefined;
        const store = createTool({
          name: 'store_fixture',
          description: 'Record the fixture value in the test effect log.',
          input: z.object({ value: z.string() }),
          execute: async ({ value }) => {
            effects.push(value);
            return `stored:${value}`;
          },
        });
        return {
          toolbox: createToolbox([store]),
          generate: scripted(agent.plan),
          ...(agent.guardrails === undefined ? {} : { guardrails: agent.guardrails }),
          ...(agent.additionalGuardrails === undefined
            ? {}
            : { additionalGuardrails: agent.additionalGuardrails }),
        };
      },
    }),
  });
  const replayable = await worker.runUntil(async () => {
    const bureau = await createBureau({ id: scope, execution });
    try {
      assert.equal(bureau.execution.capabilities.guardrails, 'supported');
      const run = async (agentName: string) => {
        const started = await bureau.execution.start({
          principal,
          agentName,
          commandId: agentName,
          input: `Start the ${agentName} session.`,
        });
        assert.equal(started.status, 'admitted');
        return started.reference;
      };
      const results = async (reference: AgentExecutionReference) => {
        await handle(reference).result();
        const reading = await bureau.execution.result(reference, principal);
        assert.equal(reading.status, 'completed');
        return reading.result.steps.map((step) =>
          step.results.map(({ toolName, outcome, error, content }) => ({
            toolName,
            outcome,
            code: error?.code,
            content,
          })),
        );
      };
      const refused = (guardrail: string) => ({
        toolName: 'store_fixture',
        outcome: 'error',
        code: 'GUARDRAIL_BLOCKED',
        content: `Tool call blocked by guardrail "${guardrail}".`,
      });
      const stored = (value: string) => ({
        toolName: 'store_fixture',
        outcome: 'success',
        code: undefined,
        content: `stored:${value}`,
      });

      const [blocked, open, declared, added, tainting] = await Promise.all(
        ['blocked', 'open', 'declared', 'added', 'tainting'].map(run),
      );
      assert(blocked && open && declared && added && tainting);
      // AC1: the call is refused before it runs and the committed step holds its refusal.
      assert.deepEqual(await results(blocked), [[refused('no-store')], []]);
      // AC3: another revision's guardrail never reaches this session; AC4: the Worker's policy does.
      assert.deepEqual(await results(open), [[stored('open'), refused('worker-policy')], []]);
      // AC4: the agent's own declaration answers first, so the Worker's policy does not apply.
      assert.deepEqual(await results(declared), [[stored('refuse-by-policy')], []]);
      assert.deepEqual(await results(added), [
        [refused('worker-policy'), refused('added-check'), stored('added')],
        [],
      ]);
      // AC8: the taint step one raised is in force in step two.
      assert.deepEqual(await results(tainting), [
        [stored('poisoned')],
        [refused('quarantine')],
        [],
      ]);

      // AC5: guardrails that cannot be built fail the step by name, before any tool runs.
      const broken = await run('broken');
      await assert.rejects(handle(broken).result(), (error: unknown) => {
        assert(error instanceof WorkflowFailedError);
        assert(error.cause instanceof ActivityFailure);
        const failure = error.cause.cause;
        assert(failure instanceof ApplicationFailure);
        assert.equal(failure.type, 'BUREAU_GUARDRAILS_UNAVAILABLE');
        assert.equal(failure.nonRetryable, true);
        return true;
      });
      const history = await handle(tainting).fetchHistory();
      return { history, workflowId: handle(tainting).workflowId };
    } finally {
      await bureau.dispose();
    }
  });
  // A Run that carried its taint replays on the same Workflow code.
  await Worker.runReplayHistory({ workflowsPath }, replayable.history, replayable.workflowId);
  assert.deepEqual(effects.toSorted(), ['added', 'open', 'poisoned', 'refuse-by-policy']);
  process.stdout.write('Bureau Temporal guardrails verified.\n');
} finally {
  await environment.teardown();
}
