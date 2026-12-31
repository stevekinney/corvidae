/**
 * The half of an agent file that names a paired Worker (COR-3670): the model
 * `worker/<connection>/<model>` and the `worker` key beside it.
 *
 * ```yaml
 * model: worker/openai/gpt-5
 * worker:
 *   installation: 742839c3-c8cf-4b11-b747-0c8f85e8751f
 *   billing: api-key
 * ```
 *
 * Neither means anything without the other, so a file that has only one is `invalid`. This module
 * is pure: it reads no Worker. Whether the Worker a file names can be used is the host's answer
 * ({@link WorkerFileAgents}).
 *
 * @module agent-file-worker
 */

import type { BackendDescriptor, GenerateFunction } from '@lostgradient/operative';
import { z } from 'zod';

/** The provider half of a Worker's model. No provider plugin may take the name. */
export const WORKER_PROVIDER = 'worker';

/** Who pays for an agent on a Worker: an API key on that computer, or its account's plan. */
type AgentWorkerBilling = 'api-key' | 'plan';

/** An agent file's `worker`: which paired Worker, and the payer it was saved with. */
export interface AgentFileWorker {
  /** The installation id the Worker was paired under. A name is never used, because two can share one. */
  readonly installation: string;
  /** A run never uses another payer: a Worker that no longer offers this one can't run the agent. */
  readonly billing: AgentWorkerBilling;
}

/** The strict shape of an agent file's `worker` key. */
export const agentFileWorkerSchema = z.strictObject({
  installation: z.string().min(1),
  billing: z.enum(['api-key', 'plan']),
});

/** Everything an agent file says about where it runs. */
export interface AgentWorkerChoice {
  readonly installationId: string;
  /** The connection's id on that Worker. */
  readonly connection: string;
  readonly billing: AgentWorkerBilling;
  readonly model: string;
}

/** Why a Worker can't be used. A caller who didn't pair the Worker is only told the first. */
export type WorkerStanding = 'worker-not-paired' | 'worker-choice-not-offered';

/** What a refused write or start names. */
export type AgentWorkerErrorCode = WorkerStanding | 'worker-setting-not-supported';

/** What a person reads for each {@link WorkerStanding}. Neither names the Worker or its owner. */
export const WORKER_STANDING_MESSAGES: Readonly<Record<WorkerStanding, string>> = {
  'worker-not-paired': "This Worker isn't paired.",
  'worker-choice-not-offered': "This Worker doesn't offer that model on that connection.",
};

/**
 * What a person reads for a file whose Worker may not run its words: on a host with several people
 * a Worker runs only what the person who paired it saved, so nobody spends another person's money.
 * It has no code of its own: a save is what puts it right, so no write is refused for it.
 */
const WORKER_FILE_UNSAVED_MESSAGE =
  'This host has several people, so this file has to be saved in Interborough by the person who paired the Worker.';

/** Why a run that somebody else shaped is refused: to whoever started it there is no such Worker. */
export const WORKER_REFUSES_WORK_MESSAGE = WORKER_STANDING_MESSAGES['worker-not-paired'];

/** The host's paired Workers, as the agent file catalog asks for them. */
export interface WorkerFileAgents {
  /**
   * Rises whenever an answer of {@link WorkerFileAgents.standing} may have changed. The catalog
   * reads it at each `refresh`.
   */
  revision(): number;
  /**
   * Why nobody can run `choice` now, or `undefined` when its owner can. A Worker that is paired but
   * away, or that never connected, answers `undefined`: a run waits for it.
   */
  standing(choice: AgentWorkerChoice): WorkerStanding | undefined;
  /**
   * Whether the Worker of `choice` may run a file that `author` saved as it is now, `undefined` for
   * one that nobody did: it was written or edited by hand, or a plugin ships it.
   */
  runsWordsOf(choice: AgentWorkerChoice, author: string | undefined): boolean;
  /**
   * Whether a Worker runs only what the person who paired it saved, as on a host with several people.
   * {@link WorkerFileAgents.runsWordsOf} says no to somebody only where this says yes.
   */
  onlyOwnersWords(): boolean;
  /**
   * Whether the Worker of `choice` may answer a run of `owner`'s that `shapedBy` set off or
   * changed, `undefined` when they aren't all known. A start it says no to never becomes a run.
   */
  answersFor(
    choice: AgentWorkerChoice,
    owner: string | undefined,
    shapedBy: readonly string[] | undefined,
  ): boolean;
  /** The one model call of an agent on `choice`. It decides again, at each step, who may use it. */
  generate(choice: AgentWorkerChoice): GenerateFunction;
}

