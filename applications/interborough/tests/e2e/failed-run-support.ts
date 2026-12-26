/**
 * Tells a failed run of a workflow file another way than the sample world does: a step tried many
 * times, a later step failing, more steps than the list shows at once. The run's page reads its
 * steps, its history, why it failed, when it ended and its version's steps in separate calls, so a
 * spec that changed one of them drew a page that disagreed with itself ("failed after 11 tries"
 * over "Tries 1"). Every answer here is made from the one timeline.
 */
import type { WorkflowTimelineEntry } from '@lostgradient/weft';
import type { Page } from '@playwright/test';

import type { RunFailureExplanation } from '~/src/lib/bureau-tasks.ts';
import type {
  SavedWorkflowVersion,
  WorkflowRunHistory,
  WorkflowRunHistoryEvent,
} from '~/src/lib/workflow-files.ts';
import { isBureauCall } from './bureau-answer-support.ts';
import { E2E_SHOWCASE_URL } from './e2e-constants.ts';

/** One step of a workflow's file, as its version keeps it. */
export type FileStep = SavedWorkflowVersion['steps'][number];

/** What an agent step asks its agent. */
function messageOf(step: FileStep | undefined): string {
  const input: unknown = step?.['input'];
  const message: unknown =
    typeof input === 'object' && input !== null && 'message' in input ? input.message : undefined;
  if (typeof message !== 'string') throw new Error('The step asks no agent anything.');
  return message;
}

/** `entry`, an entry of a step of `from`, told as step `at` of `steps`: what it asked goes with it. */
export function asStep(
  entry: WorkflowTimelineEntry,
  at: number,
  from: readonly FileStep[],
  steps: readonly FileStep[] = from,
): WorkflowTimelineEntry {
  const asked = messageOf(from[entry.documentStep ?? -1]);
  if (!entry.inputSummary.includes(asked)) throw new Error('The entry does not say what it asked.');
  return {
    ...entry,
    documentStep: at,
    inputSummary: entry.inputSummary.replace(asked, messageOf(steps[at])),
  };
}

/** The run as a spec wants it told. */
export type ToldRun = {
  /** What the engine did, in order. Its last failed entry is where the run failed. */
  readonly entries: readonly WorkflowTimelineEntry[];
  /** The steps of the version it ran, when they are not the seeded four. */
  readonly steps?: readonly FileStep[];
};

type Call = { method?: string; params?: { workflowId?: string; runId?: string; id?: string } };

/** The try a run failed at: the last one that failed. */
function failureOf(entries: readonly WorkflowTimelineEntry[]) {
  const failed = entries.findLast((entry) => entry.status === 'failed');
  if (failed?.documentStep === undefined) throw new Error('The run has no failed step.');
  return { ...failed, documentStep: failed.documentStep };
}

/** The history of the run `entries` tell: one start per step, then its end. */
export function historyOf(
  entries: readonly WorkflowTimelineEntry[],
  seeded: WorkflowRunHistory,
): WorkflowRunHistory {
  const started = new Set<number>();
  const events: WorkflowRunHistoryEvent[] = seeded.events.filter(
    (event) => event.step === null && !event.type.endsWith(':run-terminal'),
  );
  for (const { documentStep, timestamp } of entries) {
    if (documentStep === undefined || started.has(documentStep)) continue;
    started.add(documentStep);
    for (const type of ['step-started', 'activity-started']) {
      const like = seeded.events.find((event) => event.type === `file-workflow:${type}`);
      if (like === undefined) throw new Error(`The seeded history has no ${type} event.`);
      events.push({
        ...like,
        step: String(documentStep),
        timestamp: new Date(timestamp).toISOString(),
      });
    }
  }
  const { timestamp, duration = 0 } = failureOf(entries);
  const ended = new Date(timestamp + duration).toISOString();
  const terminal = seeded.events.filter((event) => event.type.endsWith(':run-terminal'));
  return { ...seeded, events: [...events, ...terminal.map((e) => ({ ...e, timestamp: ended }))] };
}

/** Why the run `entries` tell failed: the seeded reason, at the step it failed at and after its tries. */
export function explanationOf(
  entries: readonly WorkflowTimelineEntry[],
  steps: readonly FileStep[],
  seeded: RunFailureExplanation,
): RunFailureExplanation {
  const { documentStep, stepIndex } = failureOf(entries);
  const title: unknown = steps[documentStep]?.['title'];
  if (typeof title !== 'string' || seeded.step === null || seeded.step.name === null) {
    throw new Error('The failed step has no title to tell the failure by.');
  }
  return {
    ...seeded,
    summary: seeded.summary.replace(seeded.step.name, title),
    step: { ...seeded.step, index: stepIndex ?? seeded.step.index, name: title },
    tries: entries.filter(
      (entry) => entry.documentStep === documentStep && entry.operationType === 'activity',
    ).length,
  };
}

/** Answers every read of the failed `run` of `workflow` with the run `tell` makes of the seeded one. */
export async function tellFailedRun(
  page: Page,
  { run, workflow }: { readonly run: string; readonly workflow: string },
  tell: (entries: readonly WorkflowTimelineEntry[], steps: readonly FileStep[]) => ToldRun,
): Promise<void> {
  // The host's own answers, read once each, from which every changed one is made.
  const ask = async <Result>(method: string, params: Record<string, unknown>): Promise<Result> => {
    const response = await page.request.post(`${E2E_SHOWCASE_URL}/jsonrpc`, {
      data: { jsonrpc: '2.0', id: method, method, params },
    });
    const { result } = (await response.json()) as { result?: Result };
    if (result === undefined) throw new Error(`${method} did not answer.`);
    return result;
  };
  const seeded = await ask<WorkflowTimelineEntry[]>('weft.workflows.timeline.get', {
    workflowId: run,
  });
  const state = await ask<{ versionTuple?: { workflowVersion?: string } }>('weft.workflows.get', {
    workflowId: run,
  });
  const ran = state.versionTuple?.workflowVersion;
  const { revisions } = await ask<{ revisions: SavedWorkflowVersion[] }>(
    'bureau.workflows.history',
    { id: workflow },
  );
  const saved = revisions.find((revision) => revision.workflowVersion === ran);
  if (saved === undefined) throw new Error('No saved version is the one the run ran.');

  const told = tell(seeded, saved.steps);
  const steps = told.steps ?? saved.steps;
  const { timestamp, duration = 0 } = failureOf(told.entries);
  const answers: Record<string, (result: never) => unknown> = {
    'weft.workflows.timeline.get': () => told.entries,
    'weft.workflows.get': (result: object) => ({ ...result, updatedAt: timestamp + duration }),
    'bureau.workflows.runs.history': (result: WorkflowRunHistory) =>
      historyOf(told.entries, result),
    'bureau.tasks.explain': (result: RunFailureExplanation) =>
      explanationOf(told.entries, steps, result),
    'bureau.workflows.history': (result: { revisions: SavedWorkflowVersion[] }) => ({
      ...result,
      revisions: result.revisions.map((revision) =>
        revision.workflowVersion === ran ? { ...revision, steps } : revision,
      ),
    }),
  };
  await page.route(isBureauCall, async (route) => {
    const { method = '', params } = (route.request().postDataJSON() ?? {}) as Call;
    const answer = Object.hasOwn(answers, method) ? answers[method] : undefined;
    const about = params?.workflowId ?? params?.runId ?? params?.id;
    if (answer === undefined || (about !== run && about !== workflow)) {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const reply = (await response.json()) as { result: never };
    await route.fulfill({ response, json: { ...reply, result: answer(reply.result) } });
  });
}
