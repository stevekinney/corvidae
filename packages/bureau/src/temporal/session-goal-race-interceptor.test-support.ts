/**
 * A Workflow interceptor for the goals scenario (COR-3187 correction 1): it holds the start of the
 * `racer` agent's goal attempt until its controller has taken the goal's cancel, and then starts
 * the attempt where that cancel cannot reach the start. That is the interleaving Temporal produced
 * under load, made certain: a cancel that lands after the attempt's start command and before the
 * attempt has started asks Temporal to cancel an attempt that does not exist yet, which fails, and
 * the start then succeeds. Every other start, and every other Workflow, runs as it would without it.
 * It issues no command of its own, so a history it recorded replays with it.
 */
import {
  CancellationScope,
  condition,
  type WorkflowInterceptorsFactory,
} from '@temporalio/workflow';

/** The agent whose attempt's start this holds, and the Update that releases it. */
const RACER = 'racer';
const GOAL_CANCEL_UPDATE = 'bureau/goal/cancel';

export const interceptors: WorkflowInterceptorsFactory = () => {
  // Per Workflow: the factory runs once for each Workflow it intercepts.
  let cancelTaken = false;
  return {
    inbound: [
      {
        async handleUpdate(input, next) {
          if (input.name === GOAL_CANCEL_UPDATE) cancelTaken = true;
          return next(input);
        },
      },
    ],
    outbound: [
      {
        async startChildWorkflowExecution(input, next) {
          const start = input.options.args?.[0] as { readonly agentName?: unknown } | undefined;
          if (input.workflowType !== 'bureauGoalAttemptSession' || start?.agentName !== RACER) {
            return next(input);
          }
          return CancellationScope.nonCancellable(async () => {
            await condition(() => cancelTaken);
            return next(input);
          });
        },
      },
    ],
  };
};