/** The parts of a definition that say where it runs. */
interface WorkerFields {
  readonly model: string;
  readonly worker?: AgentFileWorker | null | undefined;
}

/** Whether `model` is written for a Worker, well formed or not. */
export function isWorkerModel(model: string): boolean {
  return model.startsWith(`${WORKER_PROVIDER}/`);
}

/** `worker/<connection>/<model>` apart. Everything after the second slash is the model. */
function partsOf(
  model: string,
): { readonly connection: string; readonly model: string } | undefined {
  if (!isWorkerModel(model)) return undefined;
  const rest = model.slice(WORKER_PROVIDER.length + 1);
  const slash = rest.indexOf('/');
  if (slash <= 0 || slash === rest.length - 1) return undefined;
  return { connection: rest.slice(0, slash), model: rest.slice(slash + 1) };
}

/** What is wrong between `model` and `worker`, at the key it is wrong at. */
export function workerShapeIssues(
  fields: WorkerFields,
): readonly { readonly path: 'model' | 'worker'; readonly message: string }[] {
  if (!isWorkerModel(fields.model)) {
    return fields.worker == null
      ? []
      : [{ path: 'worker', message: 'Only a model written worker/<connection>/<model> has it.' }];
  }
  const issues: { path: 'model' | 'worker'; message: string }[] = [];
  if (partsOf(fields.model) === undefined) {
    issues.push({ path: 'model', message: 'must be written worker/<connection>/<model>' });
  }
  if (fields.worker == null) {
    issues.push({
      path: 'worker',
      message: 'A worker/ model needs it, with the `installation` and the `billing` it runs on.',
    });
  }
  return issues;
}

/** {@link workerShapeIssues} as a schema's own refusals. */
export function checkWorkerShape(fields: WorkerFields, context: z.RefinementCtx): void {
  for (const { path, message } of workerShapeIssues(fields)) {
    context.addIssue({ code: 'custom', path: [path], message });
  }
}

/** The Worker a definition runs on, or `undefined` for one that names none or names it wrongly. */
export function workerChoiceOf(fields: WorkerFields): AgentWorkerChoice | undefined {
  const parts = partsOf(fields.model);
  if (parts === undefined || fields.worker == null) return undefined;
  return {
    installationId: fields.worker.installation,
    connection: parts.connection,
    billing: fields.worker.billing,
    model: parts.model,
  };
}

/**
 * `choice` as a row a host may withhold from a caller (`HiddenModel`). Unlike a catalog row it says
 * which Worker it is, because who may read it depends on who paired that Worker.
 */
export function workerRowOf(choice: AgentWorkerChoice) {
  return {
    provider: WORKER_PROVIDER,
    model: `${choice.connection}/${choice.model}`,
    worker: { installation: choice.installationId, billing: choice.billing },
  };
}

const TAKES_NOTHING = { input: false, output: false, sourceForms: [] };
const NEVER_CHANGED = new Date(0).toISOString();

/**
 * What an agent on `choice` can do, as the catalog row it would have. It's in no catalog. A Worker
 * says neither its model's price nor its context window, so the row has no price and a window of 0,
 * which every reader takes as unknown.
 */
export function workerDescriptorOf(choice: AgentWorkerChoice): BackendDescriptor {
  const { provider, model } = workerRowOf(choice);
  return {
    provider,
    endpoint: WORKER_PROVIDER,
    model,
    aliases: [],
    lifecycle: 'stable',
    modalities: {
      text: { input: true, output: true, sourceForms: [] },
      image: TAKES_NOTHING,
      audio: TAKES_NOTHING,
      video: TAKES_NOTHING,
      document: TAKES_NOTHING,
      file: TAKES_NOTHING,
    },
    mimeFamilies: [],
    mediaLimits: [],
    mediaCounts: [],
    providerFetchesRemoteUrls: false,
    contextWindowTokens: 0,
    maxOutputTokens: 0,
    streaming: false,
    tools: false,
    parallelTools: false,
    structuredOutput: false,
    parameterCompatibility: [],
    caching: false,
    batchInference: false,
    explicitThinkingRequest: false,
    serverSideTokenCounting: false,
    effort: { portable: [], nativeMapping: 'unsupported', degradesTo: {} },
    availability: 'unknown',
    health: 'unknown',
    source: 'operator-override',
    freshness: NEVER_CHANGED,
  };
}

/** The key of the file each standing is about, which is how a page tells the three apart. */
const STANDING_PATHS: Readonly<Record<WorkerStanding | 'unsaved', string>> = {
  'worker-not-paired': 'worker.installation',
  'worker-choice-not-offered': 'model',
  unsaved: 'worker',
};

/** What a listing carries for a Worker that can't be used, or can't run the file as it is. */
export function workerStandingProblem(standing: WorkerStanding | 'unsaved') {
  const message =
    standing === 'unsaved' ? WORKER_FILE_UNSAVED_MESSAGE : WORKER_STANDING_MESSAGES[standing];
  return {
    code: 'needs-setup' as const,
    message,
    issues: [{ path: STANDING_PATHS[standing], message }],
  };
}

/**
 * What a listing carries for an agent whose own file is what the Worker of a helper waits for. It is
 * about the helpers, so it is told again for whoever may not know their Worker, and about `worker`,
 * because a save of this file is what puts it right.
 */
export function workerHelpersProblem(
  helpers: readonly { readonly name: string; readonly index: number }[],
) {
  const reason =
    "This host has several people, so this file has to be saved in Interborough by the person who paired the helper's Worker.";
  const issues = helpers.map(({ name, index }) => ({
    path: `children.${index}`,
    message: `The helper "${name}" can't run for this agent now: ${reason}`,
    reference: name,
  }));
  return {
    code: 'needs-setup' as const,
    message: issues.map(({ message }) => message).join(' '),
    issues: [...issues, { path: STANDING_PATHS.unsaved, message: reason }],
  };
}

/** Whether `problem` is that a file has to be saved by whoever paired a Worker. */
export function isUnsavedProblem(problem: {
  readonly issues?: readonly { readonly path: string }[] | undefined;
}): boolean {
  return problem.issues?.some(({ path }) => path === STANDING_PATHS.unsaved) === true;
}

/** Whether two definitions run on the same Worker, connection, model and payer. */
export function sameWorkerChoice(left: WorkerFields, right: WorkerFields): boolean {
  return (
    left.model === right.model &&
    left.worker?.installation === right.worker?.installation &&
    left.worker?.billing === right.worker?.billing
  );
}

/** The settings of a definition that a Worker can't honor yet. */
interface WorkerSettings extends WorkerFields {
  readonly codex?: unknown;
  readonly models?: readonly string[] | null | undefined;
  readonly effort?: unknown;
  readonly tools?: readonly string[] | undefined;
  readonly skills?: readonly string[] | null | undefined;
  readonly children?: readonly string[] | null | undefined;
  readonly compaction?: { readonly enabled: boolean } | null | undefined;
  readonly limits?: { readonly cost?: unknown } | null | undefined;
}

const textOnly = (key: string) => `A Worker can only answer with text for now. Remove \`${key}\`.`;

/**
 * Every setting of `definition` that an agent on a Worker can't have, at its own key. Empty for an
 * agent that names no Worker. Running without the setting would be a different agent from the one
 * the file describes, so the file stays readable and never starts.
 */
export function unsupportedWorkerSettings(
  definition: WorkerSettings,
): readonly { readonly path: string; readonly message: string }[] {
  if (!isWorkerModel(definition.model)) return [];
  const issues: { path: string; message: string }[] = [];
  for (const key of ['tools', 'skills', 'children'] as const) {
    if ((definition[key]?.length ?? 0) > 0) issues.push({ path: key, message: textOnly(key) });
  }
  if (definition.effort != null) {
    issues.push({
      path: 'effort',
      message: "A Worker can't set an effort for now. Remove `effort`.",
    });
  }
  if (definition.models != null) {
    issues.push({
      path: 'models',
      message: 'An agent on a Worker uses one model. Remove `models`.',
    });
  }
  if (definition.compaction?.enabled === true) {
    issues.push({
      path: 'compaction',
      message: 'Compaction would use a model on Interborough. Turn it off to keep this Worker.',
    });
  }
  if (definition.limits?.cost != null) {
    issues.push({
      path: 'limits.cost',
      message: "A Worker's cost isn't known. Remove `limits.cost`.",
    });
  }
  if (definition.codex != null) {
    issues.push({ path: 'codex', message: "A Worker can't run Codex for now. Remove `codex`." });
  }
  return issues;
}
