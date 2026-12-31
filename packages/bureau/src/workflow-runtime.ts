import { captureRunWorkspaceAuthority, validateRunWorkspaceAuthority } from './run-authority.ts';
import { storedScheduleInput, workflowScheduleBinding } from './workflow-schedule.ts';
import type { WorkspaceRuntimeAuthority } from './http/workspace-principal.ts';
/**
 * What a Bureau does with a directory of workflow files (COR-1527): load them, register them with
 * the engine as workflow types, keep the engine and the schedules matching the files, and answer
 * for the revisions and runs. It is the object behind `Bureau.workflows`, and the operations of
 * `bureau.workflows.*` are thin wrappers over it, so COR-1528 and COR-1529 call the same methods
 * in-process.
 *
 * ## Startup
 *
 * {@link WorkflowRuntime.start} runs before the engine recovers, in this order: scan the
 * directory; ask the engine which `workflowVersion`s still have an instance in flight (it can
 * answer before anything is registered or recovered); register every ready file's document as
 * `active` and, for each in-flight version that is no longer the file's, the stored snapshot as
 * `retained`; put every schedule back to match the files. Snapshots are written before the
 * registration they back.
 *
 * ## Afterwards
 *
 * Every change to the directory runs the same registration and schedule steps, one at a time. A
 * registered revision stays registered in this process, so an instance on an older revision keeps
 * running when the file changes; after a restart it is the snapshot that brings it back.
 *
 * @module workflow-runtime
 */

import type { RuntimeServices } from '@lostgradient/lifecycle';
import { isRunEngineWorkflowType } from '@lostgradient/operative/run-engine-workflow-types';
import {
  type ConditionalTextValueStore,
  MemoryStorage,
  type Storage,
  textValueStore,
} from '@lostgradient/storage';
import {
  buildWorkflowDocumentManifest,
  checkWorkflowCompatibility,
  definitionSchemaToJsonSchema,
  type DocumentWorkflowHost,
  encode,
  type Engine,
  type RegisteredWorkflowDocument,
  type RetryFailedWorkflowResult,
  WorkflowDocumentValidationError,
  WorkflowRevisionUnavailableError,
  type WorkflowCompatibilityVerdict,
  type WorkflowDocument,
  type WorkflowState,
  type WorkflowSummary,
  type WorkflowEvent,
  type WorkflowStatus,
  type WorkflowServicesResolverInfo,
} from '@lostgradient/weft';
import { sha256HexSync } from '@lostgradient/cryptography';
import type {
  PluginTrigger,
  PluginTriggerContext,
  PluginTriggerOutcome,
} from '@lostgradient/interborough-plugin';
import type { VersionedCatalogEntry } from './versioned-catalog';
import { z } from 'zod';

import { auditTrailWorkflowOwnerId } from './audit-trail';
import type { Contribution, RunContributorStore } from './run-contributors';
import { nearerToAKey, type RunStarter, starterOfWriter } from './run-starter';
import {
  createWorkflowFileStarters,
  filesDoTheSame,
  type WorkflowFileStarter,
  type WorkflowFileStarters,
} from './workflow-file-starter';
import { runStarterTag, startOfRun } from './workflow-run-start';
import {
  taskOriginTag,
  type TaskOrigin,
  type TaskPersonSurface,
  type TriggerTaskOrigin,
} from './task-origin';
import { ownerOrLocal } from './owner-of-record';
import type { DefinitionChange, DefinitionScannerHealth } from './definition-scanner';
import type { WorkflowSource } from './sources/definition-source';
import {
  parseWorkflowFile,
  serializeWorkflowFile,
  triggerHasUnrecognizedKeys,
  workflowFileStepsInCanonicalOrder,
  type WorkflowFileDefinition,
  WorkflowFileError,
  type WorkflowFileStep,
} from './workflow-file';
import {
  createWorkflowRetryReceipts,
  type WorkflowRetryReceipts,
  type WorkflowRetryRequest,
} from './workflow-retry-receipts';
import {
  canonicalStepCount,
  failedStepIndexOf,
  isRetryableStep,
  type WorkflowRetryOptions,
  type WorkflowRetryRefusal,
  WorkflowRetryRefusedError,
  type WorkflowRetryResult,
} from './workflow-run-retry';
import {
  createWorkflowRevisionLedger,
  planWorkflowRevision,
  revisionContentOf,
  type WorkflowRevisionContent,
  type WorkflowRevisionAttribution,
  type WorkflowRevisionLedger,
  type WorkflowRevisionPlan,
  type WorkflowRevisionRecord,
} from './workflow-revision-ledger';
import {
  createWorkflowFileCatalog,
  type ReadyWorkflowFile,
  type WorkflowFileCatalog,
  type WorkflowFileWriteResult,
  type WorkflowListing,
  type WorkflowWriteObserver,
} from './workflow-file-catalog';
import type { ScheduleHookOrigins } from './hooks/schedule-hook-origins';
import type { WorkflowRevisionSteps } from './workflow-review-waits';
import { createWorkflowScheduleHolds, type WorkflowScheduleHolds } from './workflow-schedule-holds';
import { toWeftDocument, validateBureauWorkflowDocument } from './workflow-document-handlers';
import {
  bureauNameOf,
  isMappedWeftName,
  isNamespacedIdentifier,
  weftNameOf,
} from './namespaced-identifier';
import { NO_WORKFLOW_CONTRIBUTIONS, type WorkflowContributions } from './workflow-contributions';
import {
  createWorkflowTriggerSupervisor,
  type DesiredTrigger,
  type ListenerStatus,
  type TriggerEventRecord,
  type TriggerFireRequest,
  triggerFiredRecord,
  triggerRefusalCode,
  triggerRefusedRecord,
} from './workflow-trigger-supervisor';
import { createTriggerStorage, sweepTriggerState } from './workflow-trigger-state';
import { createWorkflowTriggerLease } from './workflow-trigger-lease';
import type { ProcessLease } from './process-lease';
import { formatVersionedId } from './versioned-catalog';
import {
  acceptContributedTriggers,
  bridgeEngineActivities,
  registerBureauWorkflowDocuments,
  withReviewRejection,
  workflowCatalogOf,
  type WorkflowCatalog,
  type ScheduleOverlapPolicy,
} from './workflow-host';
import {
  DEFAULT_WORKFLOW_SCHEDULE_TIME_ZONE,
  type DesiredWorkflowSchedule,
  parseWorkflowScheduleId,
  reconcileWorkflowSchedules,
  workflowScheduleMatches,
  workflowScheduleOwnerOf,
} from './workflow-schedule';
import {
  createDefinitionEditorStore,
  type DefinitionEditor,
  type DefinitionEditorStore,
  DEPLOYMENT_EDITOR,
  editorOfActor,
  readStoredEditor,
  type StoredDefinitionEditor,
  UNKNOWN_EDITOR,
} from './definition-editor';
import { createWorkflowEditors, workflowContentDigest } from './workflow-editor';
import {
  errorCodeOf,
  finishReasonOf,
  inputSchemaIssues,
  type WorkflowFinishReason,
  WorkflowInputInvalidError,
  type WorkflowSchemaIssue,
} from './workflow-schema';
import {
  createWorkflowSnapshotStore,
  pinnedIdOf,
  WorkflowSnapshotError,
  type WorkflowRevision,
  type WorkflowRunPinProblem,
  type WorkflowSnapshot,
  type WorkflowSnapshotStore,
} from './workflow-snapshot-store';

/** The statuses of an instance that has not finished: the runs whose revision must stay loadable. */
const IN_FLIGHT_STATUSES: readonly WorkflowStatus[] = ['pending', 'running', 'suspended'];

/** How far back a workflow's recent instances are counted: the 24 hours the list shows. */
const RECENT_RUN_WINDOW_MS = 24 * 60 * 60 * 1000;

/** The wider window a quiet workflow's newest instance is looked for in before its whole history is. */
const QUIET_RUN_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** The most runs of one workflow `runs.list` reads, so a long history cannot make one call unbounded. */
const RUNS_READ_LIMIT_PER_WORKFLOW = 1000;

/**
 * A code workflow a plugin contributed, as `bureau.workflows.list` shows it beside the files (O5):
 * an explicit `kind`, and none of a file's members (`hash`, `state`, `paused`, `trigger`).
 */
export interface CodeWorkflowListing {
  /** Always `code`: the workflow is registered by a plugin's code, not by a file. */
  readonly kind: 'code';
  /** `plugin:name`, the identifier every read and start names it by. */
  readonly id: string;
  /** The name within the plugin. */
  readonly name: string;
  /** What the list calls the workflow. */
  readonly title: string;
  /** The contributing plugin. */
  readonly plugin: string;
  /** The version a run pins: the workflow's own, else its plugin's. */
  readonly version: string;
}

/**
 * Every way `input` breaks the `inputSchema` of a plugin's code workflow (O6): Bureau checks the
 * input the start was given, never the envelope the engine starts the run with. A schema that
 * cannot be written as JSON Schema is the engine's to check, so it yields no issue here.
 */
function codeInputIssues(schema: unknown, input: unknown): readonly WorkflowSchemaIssue[] {
  let jsonSchema: Readonly<Record<string, unknown>>;
  try {
    jsonSchema = definitionSchemaToJsonSchema(
      schema as Parameters<typeof definitionSchemaToJsonSchema>[0],
    );
  } catch {
    return [];
  }
  return inputSchemaIssues(jsonSchema, input);
}

/**
 * What a file's contributed trigger is doing (COR-2165): `listening` once its `start` resolved,
 * `waiting-for-secret` while a secret its plugin declares is missing, `failed` with a `code` when
 * its `start` threw or its kind refused the configuration, and `stopped` for a paused file. A kind
 * that only defines `receive` (COR-2168) is `ready` instead of `listening`, and one whose listener
 * another Bureau sharing the store runs is `standby` (COR-2167). `since` is when the
 * state last changed and `lastFiredAt` when a fire last started a run, one of a `receive` too. It
 * is kept in memory: a restart starts it again.
 */
export type WorkflowListener = ListenerStatus;

/** What {@link BureauWorkflows.retryTrigger} answers for a workflow file that is there. */
export type WorkflowTriggerRetry =
  | {
      /** The listener was retried, or was not failed and was left as it is. */
      readonly outcome: 'retried';
      /** What the listener is doing once the attempt has settled. */
      readonly listener: WorkflowListener;
    }
  | {
      /**
       * The file is not a ready file whose trigger is a contributed kind (a built-in trigger kind,
       * an `invalid` or unreadable file). A ready file of a contributed kind with no listener
       * because its last apply failed is {@link WorkflowApplyError}, not this.
       */
      readonly outcome: 'no-listener';
    };

/** One workflow file in {@link BureauWorkflows.list}, with what its trigger is doing. */
export interface WorkflowFileListing extends WorkflowListing {
  /**
   * What the file's contributed trigger is doing, or `null` for a built-in trigger kind, a file
   * that is not `ready`, and a listener whose first start has not settled.
   */
  readonly listener: WorkflowListener | null;
}

/** One workflow in {@link BureauWorkflows.get}. */
export interface WorkflowDetail extends WorkflowFileListing {
  /** The file's text, for an editor that writes it back with `expectedHash`. */
  readonly text?: string;
  /** The parsed Weft document, when the file is ready. */
  readonly document?: WorkflowDocument;
  /** The workflow's native schedule, when it has a live one. */
  readonly schedule: {
    readonly id: string;
    readonly status: 'active' | 'paused';
    readonly nextFireAt: string | null;
  } | null;
}

/** One instance of a workflow. */
export interface WorkflowRunSummary {
  readonly id: string;
  readonly workflow: string;
  readonly workflowVersion: string;
  readonly status: WorkflowStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** What started the instance, when the runtime recorded an origin. */
  readonly origin: TaskOrigin | null;
  /** The engine's record of the schedule that fired the instance. */
  readonly schedule: { readonly id: string; readonly manual: boolean } | null;
  /** The number of steps in the revision and the step the instance reached, both from one. */
  readonly steps: { readonly total: number; readonly at: number | null } | null;
  /** The signal an unfinished instance waits for, or `null`. */
  readonly awaitingSignal: string | null;
  /** The bounded engine failure message for a failed instance, or `null`. */
  readonly failure: string | null;
}

/** One instance with what started it and how it ended. */
export interface WorkflowRunDetail extends WorkflowRunSummary {
  /** What started the instance: a schedule's trigger. */
  readonly trigger: unknown;
  readonly result?: unknown;
  /** Why the instance failed, for a run that did, including a failed agent step. */
  readonly error?: string;
  /**
   * `input-invalid` or `output-invalid` when the instance failed because its input or its result
   * broke the workflow's schema (the issues are in `error`), and `null` otherwise.
   */
  readonly finishReason: WorkflowFinishReason | null;
  /**
   * COR-2424 — the name of what the instance produces, as the version it ran declares it
   * (`outputName`): the file's, when the instance runs on its current revision, else the newest
   * saved version that registered as that revision. `null` when that version declares none, which
   * every file written before the field existed is, or its content is no longer recorded.
   */
  readonly outputName: string | null;
  /**
   * Present when Bureau cancelled the instance at startup because a contributed activity its
   * revision pins is not loaded: `missing` when no version of it is, `version-mismatch` when only
   * other versions are (COR-1874). The instance is never resumed on another version.
   *
   * It is also present, as `missing` with a `workflow` subject, on a waiting run of a plugin's code
   * workflow whose plugin is not loaded: that run is not cancelled, and resumes when the plugin
   * returns (O2).
   */
  readonly unresumable?: WorkflowRunPinProblem;
}

export interface WorkflowRunHistoryEvent {
  readonly type: string;
  readonly timestamp: string;
  readonly step: string | null;
  readonly summary: string;
}

/** What {@link BureauWorkflows.start} started. */
export interface WorkflowStartResult {
  /** The identifier of the instance, for `runs.get`. */
  readonly runId: string;
  /** The workflow that was started. */
  readonly workflow: string;
  /** The revision the instance is pinned to, as the started run reports it. */
  readonly workflowVersion: string;
}

/** Who started a workflow and from where, for {@link BureauWorkflows.start}. */
export interface WorkflowStartOptions {
  /** The input the workflow's `inputSchema` describes; absent is `null`. */
  readonly input?: unknown;
  /** The principal that started it, recorded as the instance's owner. */
  readonly owner: string;
  /** Where the person started it from; `api` unless the caller says. */
  readonly surface?: TaskPersonSurface | undefined;
  /**
   * Makes the start at-most-once (Weft's `idempotencyKey`): a second start with the same key
   * starts nothing and answers the instance the first one started, however long ago and whether or
   * not that instance has finished. A hook's `start-workflow` action sets it, so a delivery that is
   * retried or resumed starts one instance.
   */
  readonly idempotencyKey?: string | undefined;
  /**
   * Tags the instance carries beside the one that mirrors its origin. A hook's `start-workflow`
   * action marks the instance it starts, so the Bureau can tell that a hook started it.
   */
  readonly tags?: readonly string[] | undefined;
  /** Origin recorded on a run started by an agent tool. */
  readonly origin?: TaskOrigin | undefined;
  /**
   * How the instance begins, when a person does not begin it ({@link RunStarter}): it is written
   * with the start and carried by the runs of its steps. Omitted for a start by an agent's run, it
   * is that run's.
   */
  readonly startedBy?: RunStarter | undefined;
}

/**
 * A workflow file's source as a code-defined workflow has one. A code workflow has no file, so
 * its `text` is its description and its registered contract, not code.
 */
export interface WorkflowCodeDetail {
  /** The workflow's type name. */
  readonly id: string;
  /** What the workflow is for, in a sentence, or `null` when the code declares none. */
  readonly description: string | null;
  /** The workflow's Weft `version`, or `null` when it declares none. */
  readonly version: string | null;
  /** Always `code`: this workflow is registered by code, not by a file. */
  readonly source: { readonly kind: 'code'; readonly text: string };
}

/**
 * The source of the workflow `id` the engine has from code, or `undefined` when it has none. It
 * does not know which names a workflow directory registered: a caller that has a directory
 * excludes those itself, as `getCode` does, and one without a directory has none to exclude.
 */
export function describeCodeWorkflow(
  engine: Pick<Engine, 'getWorkflowDefinition'>,
  id: string,
): WorkflowCodeDetail | undefined {
  const definition = engine.getWorkflowDefinition(id);
  if (definition === undefined) return undefined;
  const description = definition.description ?? null;
  const contract = {
    type: definition.type,
    version: definition.version,
    tags: [...definition.tags],
    signals: Object.keys(definition.signals ?? {}),
    updates: Object.keys(definition.updates ?? {}),
    queries: Object.keys(definition.queries ?? {}),
    uses: Object.keys(definition.uses ?? {}),
  };
  const text = `${description === null ? '' : `${description}\n\n`}${JSON.stringify(contract, null, 2)}\n`;
  return {
    id,
    description,
    version: definition.version === '' ? null : definition.version,
    source: { kind: 'code', text },
  };
}

/** A revision of a workflow that has run, with whether it is compatible with the workflow's current revision. */
export interface WorkflowRevisionReport extends WorkflowRevision {
  /** Retained runs of this exact engine revision, or null when the total is unavailable. */
  readonly runs: WorkflowHistoryRuns | null;
  /**
   * Weft's compatibility verdict for this revision against the file's current revision
   * (`checkWorkflowCompatibility` over the manifests of the two documents): `{ compatible: true }`,
   * or `{ compatible: false, reasons }` naming every applicable reason. The current revision is
   * compatible with itself. `null` when there is nothing to compare: the workflow has no file now
   * (it was deleted, or its file is invalid), or a manifest could not be built from a document.
   */
  readonly compatibility: WorkflowCompatibilityVerdict | null;
}

/** How many runs started on one saved version, and when. */
export interface WorkflowHistoryRuns {
  /** The runs of the workflow created while this version was the newest. */
  readonly count: number;
  /** When the first of them was created, or `null` when there is none. */
  readonly firstRunAt: string | null;
  /** When the last of them was created, or `null` when there is none. */
  readonly lastRunAt: string | null;
}

/** One saved version of a workflow, for its History tab (COR-2009). */
export interface WorkflowHistoryEntry extends WorkflowRevisionRecord {
  /** Whether this is the version the workflow's file holds now: the newest, while the file exists. */
  readonly current: boolean;
  /**
   * The runs that started while this version was the newest. A run started on the version current
   * when it was created, so a run's version is the newest one saved at or before its start.
   * A truncated scan leaves the totals unavailable.
   */
  readonly runs: WorkflowHistoryRuns | null;
}

/** What saving a definition would do, for the builder's compatibility notice (COR-2009). */
export interface WorkflowImpact extends WorkflowRevisionPlan {
  /** How many instances of the workflow have not finished: pending, running, or suspended. */
  readonly inFlight: number;
}

/** How busy one workflow is: what the workflow list shows beside each row. */
export interface WorkflowRunCounts {
  /** Every retained instance of this workflow that the reader may see. */
  readonly total: number;
  /** Instances that have not finished: pending, running, or suspended. */
  readonly active: number;
  /** Instances created in the last 24 hours. */
  readonly last24Hours: number;
  /** When the newest instance was created, or `null` when the workflow has had none. */
  readonly lastRunAt: string | null;
  /** The newest instance's durable state and failed document step, or `null` when there is none. */
  readonly last: { readonly status: WorkflowStatus; readonly failedStep: number | null } | null;
  /** The newest unfinished instance's progress and signal wait, or `null` when none is active. */
  readonly current: {
    /** When this unfinished instance was created. */
    readonly startedAt: string;
    readonly status: Extract<WorkflowStatus, 'pending' | 'running' | 'suspended'>;
    readonly step: number | null;
    readonly totalSteps: number | null;
    readonly waitingForSignal: string | null;
  } | null;
}

export interface WorkflowRunFilter {
  /** Filter private ownership before ordering, counts, or pagination. */
  readonly mayReadRun?: ((runId: string) => Promise<boolean>) | undefined;
  readonly workflow?: string | undefined;
  readonly status?: WorkflowStatus | undefined;
  /** Only the failed instances that recorded this code (see `errorCodeOf`), e.g. `review-rejected`. */
  readonly errorCode?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

/** Who made a write, for the audit trail. */
export interface WorkflowWriteContext {
  /**
   * The actor the audit entry names: `agent-run:<runId>` for a write a tool made, the calling
   * principal's owner string for one made over HTTP. Absent for a caller that cannot be attributed.
   */
  readonly actor?: string | undefined;
  /**
   * What the caller counts as, when that is not a person ({@link RunStarter}); a write by an agent
   * run's tool counts as by whoever started that run. An instance the file's own schedule or plugin
   * trigger starts belongs to whoever last changed what the file does or switched it on.
   */
  readonly startedBy?: RunStarter | undefined;
  /**
   * The hook that started the run that made the write (COR-1952), set by the workflow tools from
   * the calling run and by nothing else. A `create` or `update` that carries it records the hook as
   * the origin of the file's schedule, so the schedule's fires are read as that hook's runs and
   * start no `start-workflow` hook. It is recorded before the file is written and put back if the
   * write fails. A `create` without it clears any origin left under the identifier; an `update`
   * without it leaves the origin as it is.
   */
  readonly hookOrigin?: string | undefined;
  /**
   * Where a person made the write from (`web`, `palette`, or `api`), recorded with the version it
   * saves (COR-2009), so the workflow's history can say it was edited in Interborough.
   */
  readonly surface?: TaskPersonSurface | undefined;
  /**
   * The plugin whose own tool made the write (COR-1890: `bureau`, for the workflow tools), set by
   * those tools and by nothing else. A `definitions.changed` event a write causes names it as its
   * `source` only when every workflow the change touches was written by that plugin's tools.
   */
  readonly source?: string | undefined;
}

/** What `workflows.signal` did: the instances it started and the ones it delivered to. */
export interface WorkflowSignalResult {
  /** The identifiers of the instances it started, one for each matching workflow. */
  readonly started: string[];
  /** The identifiers of the running instances whose `await-signal` wait it satisfied. */
  readonly delivered: string[];
  /**
   * The workflows whose signal trigger matched but whose `inputSchema` the payload does not
   * satisfy, with every issue. No instance was started for them; the others started as usual.
   */
  readonly rejected: { readonly id: string; readonly issues: readonly WorkflowSchemaIssue[] }[];
}

/** The audit entry types a write to a workflow file appends. */
export type WorkflowAuditType =
  | 'workflow.started'
  | 'workflow.created'
  | 'workflow.updated'
  | 'workflow.paused'
  | 'workflow.resumed'
  | 'workflow.deleted';

/** One entry a write appends to the audit trail, filed under `workflow:<identifier>`. */
export interface WorkflowAuditEntry {
  readonly runId: string;
  readonly type: WorkflowAuditType;
  readonly detail: {
    readonly id: string;
    readonly hash: string;
    readonly previousHash?: string;
    readonly runId?: string;
  };
  readonly principal?: string;
}

/** The workflow files of a Bureau, as `Bureau.workflows`. */
export interface BureauWorkflows {
  /** The deployment's owner of record, which every workflow file belongs to. */
  readonly owner: string;
  /** The step, activity, code workflow, and trigger kinds this runtime supports. */
  readonly catalog: () => WorkflowCatalog;
  readonly list: () => readonly WorkflowFileListing[];
  /**
   * The code workflows plugins contributed, in load order. They are not files, so {@link list}
   * never holds them; the `bureau.workflows.list` operation and the `workflows-list` tool show
   * both. A code workflow starts and reads back its runs through the same methods as a file.
   */
  readonly codeList: () => readonly CodeWorkflowListing[];
  readonly get: (id: string) => Promise<WorkflowDetail | undefined>;
  readonly create: (
    id: string,
    definition: WorkflowFileDefinition,
    context?: WorkflowWriteContext,
  ) => Promise<WorkflowFileWriteResult>;
  readonly update: (
    id: string,
    definition: WorkflowFileDefinition,
    options: { readonly expectedHash: string } & WorkflowWriteContext,
  ) => Promise<WorkflowFileWriteResult>;
  /** Validate a draft with the same parser and conflict checks as a write, without writing. */
  readonly validate: (
    id: string,
    definition: WorkflowFileDefinition,
    expectedHash?: string,
  ) => Promise<WorkflowFileWriteResult>;
  readonly pause: (
    id: string,
    options: { readonly expectedHash: string } & WorkflowWriteContext,
  ) => Promise<WorkflowFileWriteResult>;
  readonly resume: (
    id: string,
    options: { readonly expectedHash: string } & WorkflowWriteContext,
  ) => Promise<WorkflowFileWriteResult>;
  /**
   * Delete the workflow's file, if it still hashes to `expectedHash`. With `dryRun` it makes the
   * checks the delete makes and refuses as it refuses, then removes nothing and writes no audit
   * entry, event or schedule change.
   */
  readonly delete: (
    id: string,
    options: {
      readonly expectedHash: string;
      readonly dryRun?: boolean | undefined;
    } & WorkflowWriteContext,
  ) => Promise<WorkflowFileWriteResult>;
  /**
   * Start the failed listener of workflow `id`'s contributed trigger at once, with its backoff
   * cleared (COR-2166), and resolve once the attempt has settled. It takes the lock every apply
   * takes, so it never interleaves with one. A listener that is listening, waiting for a secret or
   * stopped is left as it is, and one whose first start is still in flight is not started a second
   * time: the answer is that attempt's result. `undefined` when there is no such file, and for a
   * code workflow's id, which is not a file. Throws {@link WorkflowApplyError} for a file whose
   * last apply failed and left it with no listener, as a start does.
   */
  readonly retryTrigger: (id: string) => Promise<WorkflowTriggerRetry | undefined>;
  /**
   * Hand `request` to the `receive` of workflow `id`'s contributed trigger kind (COR-2168) and
   * resolve the `Response` it answers, the same object. The call is in process: the caller has
   * authenticated nothing, and the trigger's `receive` authenticates the sender.
   *
   * Bureau answers a `Response` of its own, with a `null` body, in four cases, and calls `receive`
   * in none of them: 404 for an id that is not an applied, ready file (an unknown id, a code
   * workflow, an `invalid` or unreadable file, one not applied yet, one removed); 405 for a file
   * whose trigger is a built-in kind, a contributed kind that is not loaded, or one with no
   * `receive`; 503 for a file whose configuration its kind now refuses or whose storage cannot be
   * made, and for every call once the Bureau began to close. It reads and limits no body and no
   * header, and a paused file still calls `receive`, whose `fire` answers `skipped: 'paused'`.
   *
   * A rejection of `receive`, the secret gate's `PluginNeedsSetupError` among them, or a
   * `receive` that resolves something that is not a `Response` (a `TypeError` naming only the
   * kind), rejects with it as it is: it changes no listener state and is reported to no plugin
   * problem, diagnostic or event, and mapping it to a status without its text is the caller's. The
   * call is a caller's request, as a fire is: `close` aborts its signal and does not wait for it.
   */
  readonly receiveTrigger: (id: string, request: Request) => Promise<Response>;
  /**
   * The revisions of `id` that have run, newest first, each with its compatibility verdict against
   * the workflow's current revision; `undefined` when there is no such workflow.
   */
  readonly revisions: (
    id: string,
    mayReadRun?: (runId: string) => Promise<boolean>,
  ) => Promise<readonly WorkflowRevisionReport[] | undefined>;
  /**
   * The saved versions of `id`, newest first, each with its number (`1.0.0`, `1.1.0`, …), when and
   * how it was saved, what changed from the version before and whether a run in flight could carry
   * on (COR-2009), and the runs started on it. `undefined` when `id` has neither a file nor a
   * recorded version.
   */
  readonly history: (id: string) => Promise<readonly WorkflowHistoryEntry[] | undefined>;
  /**
   * What saving `definition` as `id` would do, without saving it: the version it would make
   * (`null` when it changes nothing that makes one), every change from the current version, whether
   * the change is breaking, and how many instances are in flight. A definition that would not load
   * throws {@link WorkflowFileError} with the problem, as a write would.
   */
  readonly impact: (id: string, definition: WorkflowFileDefinition) => Promise<WorkflowImpact>;
  readonly listRuns: (filter: WorkflowRunFilter) => Promise<{
    readonly runs: readonly WorkflowRunSummary[];
    readonly nextOffset: number | null;
  }>;
  readonly getRun: (runId: string) => Promise<WorkflowRunDetail | undefined>;
  /**
   * Request cancellation of one workflow-file run, returning once the request is recorded. With
   * `dryRun` it makes the check the cancel makes and refuses as it refuses (a run that is no
   * instance of a workflow file is `NOT_FOUND`), then asks the engine for nothing.
   */
  readonly cancel: (
    runId: string,
    options?: { readonly dryRun?: boolean | undefined },
  ) => Promise<{ readonly runId: string; readonly status: 'cancel-requested' }>;
  /**
   * COR-2424 — run a failed instance again from the step it failed at, in place and on the version
   * it ran: the step runs again, and every step before it keeps its result and never runs again
   * (`engine.retryFailed`). `options.step` must be that step, counted from 1. Throws
   * {@link WorkflowRetryRefusedError} with the reason when it cannot (see
   * {@link WorkflowRetryRefusal}), changing nothing, and `NOT_FOUND` for a run that is no instance
   * of a workflow file. A request repeated with its `retryId` answers what it did; without one, a
   * repeat finds the instance running and is refused `run-not-failed`. It reactivates an instance
   * at most once per failure.
   */
  readonly retryRun: (runId: string, options: WorkflowRetryOptions) => Promise<WorkflowRetryResult>;
  /**
   * COR-2533 — the step {@link retryRun} would run again for `runId`, counted from 1, or `undefined`
   * when it would refuse (the instance is not failed, failed outside a step, or at a step or on a
   * version that cannot run again) or the run is no instance of a workflow file. It makes the
   * checks the retry makes and then changes nothing.
   */
  readonly retryableStep: (runId: string) => Promise<number | undefined>;
  /** Read a bounded, sanitized history projection for one workflow-file run. */
  readonly historyRuns: (
    runId: string,
    limit: number,
  ) => Promise<
    { readonly events: readonly WorkflowRunHistoryEvent[]; readonly truncated: boolean } | undefined
  >;
  /**
   * The counts of `id`'s instances, read from the engine's own totals, or `null` when the engine
   * could not be read (the failure is reported through the Bureau's diagnostics).
   */
  readonly runCounts: (id: string) => Promise<WorkflowRunCounts | null>;
  /**
   * Start an instance of the ready, unpaused workflow `id` (COR-1812): the one start that names a
   * workflow. `input` is checked against the file's `inputSchema` first, and an input that fails
   * throws {@link WorkflowInputInvalidError} with every issue and starts nothing. The instance is
   * started with the trigger `{ kind: 'manual', input, origin }`, where `origin` is the `person`
   * origin (COR-1867) naming `owner`, and with the tag that mirrors it. It throws `NOT_FOUND`
   * for a workflow that is missing, invalid, or paused, as `signal` does.
   */
  readonly start: (id: string, options: WorkflowStartOptions) => Promise<WorkflowStartResult>;
  /**
   * The instance a {@link start} with this `idempotencyKey` created, or `undefined` when no start
   * with it has committed (COR-1951). Read-only, and it does not look at the workflow file: it
   * answers even after the file was edited, paused, or deleted, so a caller that cannot tell
   * whether its start committed (a crash before its own receipt) can find out before it
   * validates or starts anything. Throws Weft's `IdempotencyKeyPurgedError` when the key was used
   * but its instance has been purged, as `start` does.
   */
  readonly findStart: (idempotencyKey: string) => Promise<WorkflowStartResult | undefined>;
  /**
   * The source of the code-defined workflow `id`, or `undefined` when the engine has no such
   * workflow or `id` is a workflow Bureau registered from a file (read those with `get`).
   */
  readonly getCode: (id: string) => WorkflowCodeDetail | undefined;
  /** Rescan the directory; resolves once the engine and the schedules match it. */
  readonly refresh: () => Promise<void>;
  /**
   * Called after every rescan that added, changed, or removed a workflow. A change that only a
   * plugin's own tools wrote carries that plugin as `source` (COR-1890). Returns its unsubscribe.
   */
  readonly onChange: (listener: (change: DefinitionChange) => void) => () => void;
  /**
   * Throws `BureauError` `NOT_FOUND` unless `id` is a ready, unpaused workflow: the check a path
   * that starts a workflow by identifier (`signal`) makes, so a paused or deleted workflow is
   * refused as if it did not exist.
   */
  readonly assertStartable: (id: string) => void;
  /**
   * Every way `input` breaks the input schema of workflow `id` (COR-2546), judged as a start of it
   * would judge it: empty when the workflow has no schema or the input satisfies it. Throws as
   * {@link BureauWorkflows.assertStartable} does for a workflow that cannot be started, so a path
   * that stores an input for later (a schedule's) refuses what a start would refuse.
   */
  readonly inputIssues: (id: string, input: unknown) => readonly WorkflowSchemaIssue[];
  /**
   * Deliver a signal named `name` and start what it triggers (COR-1528), in that order. First
   * `payload` goes to every running instance of a workflow file that is waiting at an
   * `await-signal` step of that name, including the instances of a paused or deleted workflow,
   * which still finish. Then one instance starts for each ready, unpaused workflow whose trigger
   * is `{ kind: 'signal', name }`, with `{ kind: 'signal', name, payload }` as its `trigger`; an
   * instance this call starts is never satisfied by this call's delivery, because the delivery
   * is over before it starts. `signalId` is forwarded to Weft's signal delivery, so a delivery
   * retried with the same `signalId` is applied once; starts are not deduplicated. It takes no
   * owner: every workflow file belongs to the deployment's owner, and whether a caller may signal
   * is the operation's decision.
   */
  readonly signal: (
    name: string,
    payload: unknown,
    options?: {
      readonly signalId?: string | undefined;
      readonly owner?: string | undefined;
      readonly maySignalRun?: ((runId: string) => Promise<boolean>) | undefined;
      /**
       * COR-3422 — the run whose tool sends this, as {@link start} takes it: what it starts carries
       * it, and its people join every instance the signal reaches.
       */
      readonly origin?: TaskOrigin | undefined;
      /**
       * COR-3422 — who sends it, for the record of who shaped each instance alone: it changes no
       * instance's owner. A sender nobody can name leaves what it reaches not fully known.
       */
      readonly sender?: string | undefined;
      /** How the instances this starts begin, as {@link WorkflowStartOptions.startedBy}. */
      readonly startedBy?: RunStarter | undefined;
    },
  ) => Promise<WorkflowSignalResult>;
}

/**
 * Applying the workflow files to the engine failed: the file was written, but the engine or a
 * schedule did not follow it. The next rescan applies it again.
 */
export class WorkflowApplyError extends Error {
  readonly code = 'workflow-apply-failed';
  constructor(cause: unknown) {
    super(
      `The change was written to the workflow file, but the engine did not follow it, and will be updated again on the next rescan: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
    this.name = 'WorkflowApplyError';
  }
}

/**
 * A signal that stopped partway: delivering it failed, or the engine had not followed an earlier
 * change to the files. Nothing was started. `delivered` lists the instances the signal had already
 * reached, which a retry with the same `signalId` reaches again without applying it twice.
 */
export class WorkflowSignalFailure extends Error {
  readonly code: 'signal-delivery-failed' | 'workflow-apply-failed';
  readonly delivered: readonly string[];
  constructor(
    code: 'signal-delivery-failed' | 'workflow-apply-failed',
    message: string,
    delivered: readonly string[],
    cause: unknown,
  ) {
    super(`${message} Delivered to: ${delivered.length === 0 ? 'none' : delivered.join(', ')}.`, {
      cause,
    });
    this.name = 'WorkflowSignalFailure';
    this.code = code;
    this.delivered = delivered;
  }
}

/** The engine's payload cap from `durableGuardrails.payloadSize`: a positive size, or `null` for none. */
export function payloadMaximumBytesOf(
  payloadSize: { readonly maxBytes?: number | null | undefined } | undefined,
): number | null {
  const maximum = payloadSize?.maxBytes;
  return typeof maximum === 'number' && maximum > 0 ? maximum : null;
}

/** The longest `signalId` Weft admits, in UTF-8 bytes. */
export const SIGNAL_ID_MAXIMUM_BYTES = 128;

/** What {@link WorkflowRuntime.start} registered as `retained`. */
export interface WorkflowStartReport {
  readonly retained: readonly { readonly id: string; readonly workflowVersion: string }[];
}

/** In-flight instances Bureau cannot register a revision for. */
interface Unrecoverable {
  readonly id: string;
  readonly workflowVersion: string;
  readonly runIds: readonly string[];
  readonly reason: string;
  /** Set when the reason is a pinned activity that is not loaded. */
  readonly pin?: WorkflowRunPinProblem;
}

/** What {@link createWorkflowRuntime} builds. */
/** Why a workflow file's schedule won't start (COR-2009): its file can't load. */
export interface WorkflowScheduleBlocker {
  /** What blocks it: the workflow's file is there but does not parse. */
  readonly kind: 'workflow-cannot-load';
  /** The workflow's identifier. */
  readonly workflow: string;
  /** What is wrong with the file, as its listing says. */
  readonly message: string;
  /**
   * The status the schedule holds while it is blocked: `active` when Bureau paused it for the file
   * problem (it was active, and resumes once the file parses), else the engine's own status.
   */
  readonly status: 'active' | 'paused';
}

export interface WorkflowRuntime {
  readonly workflows: BureauWorkflows;
  /**
   * COR-3422 — completes what instance `runId` records of who shaped it, from the revision it is
   * pinned to. Settles before a step of the instance starts a run. Never rejects.
   */
  readonly recordContributors: (runId: string) => Promise<void>;
  /**
   * COR-3422 — {@link BureauWorkflows.start} for a hook's `start-workflow` action: the instance
   * records the hook's editor, as the delivery stored it, and nobody as its starter. An instance of a
   * file is also whoever's last wrote that file ({@link nearerToAKey}), unless the delivery was sent
   * again by hand; when they can't be read this rejects and nothing starts.
   */
  readonly startFromHook: (
    id: string,
    options: WorkflowStartOptions,
    delivery: { readonly definitionEditor?: unknown; readonly sentAgain?: boolean | undefined },
  ) => Promise<WorkflowStartResult>;
  /**
   * Register everything and reconcile the schedules. Call once, before the engine recovers.
   * Resolves what it registered beyond the files' own documents: the older revisions that still
   * have an instance in flight.
   */
  readonly start: () => Promise<WorkflowStartReport>;
  /**
   * Whether `type` names a workflow Bureau registered from a file, now or earlier. It may be the
   * workflow's identifier or the engine's name for it (`linear__sync` for `linear:sync`).
   */
  readonly isWorkflowType: (type: string) => Promise<boolean>;
  /**
   * Whether Bureau registered `type`, an identifier or the engine's name for one, from a file in
   * this process. Synchronous, for the services resolver.
   */
  readonly isRegisteredType: (type: string) => boolean;
  /**
   * Records what the instance `fire` names counts as, when a workflow file's own schedule fired it:
   * what whoever last changed what that file does or switched it on counts as. Called before the
   * instance does anything, which it is not to do when this rejects.
   */
  readonly recordFire: (
    fire: Pick<WorkflowServicesResolverInfo, 'workflowId' | 'workflowType' | 'schedule'>,
  ) => Promise<void>;
  /**
   * COR-2546 — runs `pause`, the pause of schedule `scheduleId` that its owner asked for, as one step
   * of the apply that holds and releases the schedules, after dropping the hold that paused it for
   * its workflow. Bureau's pause of a schedule the hold already paused writes nothing, which leaves
   * its revision where the hold recorded it, so without the drop the release would resume a schedule
   * its owner was told is paused. The release reads the hold in the same step, so
   * it never resumes a schedule whose hold is gone. A pause that fails puts the hold back.
   */
  readonly pauseCallerSchedule: <T>(scheduleId: string, pause: () => Promise<T>) => Promise<T>;
  /** Whether `scheduleId` is a Bureau workflow schedule that exists. */
  readonly scheduleExists: (scheduleId: string) => Promise<boolean>;
  /**
   * COR-2009 — why Bureau workflow schedule `scheduleId` won't start: its workflow's file is there
   * but does not parse, so the schedule is kept from the last good version and held. `undefined`
   * when it is no workflow file's schedule or its file loads.
   */
  readonly scheduleBlocker: (scheduleId: string) => Promise<WorkflowScheduleBlocker | undefined>;
  /** Delete the stored revisions nothing holds and nothing used since `cutoff` (epoch milliseconds). */
  readonly pruneSnapshots: (cutoff: number) => Promise<number>;
  /** When the workflow directory was last scanned and the message of that scan's error (COR-1731). */
  readonly health: () => DefinitionScannerHealth;
  /**
   * COR-2009 — the steps as written of the revision an instance runs on: `type` is the instance's
   * engine type and `workflowVersion` the Weft revision it is pinned to. Read from the current file
   * when it is that revision, else from the newest saved version that registered as it (titles and
   * `review` leave the Weft revision unchanged, so the newest wins). `undefined` when `type` is no
   * workflow file's, or no file or saved version is that revision.
   */
  readonly revisionSteps: (
    type: string,
    workflowVersion: string,
  ) => Promise<WorkflowRevisionSteps | undefined>;
  /** COR-3421 — who last edited workflow `id`, or its saved version at `workflowVersion`. */
  readonly editorOf: (id: string, workflowVersion?: string) => Promise<DefinitionEditor>;
  /** COR-3421 — the editor of a workflow file's schedule, as `state` stores it. */
  readonly editorOfSchedule: (
    scheduleId: string,
    state: { readonly [field: string]: unknown },
  ) => Promise<DefinitionEditor>;
  /** COR-2009 — the ids of every instance of a workflow file that has not finished. */
  readonly inFlightRunIds: () => Promise<string[]>;
  /**
   * COR-2423 — the identifiers of every workflow whose instances the engine may hold: the files,
   * the ones that ran before (their saved versions), and the plugins' code workflows.
   */
  readonly workflowTypes: () => Promise<readonly string[]>;
  /** Stop watching and wait for work in flight. */
  readonly close: () => Promise<void>;
}

export interface WorkflowRuntimeOptions {
  /** Trusted current membership for every workflow start. */
  readonly workspace?: WorkspaceRuntimeAuthority | undefined;
  /** Where the last editor of each file is kept (COR-3421). Omit for one that lasts this process. */
  readonly definitionEditors?: DefinitionEditorStore | undefined;
  /**
   * COR-3422 — where each instance records who shaped it: who started it, the editors of the
   * revision it is pinned to, and the people of the run that started it. Absent, instances read as
   * not fully known.
   */
  readonly contributors?:
    | Pick<
        RunContributorStore,
        | 'beginPending'
        | 'complete'
        | 'forget'
        | 'join'
        | 'changeContribution'
        | 'editorContribution'
        | 'starterContribution'
        | 'keyWords'
      >
    | undefined;
  /** What the last writer of each file counts as. Omit for records that last this process. */
  readonly fileStarters?: WorkflowFileStarters | undefined;
  /** How a run began, when a person did not begin it: an instance its tool starts began so too. */
  readonly runStarter?: ((runId: string) => Promise<RunStarter | undefined>) | undefined;
  /**
   * Records that an instance goes on because of a key, before a signal's payload or a retry reaches
   * it. Absent, neither is let through.
   */
  readonly recordWords?:
    ((runId: string, from: RunStarter | undefined) => Promise<void>) | undefined;
  /** `BureauOptions.generateWorkflowId`: a host's identifiers for the instances it starts. */
  readonly generateWorkflowId?: (() => string) | undefined;
  /** Whether a write leaves the editor the file had: a rename cutover rewriting a reference. */
  readonly keepsEditor?: ((context: WorkflowWriteContext) => boolean) | undefined;
  /** Resolve a trusted audit actor to its stable directory owner for explicit resume. */
  readonly resumeAdministrator?: ((actor: string | undefined) => Promise<boolean>) | undefined;
  /** Where the workflow files come from and are written back to. */
  readonly source: WorkflowSource;
  /** Admits a workflow write against saved-ID reservations until the write settles. */
  readonly admitAgentReferencesWrite?:
    | ((
        definition: WorkflowFileDefinition,
        context: WorkflowWriteContext | undefined,
      ) => Promise<() => Promise<void>>)
    | undefined;
  readonly engine: Engine;
  readonly host: DocumentWorkflowHost;
  /**
   * The contributed activities and trigger kinds (COR-1874): the same ones `host` was built from.
   * Absent for a Bureau without plugins.
   */
  readonly contributions?: WorkflowContributions | undefined;
  /**
   * The store the plugins' own storage is a prefix of (COR-2164): a contributed trigger keeps its
   * per-file state under `plugin:<plugin>:trigger:<trigger-name>:<workflow-id>:` in it. One that
   * lasts as long as the runtime when omitted.
   */
  readonly storage?: Storage | undefined;
  /**
   * The plugins that are loaded (COR-2164): the ones whose trigger state a reconcile sweeps for
   * files that are gone. The state of a plugin not listed stays until it loads. None when omitted.
   */
  readonly loadedPlugins?: readonly string[] | undefined;
  /** Where snapshots live; durable in a Bureau, since this needs the durable engine. */
  readonly snapshotStore: WorkflowSnapshotStore;
  /**
   * Where the saved versions of each workflow are recorded (COR-2009); one that lasts as long as
   * the process when omitted.
   */
  readonly revisionLedger?: WorkflowRevisionLedger | undefined;
  /**
   * Where each instance's retries are recorded (COR-2424): the store the `agent` step reads its
   * run's generation from. One that lasts as long as the process when omitted.
   */
  readonly retryReceipts?: WorkflowRetryReceipts | undefined;
  /**
   * Where the schedules held for a file that stopped parsing are recorded (COR-2009); one that
   * lasts as long as the process when omitted.
   */
  readonly scheduleHolds?: WorkflowScheduleHolds | undefined;
  /**
   * How a schedule a caller made for a workflow is held and released (COR-2546): the Bureau's own
   * `pause` and `resume`, which commit the transition with its history and audit record, as a
   * pause by the schedule's owner is. When omitted the engine's own pause and resume are used, and
   * nothing is recorded.
   */
  readonly scheduleTransitions?:
    | {
        readonly pause: (scheduleId: string, expectedRevision: number) => Promise<unknown>;
        readonly resume: (scheduleId: string, expectedRevision: number) => Promise<unknown>;
      }
    | undefined;
  readonly runtime: RuntimeServices;
  readonly diagnose: (message: string, cause: unknown) => void;
  /**
   * COR-1879 — told of each instance cancelled at startup because the activity version its
   * revision pins (`plugin:name@version`) is not loaded, so the owning plugin can report it.
   */
  readonly onPinnedUnavailable?: ((activity: string, runId: string) => void) | undefined;
  /**
   * COR-2165 — told when the listener of a file's contributed trigger became `failed`: the plugin
   * that contributes its kind, the workflow, and the failure's message as it was thrown, for the
   * plugin to list as a `trigger-failed` problem with the secrets removed. Called once while the
   * listener stays failed.
   */
  readonly onTriggerFailed?:
    ((plugin: string, workflow: string, message: string) => void) | undefined;
  /** COR-2165 — told when that listener is no longer failed, or its file is gone. */
  readonly onTriggerRecovered?: ((plugin: string, workflow: string) => void) | undefined;
  /**
   * COR-2167 — this process's lease and the key-value store it is kept in, which decide which of
   * the Bureaus sharing the store runs each contributed trigger's listener. Absent, or a lease that
   * holds nothing (memory storage), and every listener runs.
   */
  readonly listenerLease?:
    | {
        readonly processLease: ProcessLease;
        readonly kv: ConditionalTextValueStore | undefined;
      }
    | undefined;
  /**
   * COR-2250 — told what each contributed trigger's listener did (started, stopped, failed) and
   * what became of each fire, its `start`'s and a `receive`'s alike, for the Bureau to publish.
   */
  readonly onTriggerEvent?: ((event: TriggerEventRecord) => void) | undefined;
  readonly createError: (message: string, code: 'NOT_FOUND' | 'BAD_REQUEST' | 'CONFLICT') => Error;
  /**
   * The engine's cap on one payload's encoded size, or `null` for none. A signal's payload and the
   * trigger it starts an instance with are checked against it before anything is delivered.
   */
  readonly payloadMaximumBytes?: number | null | undefined;
  /**
   * Where the hook that started the run that wrote a workflow's file is recorded (COR-1952), so the
   * file's schedule carries it. Absent for a Bureau with no key-value store.
   */
  readonly hookOrigins?:
    | Pick<
        ScheduleHookOrigins,
        'recordWorkflow' | 'clearWorkflow' | 'hookOfWorkflow' | 'workflowsWithOrigin'
      >
    | undefined;
  /** Registers background work with the Bureau, so a test can wait for it to settle. */
  readonly track?: ((promise: Promise<unknown>, label: string) => void) | undefined;
  /**
   * Appends an entry to the audit trail for a write that changed a workflow file. Optional: a
   * Bureau with no persistent storage keeps no trail.
   */
  readonly audit?: ((entry: WorkflowAuditEntry) => Promise<void>) | undefined;
}

function scheduleOf(file: ReadyWorkflowFile): DesiredWorkflowSchedule | undefined {
  // The trigger as written: its `timezone`, `catchUp`, `name`, and `input` are not in the document
  // Weft is handed.
  const trigger = file.trigger;
  if (trigger.kind !== 'schedule') return undefined;
  return {
    spec: typeof trigger['spec'] === 'string' ? trigger['spec'] : '',
    overlap: (trigger['overlap'] ?? 'skip') as ScheduleOverlapPolicy,
    timeZone:
      typeof trigger['timezone'] === 'string'
        ? trigger['timezone']
        : DEFAULT_WORKFLOW_SCHEDULE_TIME_ZONE,
    backfill: trigger['catchUp'] === true,
    description: typeof trigger['name'] === 'string' ? trigger['name'] : undefined,
    // `null` is the same as no input: a fire starts with `null` either way.
    input: trigger['input'] ?? undefined,
    paused: file.paused,
  };
}

/** An answer Bureau authors for a `receive`: a status and nothing else, no body and no text. */
function statusResponse(status: 404 | 405 | 503): Response {
  return new Response(null, { status });
}

/** A contributed trigger's fire that started nothing, and why. */
function skippedFire(reason: 'stopped' | 'paused' | 'closed'): PluginTriggerOutcome {
  return { outcome: 'skipped', reason };
}

/**
 * The tag a run carries for the idempotency key its trigger fired with: `trigger:` and the SHA-256
 * hex digest of the key under its workflow file and trigger kind. The digest fits a tag whatever
 * the key's length, and keeps one file's or kind's key apart from another's, and from a manual
 * start's or a hook's.
 */
function triggerKeyTag(workflowId: string, kind: string, key: string): string {
  return `trigger:${sha256HexSync(`trigger:${workflowId}:${kind}:${key}`)}`;
}

export { createWorkflowSnapshotStore };

export function createWorkflowRuntime(options: WorkflowRuntimeOptions): WorkflowRuntime {
  const { engine, snapshotStore: snapshots } = options;
  const revisionLedger =
    options.revisionLedger ??
    createWorkflowRevisionLedger({ nowISO: () => options.runtime.clock.nowISO() });
  const retryReceipts = options.retryReceipts ?? createWorkflowRetryReceipts();
  const workflowEditors = createWorkflowEditors(
    revisionLedger,
    options.definitionEditors ??
      createDefinitionEditorStore(textValueStore(new MemoryStorage()), (message, cause) =>
        options.diagnose(message, cause),
      ),
  );
  const fileStarters =
    options.fileStarters ?? createWorkflowFileStarters({ now: () => options.runtime.clock.now() });
  const scheduleHolds =
    options.scheduleHolds ??
    createWorkflowScheduleHolds({ nowISO: () => options.runtime.clock.nowISO() });
  /** The host a file is read against: a trigger kind a file names must be loaded. */
  const host = bridgeEngineActivities(engine, options.host);
  /** The host a revision is registered against, whether it is a file's or has instances (COR-1874). */
  /**
   * The review steps (COR-2238) of every revision registered here, by Weft name and version, filled
   * by {@link register} before the engine runs or recovers an instance of it. A review flag
   * leaves the Weft version unchanged, so the newest saved version of a revision wins, as for the
   * Reviews list.
   */
  const reviewStepsByRevision = new Map<string, ReadonlySet<number>>();
  const reviewKey = (name: string, version: string): string => `${name}\u0000${version}`;
  const registrationHost = withReviewRejection(acceptContributedTriggers(host), (name, version) =>
    reviewStepsByRevision.get(reviewKey(name, version)),
  );
  const contributions = options.contributions ?? NO_WORKFLOW_CONTRIBUTIONS;
  const owner = ownerOrLocal(undefined);
  /**
   * The code workflows plugins contributed, by identifier. The engine knows each by its Weft name at
   * its pinned version, registered below before anything scans or recovers. They stay out of
   * {@link registeredTypes}: that set is the files', whose snapshots recovery plans against.
   */
  const codeWorkflows = contributions.workflows;
  for (const code of codeWorkflows.values()) {
    const weftName = weftNameOf(code.id);
    if (engine.getWorkflowDefinition(weftName) !== undefined) {
      throw new TypeError(
        `The plugin workflow "${code.id}" cannot be registered: the engine already has a workflow named "${weftName}".`,
      );
    }
    // The title is the list's; the name and the version are the identity the catalog pinned.
    const { title: _title, ...definition } = code.definition;
    engine.register({ ...definition, name: weftName, version: code.version } as never);
  }
  /**
   * The workflows Bureau registered from a file in this process, by identifier. The engine knows
   * each by its Weft name ({@link weftNameOf}), which differs for a plugin's `plugin:name`.
   */
  const registeredTypes = new Set<string>();
  /** Stamps of a revision's runs that have not finished being written. */
  const pendingStamps = new Set<Promise<unknown>>();
  let closed = false;
  /** Aborted as the first step of `close`: the part of every `receive` signal that follows it. */
  const closing = new AbortController();
  let started = false;

  const catalog: WorkflowFileCatalog = createWorkflowFileCatalog({
    source: options.source,
    host,
    // A name the engine already has that Bureau did not register itself is a code workflow. A type
    // the run engine reserves is one too, even where this host does not register it (COR-3668): a
    // later start that does would find the file's runs under its type. Only the file is refused:
    // `planRecovery` still resumes the runs an earlier build started from one.
    isCodeWorkflow: (id) =>
      isRunEngineWorkflowType(id) ||
      (engine.getWorkflowDefinition(weftNameOf(id)) !== undefined && !registeredTypes.has(id)),
    runtime: options.runtime,
    diagnose: options.diagnose,
    afterScan: () => {
      if (applyPending) queueApply();
    },
  });

  const track = (promise: Promise<unknown>, label: string): void => {
    options.track?.(promise, label);
  };

  /** One step at a time: registration, snapshots, and schedules never interleave. */
  let applyTail: Promise<unknown> = Promise.resolve();
  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = applyTail.then(work, work);
    applyTail = result.catch(() => undefined);
    return result;
  }

  /**
   * The registration of the files' documents with the engine, and a contributed trigger's fire,
   * one at a time (COR-1874). Narrower than {@link exclusive}: it holds only the registration, never
   * a schedule, a trigger's `start` or `stop`, or anything else that can wait for a fire, so a fire
   * that waits for it can never wait for itself.
   */
  let registrationTail: Promise<unknown> = Promise.resolve();
  function withRegistration<T>(work: () => Promise<T>): Promise<T> {
    const result = registrationTail.then(work, work);
    registrationTail = result.catch(() => undefined);
    return result;
  }
  /**
   * The file each workflow's active revision in the engine was registered from, as of the last
   * registration that succeeded. Written and read only under {@link withRegistration}.
   */
  let appliedFiles = new Map<string, ReadyWorkflowFile>();
  /** Why the last registration failed, until one succeeds. Written under {@link withRegistration}. */
  let registrationFailure: unknown;

  function readyFiles(): ReadyWorkflowFile[] {
    return catalog.list().flatMap((listing) => {
      const file = catalog.find(listing.id);
      return file === undefined ? [] : [file];
    });
  }

  /** The `id:hash` of every unreadable file already reported, so a rescan does not repeat it. */
  const reportedUnreadable = new Set<string>();

  /**
   * The workflows whose file holds a key this host does not know (COR-1927): written by a newer
   * Bureau, as a rolling deploy shows an older one. This host cannot judge such a file, so it
   * leaves the file's schedule and instances as they are, and says so once per version of the file.
   */
  function unreadableWorkflows(): Set<string> {
    const unreadable = new Set<string>();
    for (const listing of catalog.list()) {
      if (listing.problem?.unrecognizedKeys !== true) continue;
      unreadable.add(listing.id);
      const reported = `${listing.id}:${listing.hash ?? ''}`;
      if (reportedUnreadable.has(reported)) continue;
      reportedUnreadable.add(reported);
      options.diagnose(
        `Workflow "${listing.id}" has a key this Bureau does not know, so its schedule and its instances in flight are left as they are until a Bureau that knows it reads the file: ${listing.problem.message}`,
        undefined,
      );
    }
    return unreadable;
  }

  /**
   * The workflows whose file is there but does not parse (COR-2009): any problem but a key this
   * host does not know, which {@link unreadableWorkflows} answers for.
   */
  function brokenWorkflows(): Set<string> {
    const broken = new Set<string>();
    for (const listing of catalog.list()) {
      if (listing.problem !== undefined && listing.problem.unrecognizedKeys !== true) {
        broken.add(listing.id);
      }
    }
    return broken;
  }

  /**
   * Put the schedules in line with the files, leaving the unreadable ones as they are and holding
   * the schedule of a file that stopped parsing.
   */
  async function reconcileSchedules(): Promise<void> {
    const unreadable = unreadableWorkflows();
    await reconcileWorkflowSchedules(engine, desiredSchedules(), unreadable, {
      broken: brokenWorkflows(),
      holds: scheduleHolds,
      workspace: options.workspace,
    });
    await holdCallerSchedules(unreadable);
    // One read of the catalog serves the reconcile and the sweep: a file that changes while the
    // reconcile awaits a stop is judged by the next reconcile, so state is never deleted under a
    // trigger this reconcile left running.
    const snapshot = triggerSnapshot();
    await triggers.reconcile(snapshot.desired, unreadable);
    await sweepOrphanedTriggerState(snapshot.files);
    await forgetVanishedHookOrigins();
  }

  /**
   * Whether a schedule may start workflow `id` (COR-2546): the answer of
   * {@link BureauWorkflows.assertStartable}, so a paused or deleted file, an unregistered code
   * type, and a plugin that needs setup are each one that cannot be started.
   */
  function isStartable(id: string): boolean {
    try {
      workflows.assertStartable(id);
      return true;
    } catch {
      return false;
    }
  }

  /** The key a caller's schedule is held under: no workflow identifier can spell a `#`. */
  const callerHoldKey = (scheduleId: string): string => `caller#${scheduleId}`;

  /**
   * Hold every schedule a caller made for a workflow that cannot be started paused, and release the
   * ones whose workflow can be started again (COR-2546). A paused file's own schedule is held paused
   * the same way, so a schedule a caller made for that file starts nothing while the file is
   * paused, deleted or its code type is no longer registered.
   *
   * A hold is recorded after the pause, with the revision the pause wrote: a crash between the two
   * leaves a schedule paused with no record, which stays paused, never one resumed against its
   * owner's wish. A schedule is resumed only while it is still at that revision, so a resume or an
   * update by its owner since the hold is left as it is, and so is a pause through the engine, which
   * raises the revision of a paused schedule too. An owner's pause through Bureau leaves a schedule
   * that is paused as it is, so it drops the hold instead
   * ({@link WorkflowRuntime.pauseCallerSchedule}), as a step of the same apply chain this runs in.
   * The schedules of a workflow whose file this host cannot read are left alone, as the file's own
   * is.
   */
  async function holdCallerSchedules(unreadable: ReadonlySet<string>): Promise<void> {
    for (let offset = 0; ;) {
      const page = await engine.listSchedules({ status: ['active', 'paused'], limit: 100, offset });
      for (const summary of page.items) {
        if (parseWorkflowScheduleId(summary.id) !== undefined) continue;
        if (workflowScheduleOwnerOf(summary) === undefined) continue;
        const id = bureauNameOf(summary.workflowType);
        if (unreadable.has(id)) continue;
        try {
          await holdCallerSchedule(summary, isStartable(id));
        } catch (error) {
          // A schedule that changed under the reconcile is judged by the next one, and never fails
          // the write that triggered this.
          options.diagnose(`Could not hold or release the schedule "${summary.id}".`, error);
        }
      }
      offset += page.items.length;
      if (page.items.length === 0 || offset >= page.total) return;
    }
  }

  async function holdCallerSchedule(
    summary: { readonly id: string; readonly status: string; readonly revision: number },
    startable: boolean,
  ): Promise<void> {
    const key = callerHoldKey(summary.id);
    const held = await scheduleHolds.held(key);
    if (!startable) {
      if (summary.status !== 'active') return;
      await (options.scheduleTransitions?.pause(summary.id, summary.revision) ??
        engine.pauseSchedule(summary.id, { expectedRevision: summary.revision }));
      // The pause of an active schedule at `summary.revision` commits the next one, exactly: the
      // fence refuses it at any other. A read of the schedule here could be an owner's later edit,
      // whose revision would then pass for the hold's and let its release undo the edit.
      await scheduleHolds.hold(key, summary.id, summary.revision + 1);
      return;
    }
    if (held === undefined) return;
    if (summary.status === 'paused' && held.revision === summary.revision) {
      await (options.scheduleTransitions?.resume(summary.id, summary.revision) ??
        engine.resumeSchedule(summary.id, { expectedRevision: summary.revision }));
    }
    await scheduleHolds.release(key);
  }

  /**
   * What a reconcile of the triggers reads from the catalog, in one synchronous step: the
   * triggers the files want listening, and every listed file with its trigger kind (`undefined`
   * for a file that is `invalid` or unreadable). `files` is `undefined` when the latest scan did
   * not succeed, because the catalog then keeps the entries of the last good scan, or none.
   */
  function triggerSnapshot(): {
    readonly desired: Map<string, DesiredTrigger>;
    readonly files: ReadonlyMap<string, string | undefined> | undefined;
  } {
    const desired = desiredTriggers();
    const health = catalog.health();
    if (health.lastScanAt === undefined || health.lastScanError !== undefined) {
      return { desired, files: undefined };
    }
    const files = new Map<string, string | undefined>();
    for (const listing of catalog.list()) {
      files.set(listing.id, catalog.find(listing.id)?.document.trigger.kind);
    }
    return { desired, files };
  }

  /**
   * Delete the trigger state nothing owns any more (COR-2164), once the triggers that no longer
   * belong have stopped: a file that is gone, or whose trigger became another kind. The state is
   * swept only when every party that could bring the file back is present and the file is still
   * absent; see {@link sweepTriggerState} for how each party is checked. A scan that did not
   * succeed sweeps nothing. A file that is `invalid` or unreadable keeps its state, as a paused
   * one does.
   */
  async function sweepOrphanedTriggerState(
    files: ReadonlyMap<string, string | undefined> | undefined,
  ): Promise<void> {
    if (closed || files === undefined) return;
    // The plugins that are loaded, and the plugin each contributed trigger kind is named for, which
    // also covers a kind a host's own catalog contributes with no plugin loaded for it.
    const plugins = new Set(options.loadedPlugins);
    for (const kind of contributions.triggers.keys()) plugins.add(kind.slice(0, kind.indexOf(':')));
    await sweepTriggerState({
      storage: triggerStorage,
      plugins,
      runningPlugins: new Set(options.loadedPlugins),
      files,
      diagnose: options.diagnose,
    });
  }

  /**
   * The contributed triggers the ready files want: listening for an unpaused file (COR-1874), and
   * recorded `stopped`, never started, for a paused one (COR-2165).
   */
  function desiredTriggers(): Map<string, DesiredTrigger> {
    const desired = new Map<string, DesiredTrigger>();
    for (const file of readyFiles()) {
      const kind = contributions.triggers.get(file.document.trigger.kind);
      if (kind !== undefined) {
        desired.set(file.id, { kind, trigger: file.document.trigger, paused: file.paused });
      }
    }
    return desired;
  }

  async function triggerAuthority(authorizingOwner: string | undefined) {
    if (options.workspace === undefined) return {};
    const authority = await captureRunWorkspaceAuthority(
      options.workspace,
      authorizingOwner ?? 'anonymous:local',
    );
    if (authority === undefined)
      throw options.createError('Workspace authority unavailable.', 'CONFLICT');
    return { workspaceAuthority: authority };
  }

  /**
   * A contributed trigger fired for workflow `request.workflowId`: start an instance with the
   * payload, as a signal trigger does, and say what became of the fire ({@link PluginTriggerOutcome}).
   * A payload the `inputSchema` refuses rejects with {@link WorkflowInputInvalidError}, which the
   * plugin that fired sees.
   *
   * The fire takes one snapshot, the file whose revision the engine has applied
   * ({@link appliedFiles}), judges the payload by that revision's `inputSchema`, and starts that
   * same revision: both happen under {@link withRegistration}, so no registration can move the
   * engine's active revision in between. A fire that lands while a change to the files is queued or
   * applying runs the revision applied before it; one after the change registered runs the new
   * one. A file that is paused starts nothing and answers `skipped`.
   *
   * It never waits for an apply. An apply that stops this trigger awaits the trigger's `stop`, and
   * a trigger's `stop` may wait for its fires in flight (a webhook server's does), so a fire that
   * waited for the apply would wait for itself. The registration lock holds only the registration,
   * never a trigger's `start` or `stop`. A failed apply is reported as it is to `start`: the fire
   * rejects with {@link WorkflowApplyError} until an apply succeeds.
   *
   * The checks run in this order, and the first that applies answers: the Bureau is closed; the
   * file is not applied or is another trigger kind (`stopped`, because its listener is about to
   * be); a run already carries the idempotency key (`duplicate`); the last apply failed; the file
   * is paused; the payload is not JSON; the `inputSchema` refuses it. So a repeat of a delivery
   * that already started a run is answered with that run, however the file has moved since.
   *
   * An idempotency key is a tag on the run it starts, `trigger:` and the SHA-256 digest of
   * `trigger:<workflow>:<plugin:name>:<key>` (a key of any length fits a tag, and one workflow's
   * or kind's key is never another's). The lookup of that tag and the start sit in one
   * {@link withRegistration} section with no `await` between that lets another fire in, so two
   * fires with one key start one run. The key is not given to Weft: its own key mapping outlives
   * the run record, and a key lives exactly as long as the run it started. Only a fire that
   * starts a run takes its key; a skipped or failed one leaves it free for the redelivery. Two
   * Bureaus over one storage can both look up before either has started a run, and start two: the
   * listener lease (COR-2167) fences a fire against the record before it gets here, but a fire that
   * passed the old holder's fence and the new holder's fire of the same key, in the window of a
   * handover, can both start one. A redelivery after the handover finds the first run's tag.
   */
  async function fireTrigger(request: TriggerFireRequest): Promise<PluginTriggerOutcome> {
    const { workflowId: id, kind, version, idempotencyKey } = request;
    if (closed) return skippedFire('closed');
    if (
      idempotencyKey !== undefined &&
      (typeof idempotencyKey !== 'string' || idempotencyKey === '')
    ) {
      throw options.createError('The idempotency key must be a non-empty string.', 'BAD_REQUEST');
    }
    // The caller owns `payload`: snapshot it before the first await. A value that is not JSON is
    // refused below, once the file it would start is known, as before.
    const requested: unknown = request.payload ?? null;
    const isJson = z.json().safeParse(requested).success;
    const input: unknown = isJson ? structuredClone(requested) : requested;
    const keyTag =
      idempotencyKey === undefined ? undefined : triggerKeyTag(id, kind, idempotencyKey);
    return withRegistration(async (): Promise<PluginTriggerOutcome> => {
      if (closed) return skippedFire('closed');
      const file = appliedFiles.get(id);
      if (file === undefined || file.document.trigger.kind !== kind) return skippedFire('stopped');
      if (keyTag !== undefined) {
        const earlier = await engine.list({ type: weftNameOf(id), tags: [keyTag], limit: 1 });
        const first = earlier.items[0];
        if (first !== undefined) return { outcome: 'duplicate', runId: first.id };
      }
      const failure = registrationFailure ?? applyFailure;
      if (failure !== undefined) throw new WorkflowApplyError(failure);
      if (file.paused) return skippedFire('paused');
      if (!isJson) {
        throw options.createError('The trigger payload must be a JSON value.', 'BAD_REQUEST');
      }
      const issues = file.inputSchema === null ? [] : inputSchemaIssues(file.inputSchema, input);
      if (issues.length > 0) throw new WorkflowInputInvalidError(id, issues);
      // The origin names the plugin that contributes the kind and the file it started; the kind
      // itself is the run's `trigger.kind`.
      const origin: TriggerTaskOrigin = {
        kind: 'trigger',
        plugin: contributions.triggers.get(kind)?.source.name ?? kind.slice(0, kind.indexOf(':')),
        workflowId: id,
      };
      const trigger = {
        kind,
        version,
        payload: input,
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
        origin,
        ...(await triggerAuthority(undefined)),
      };
      assertSendable('trigger payload', trigger);
      const writer = await starterOfFile(id, revisionContentOf(file));
      // A trigger's event names no person of Bureau's.
      const handle = await startRecorded(
        weftNameOf(id),
        trigger,
        {
          tags: [
            taskOriginTag(origin),
            ...(keyTag === undefined ? [] : [keyTag]),
            ...(writer === undefined ? [] : [runStarterTag(writer.startedBy)]),
          ],
        },
        startedBy(undefined),
        // Judged by the applied file above, under the lock every apply takes, so it still holds.
        // The catalog may already show a queued change, which is not this fire's to obey.
        () => {},
      );
      return { outcome: 'started', runId: handle.id };
    });
  }

  /**
   * What the last writer of `file` counts as, for an instance the file itself starts. One that
   * can't be read is reported and rejects, and nothing is then to start: it could be a key's.
   */
  async function starterOfFile(
    id: string,
    content: WorkflowRevisionContent,
  ): Promise<WorkflowFileStarter | undefined> {
    try {
      return await fileStarters.read(id, content);
    } catch (error) {
      options.diagnose(`Could not tell who last wrote workflow "${id}".`, error);
      throw error;
    }
  }

  /**
   * What the file of workflow `id` held for the instance pinned to `workflowVersion`: another save
   * can be applied between the fire and its instance.
   */
  async function contentOfFire(
    id: string,
    workflowVersion: string | undefined,
  ): Promise<WorkflowRevisionContent | undefined> {
    const file = appliedFiles.get(id) ?? catalog.find(id);
    if (file?.version !== workflowVersion) {
      const records = await revisionLedger.list(id);
      const saved = records.findLast((record) => record.workflowVersion === workflowVersion);
      if (saved !== undefined) return saved.content;
    }
    return file && revisionContentOf(file);
  }

  /**
   * Records what an instance that a file's own schedule fired counts as, before it does anything.
   * One a person ran by hand is theirs, and one of another schedule is that schedule's maker's.
   */
  async function recordFire(
    fire: Pick<WorkflowServicesResolverInfo, 'workflowId' | 'workflowType' | 'schedule'>,
  ): Promise<void> {
    const { workflowId: runId, schedule } = fire;
    const keyWords = options.contributors?.keyWords;
    if (keyWords === undefined || schedule === undefined || schedule.manual === true) return;
    const id = bureauNameOf(fire.workflowType);
    if (parseWorkflowScheduleId(schedule.id)?.identifier !== id) return;
    // Only a fire under way has a revision. One that goes on after a restart has its record, unless
    // the process ended before it was made, and a later writer's is then not this fire's.
    const goesOn = schedule.revision === undefined;
    if (goesOn && (await keyWords.recorded(runId)) !== undefined) return;
    const instance = await engine.get(runId);
    const content = await contentOfFire(id, instance?.versionTuple.workflowVersion);
    const writer = content === undefined ? undefined : await starterOfFile(id, content);
    if (writer === undefined) return;
    if (goesOn && instance !== null && instance.createdAt < writer.at) return;
    await keyWords.record(runId, writer.startedBy);
  }

  /** COR-2250 — hand a trigger event to the Bureau; one that throws is diagnosed. */
  function publishTriggerEvent(event: TriggerEventRecord): void {
    try {
      options.onTriggerEvent?.(event);
    } catch (error) {
      options.diagnose(
        `Could not publish "${event.kind}" for workflow "${event.workflowId}".`,
        error,
      );
    }
  }

  const triggerStorage = options.storage ?? new MemoryStorage();
  const triggers = createWorkflowTriggerSupervisor({
    fire: fireTrigger,
    diagnose: options.diagnose,
    storage: triggerStorage,
    nowISO: () => options.runtime.clock.nowISO(),
    timers: options.runtime.timers,
    // A retry's attempt, a timer's or a caller's, takes the lock a reconcile already holds, and is
    // registered with the Bureau's deferred work, as an apply is, so a drain waits for it.
    exclusive: (work) => {
      const attempt = exclusive(work);
      track(
        attempt.then(
          () => undefined,
          () => undefined,
        ),
        'workflow-trigger-retry',
      );
      return attempt;
    },
    reportFailure: (plugin, workflow, message) =>
      options.onTriggerFailed?.(plugin, workflow, message),
    clearFailure: (plugin, workflow) => options.onTriggerRecovered?.(plugin, workflow),
    publish: publishTriggerEvent,
    lease:
      options.listenerLease === undefined
        ? undefined
        : createWorkflowTriggerLease({
            kv: options.listenerLease.kv,
            processLease: options.listenerLease.processLease,
            now: () => options.runtime.clock.now(),
            diagnose: options.diagnose,
          }),
  });

  /** What the contributed trigger of `listing` is doing; `null` unless it is a ready file's. */
  function withListener(listing: WorkflowListing): WorkflowFileListing {
    const kind = listing.state === 'ready' ? listing.triggerKind : null;
    return {
      ...listing,
      listener: kind === null ? null : (triggers.listener(listing.id, kind) ?? null),
    };
  }

  /** The identifiers a write is between claiming the hook origin of and listing the file for. */
  const writingOrigins = new Set<string>();

  /**
   * Hook origins left on record for a workflow whose file is gone while an instance of it was still
   * live. The record stays, because that instance's events are attributed through it, and goes at
   * the first reconcile that finds the workflow with no live instance or with a file again.
   */
  const orphanedOrigins = new Set<string>();

  /** Whether an instance of workflow `id` has not finished. */
  async function hasLiveInstances(id: string): Promise<boolean> {
    const page = await engine.list({
      type: weftNameOf(id),
      status: ['pending', 'running', 'suspended'],
      limit: 1,
    });
    return page.items.length > 0;
  }

  /**
   * Forget the hook origin of every workflow that has no file any more (COR-1952), so a file an
   * owner adds later under the identifier is not read as a hook's. A file removed by hand never
   * passes through a write, so this runs with every reconcile. A file listed as invalid or
   * unreadable still counts as there. A record is kept while an instance of its workflow is live
   * (see {@link orphanedOrigins}): the instance's `run.settled` is still read through it.
   */
  async function forgetVanishedHookOrigins(): Promise<void> {
    const origins = options.hookOrigins;
    if (origins === undefined) return;
    const present = new Set(catalog.list().map((listing) => listing.id));
    for (const id of await origins.workflowsWithOrigin()) {
      if (writingOrigins.has(id)) continue;
      if (present.has(id)) {
        // A file under an identifier whose old file went while it ran is the owner's.
        if (orphanedOrigins.delete(id)) await origins.clearWorkflow(id);
        continue;
      }
      if (await hasLiveInstances(id)) {
        orphanedOrigins.add(id);
        continue;
      }
      orphanedOrigins.delete(id);
      await origins.clearWorkflow(id);
    }
  }

  function desiredSchedules(): Map<string, DesiredWorkflowSchedule> {
    const desired = new Map<string, DesiredWorkflowSchedule>();
    for (const file of readyFiles()) {
      const schedule = scheduleOf(file);
      if (schedule !== undefined) desired.set(file.id, schedule);
    }
    return desired;
  }

  /**
   * The instances of workflow `id` that have not finished, by the `workflowVersion` each is pinned
   * to, with the earliest start of each version.
   */
  async function inFlightRuns(
    id: string,
  ): Promise<Map<string, { startedAt: number; runIds: string[] }>> {
    const byVersion = new Map<string, { startedAt: number; runIds: string[] }>();
    const type = weftNameOf(id);
    for (let offset = 0; ;) {
      const page = await engine.list({ type, status: [...IN_FLIGHT_STATUSES], limit: 100, offset });
      for (const summary of page.items) {
        const known = byVersion.get(summary.version);
        if (known === undefined) {
          byVersion.set(summary.version, { startedAt: summary.createdAt, runIds: [summary.id] });
        } else {
          known.startedAt = Math.min(known.startedAt, summary.createdAt);
          known.runIds.push(summary.id);
        }
      }
      offset += page.items.length;
      if (page.items.length === 0 || offset >= page.total) break;
    }
    return byVersion;
  }

  /**
   * How the bytes `file` holds reached the disk: a write through Bureau that is still in flight,
   * with its actor and surface, or a change Bureau found.
   */
  function attributionOf(file: ReadyWorkflowFile): WorkflowRevisionAttribution {
    const writer = writesInFlight.get(file.id)?.find((pending) => pending.hashes.has(file.hash));
    return writer === undefined
      ? { origin: 'file' }
      : { origin: 'write', actor: writer.actor, surface: writer.surface };
  }

  /**
   * The steps as written of the revision of workflow `id` at `workflowVersion`: the file's, when
   * it is the current one, else the newest saved version with that Weft version.
   */
  async function revisionOf(
    id: string,
    workflowVersion: string,
  ): Promise<WorkflowRevisionSteps | undefined> {
    const file = catalog.find(id);
    if (file?.version === workflowVersion) {
      return { workflow: id, title: file.title, steps: file.steps };
    }
    const records = await revisionLedger.list(id);
    const saved = records.findLast((record) => record.workflowVersion === workflowVersion);
    return saved === undefined
      ? undefined
      : { workflow: id, title: saved.content.title, steps: saved.content.steps };
  }

  /** Note what the engine now has registered: its types, and which steps of each revision are reviews. */
  async function noteRegistered(registered: readonly RegisteredWorkflowDocument[]): Promise<void> {
    for (const entry of registered) {
      registeredTypes.add(bureauNameOf(entry.name));
      const written = await revisionOf(bureauNameOf(entry.name), entry.workflowVersion);
      reviewStepsByRevision.set(
        reviewKey(entry.name, entry.workflowVersion),
        new Set(
          workflowFileStepsInCanonicalOrder(written?.steps ?? []).flatMap(({ step, index }) =>
            step['kind'] === 'await-signal' && step['review'] === true ? [index] : [],
          ),
        ),
      );
    }
  }

  /**
   * COR-2424 — register the revision `workflowVersion` of workflow `id` from its stored snapshot,
   * as `retained`, so a failed instance pinned to it can run on it again. A failed instance is not
   * in flight, so a boot does not register its revision when it is no longer the file's. Already
   * registered, it registers nothing. Refuses with `version-unavailable` when the snapshot is gone
   * or unreadable, no longer validates, or pins an activity or code workflow that is not loaded.
   */
  async function registerRevisionForRetry(
    id: string,
    workflowVersion: string,
    runId: string,
  ): Promise<void> {
    const document = await retryDocumentOf(id, workflowVersion, runId);
    await withRegistration(async () => {
      await noteRegistered(
        await registerBureauWorkflowDocuments(engine, registrationHost, {
          active: [],
          retained: [document],
        }),
      );
    });
  }

  /**
   * COR-2424 — the document of the revision `workflowVersion` of workflow `id`, read from its
   * stored snapshot, when an instance pinned to it can run on it again; otherwise the
   * `version-unavailable` refusal. It registers nothing, so asking changes nothing.
   */
  async function retryDocumentOf(
    id: string,
    workflowVersion: string,
    runId: string,
  ): Promise<WorkflowDocument> {
    const unavailable = (why: string): WorkflowRetryRefusedError =>
      new WorkflowRetryRefusedError(
        'version-unavailable',
        runId,
        `Run "${runId}" cannot run again on the version it ran (${workflowVersion}): ${why}.`,
      );
    let snapshot: WorkflowSnapshot | undefined;
    try {
      snapshot = await snapshots.load(id, workflowVersion);
    } catch (error) {
      throw unavailable(error instanceof Error ? error.message : String(error));
    }
    if (snapshot === undefined) throw unavailable('that version is no longer stored');
    const pin = unresolvedPin(snapshot.document);
    if (pin !== undefined) {
      throw unavailable(`it pins ${pinnedIdOf(pin)}, which is not loaded (${pin.reason})`);
    }
    let document: WorkflowDocument;
    try {
      document = validateBureauWorkflowDocument(snapshot.document, registrationHost, {
        allowCompensate: true,
      });
    } catch (error) {
      if (!(error instanceof WorkflowDocumentValidationError)) throw error;
      throw unavailable(`it no longer validates against this Bureau (${error.message})`);
    }
    return document;
  }

  /** COR-2424 — the retry requests of each instance this process is carrying out. */
  const retriesInFlight = new Map<string, Promise<void>>();

  /**
   * COR-2424 — the step a failed instance failed at, counted from 1, once the request names it and
   * it can run again; otherwise the refusal. `steps` are the steps as written of the version the
   * instance ran.
   */
  async function checkRetryStep(
    state: WorkflowState,
    steps: readonly WorkflowFileStep[],
    step: number,
  ): Promise<void> {
    const runId = state.id;
    const refuse = (code: WorkflowRetryRefusal, message: string): never => {
      throw new WorkflowRetryRefusedError(code, runId, message);
    };
    const total = canonicalStepCount(steps);
    if (!Number.isSafeInteger(step) || step < 1 || step > total) {
      refuse(
        'step-not-found',
        `Run "${runId}" has no step ${String(step)}: the version it ran has ${String(total)}.`,
      );
    }
    const code = errorCodeOf(state.errorStack);
    if (code !== null) {
      refuse(
        'step-not-retryable',
        code === 'review-rejected'
          ? `Run "${runId}" ended because a person rejected it at a review, which a retry would read again.`
          : `Run "${runId}" failed outside a step (${code}), so no step can run again.`,
      );
    }
    const failedIndex = failedStepIndexOf(await engine.getTimeline(runId));
    if (failedIndex === undefined) {
      refuse('step-not-retryable', `Run "${runId}" did not fail at a step.`);
    }
    const failedStep = failedIndex! + 1;
    if (step > failedStep) {
      refuse(
        'earlier-steps-incomplete',
        `Run "${runId}" failed at step ${String(failedStep)}, so the steps before step ${String(step)} did not all complete.`,
      );
    }
    if (step < failedStep) {
      refuse(
        'step-completed',
        `Step ${String(step)} of run "${runId}" completed; the run failed at step ${String(failedStep)}, the step a retry runs again.`,
      );
    }
    if (!isRetryableStep(steps, failedIndex!)) {
      refuse(
        'step-not-retryable',
        `Step ${String(step)} of run "${runId}" would fail the same way again: only an activity step outside a parallel step can run again.`,
      );
    }
  }

  /** COR-2424 — {@link BureauWorkflows.retryRun}, one request at a time per instance. */
  async function retryRunNow(
    runId: string,
    retryOptions: WorkflowRetryOptions,
  ): Promise<WorkflowRetryResult> {
    const state: WorkflowState | null | undefined = await engine.get(runId);
    if (state === null || state === undefined || !(await isWorkflowType(state.type))) {
      throw options.createError(`Workflow run "${runId}" does not exist`, 'NOT_FOUND');
    }
    const id = bureauNameOf(state.type);
    const workflowVersion = state.versionTuple.workflowVersion;
    const retryId = retryOptions.retryId ?? null;
    const answer = (step: number): WorkflowRetryResult => ({
      runId,
      step,
      workflowVersion,
      retryId,
    });
    const receipt = await retryReceipts.get(runId);
    // The same request again: it answers what it did, and finishes what it left partway.
    if (retryId !== null && receipt?.applied?.retryId === retryId) {
      return answer(receipt.applied.step);
    }
    const pending = retryId !== null && receipt?.pending?.retryId === retryId ? receipt : undefined;
    if (state.status !== 'failed') {
      const finished = pending?.pending ?? null;
      if (pending !== undefined && finished !== null) {
        await retryReceipts.put({ ...pending, pending: null, applied: finished });
        return answer(finished.step);
      }
      throw new WorkflowRetryRefusedError(
        'run-not-failed',
        runId,
        `Run "${runId}" is ${state.status}, not failed.`,
      );
    }
    // The same request again, after it reactivated the instance and the retried step failed again:
    // the instance is `failed` once more, but not by the failure this request targeted. It is
    // answered as the first request was and reactivates nothing.
    const targeted = pending?.pending?.failureAt;
    if (pending !== undefined && pending.pending !== null && targeted !== undefined) {
      if (state.updatedAt !== targeted) {
        await retryReceipts.put({ ...pending, pending: null, applied: pending.pending });
        return answer(pending.pending.step);
      }
    }
    const written = await revisionOf(id, workflowVersion);
    if (written === undefined) {
      throw new WorkflowRetryRefusedError(
        'version-unavailable',
        runId,
        `Run "${runId}" cannot run again: the steps of the version it ran (${workflowVersion}) are no longer recorded.`,
      );
    }
    // A request that names no step runs the step the instance failed at. An instance that failed
    // outside a step has none, and `checkRetryStep` refuses it in its own words.
    const step = retryOptions.step ?? (await failedStepNumber(runId)) ?? 1;
    await checkRetryStep(state, written.steps, step);
    await registerRevisionForRetry(id, workflowVersion, runId);
    // Recorded before the instance goes on, so the step that runs again reads it.
    if (retryOptions.startedBy !== undefined) {
      if (options.recordWords === undefined) {
        throw new Error('nothing records that a retry came from an API key');
      }
      await options.recordWords(runId, retryOptions.startedBy);
    }
    const request: WorkflowRetryRequest = {
      retryId,
      step,
      requestedAt: options.runtime.clock.nowISO(),
      failureAt: state.updatedAt,
    };
    const generation = pending?.generation ?? (receipt?.generation ?? 0) + 1;
    // Written before the engine reactivates the instance: a step that runs after it reads the
    // generation, and a crash between the two leaves the request for its repeat to finish.
    await retryReceipts.put({
      schemaVersion: 1,
      runId,
      generation,
      pending: request,
      applied: receipt?.applied ?? null,
    });
    // A refusal after the receipt was written leaves no request pending, so a later repeat of this
    // `retryId` is never answered as if it had reactivated the instance.
    const clearPending = (): Promise<void> =>
      retryReceipts.put({
        schemaVersion: 1,
        runId,
        generation,
        pending: null,
        applied: receipt?.applied ?? null,
      });
    let outcome: RetryFailedWorkflowResult;
    try {
      outcome = await engine.retryFailed(runId);
    } catch (error) {
      // The instance reactivated and only the resume failed: the request stays pending, so its
      // repeat finds it and is not refused as a request that never reactivated anything. Only an
      // instance still failed was left as it was.
      const after: WorkflowState | null | undefined = await engine.get(runId);
      if (after?.status === 'failed') await clearPending();
      if (error instanceof WorkflowRevisionUnavailableError) {
        // A refusal says nothing changed, so it is only true of an instance still failed. One that
        // reactivated before its resume failed is running again: that is a failure after the
        // change, which the caller must not answer by asking again as if nothing had happened.
        if (after?.status === 'failed') {
          throw new WorkflowRetryRefusedError(
            'version-unavailable',
            runId,
            `Run "${runId}" cannot run again on the version it ran: ${error.message}`,
          );
        }
        throw new Error(
          `Run "${runId}" was reactivated, but could not resume on the version it ran: ${error.message}`,
          { cause: error },
        );
      }
      throw error;
    }
    if (outcome.status !== 'retried') await clearPending();
    if (outcome.status === 'not-found') {
      throw options.createError(`Workflow run "${runId}" does not exist`, 'NOT_FOUND');
    }
    if (outcome.status === 'not-failed') {
      throw new WorkflowRetryRefusedError(
        'run-not-failed',
        runId,
        `Run "${runId}" is ${outcome.currentStatus}, not failed.`,
      );
    }
    if (outcome.status === 'no-checkpoint') {
      throw new WorkflowRetryRefusedError(
        'no-checkpoint',
        runId,
        `Run "${runId}" kept nothing to resume from, so a retry would run every step again.`,
      );
    }
    await retryReceipts.put({
      schemaVersion: 1,
      runId,
      generation,
      pending: null,
      applied: request,
    });
    return answer(step);
  }

  /** COR-2533 — the step `runId` failed at, counted from 1, or `undefined` when it failed outside one. */
  async function failedStepNumber(runId: string): Promise<number | undefined> {
    const index = failedStepIndexOf(await engine.getTimeline(runId));
    return index === undefined ? undefined : index + 1;
  }

  /**
   * COR-2533 — {@link BureauWorkflows.retryableStep}: the checks a retry makes before it changes
   * anything, with the step it would run, and nothing written.
   */
  async function retryableStepNow(runId: string): Promise<number | undefined> {
    const state: WorkflowState | null | undefined = await engine.get(runId);
    if (
      state === null ||
      state === undefined ||
      state.status !== 'failed' ||
      !(await isWorkflowType(state.type))
    ) {
      return undefined;
    }
    const id = bureauNameOf(state.type);
    const workflowVersion = state.versionTuple.workflowVersion;
    const written = await revisionOf(id, workflowVersion);
    const step = await failedStepNumber(runId);
    if (written === undefined || step === undefined) return undefined;
    try {
      await checkRetryStep(state, written.steps, step);
      await retryDocumentOf(id, workflowVersion, runId);
    } catch (error) {
      if (error instanceof WorkflowRetryRefusedError) return undefined;
      throw error;
    }
    return step;
  }

  /**
   * COR-2424 — the `outputName` of the revision of workflow `id` at `workflowVersion`: the file's,
   * when it is the current one, else the newest saved version with that Weft version (an output
   * name, like a title, leaves the Weft version as it was, so the newest save of it wins).
   */
  async function outputNameOf(id: string, workflowVersion: string): Promise<string | null> {
    const file = catalog.find(id);
    if (file?.version === workflowVersion) return file.outputName;
    const records = await revisionLedger.list(id);
    const saved = records.findLast((record) => record.workflowVersion === workflowVersion);
    return saved?.content.outputName ?? null;
  }

  /** Register the files' documents, and the older revisions that still have an instance in flight. */
  async function register(retained: readonly WorkflowDocument[]): Promise<void> {
    const files = readyFiles();
    // The snapshot first: a revision never reaches the engine without one behind it.
    for (const file of files) await snapshots.ensure(file.id, file.document);
    // Each file's version too, before the engine runs it, so a run never starts on an unrecorded one.
    for (const file of files) await revisionLedger.observe(file, attributionOf(file));
    await withRegistration(async () => {
      try {
        const registered: readonly RegisteredWorkflowDocument[] =
          await registerBureauWorkflowDocuments(engine, registrationHost, {
            active: files.map((file) => file.document),
            retained,
          });
        await noteRegistered(registered);
        appliedFiles = new Map(files.map((file) => [file.id, file]));
        registrationFailure = undefined;
      } catch (error) {
        // Weft activates the documents one at a time, so some may be active and others not: until
        // a registration succeeds, no fire may trust `appliedFiles`.
        registrationFailure = error;
        throw error;
      }
    });
  }

  /** Whether `id` is the name of a workflow the engine has from code, not one Bureau registered. */
  const isCodeName = (id: string): boolean =>
    engine.getWorkflowDefinition(weftNameOf(id)) !== undefined && !registeredTypes.has(id);

  /**
   * The first activity or child workflow `document` pins that is not loaded at the pinned version,
   * or `undefined`. A pinned child is held to exactly the version it was pinned at, as an activity
   * is (COR-2246).
   */
  function unresolvedPin(document: WorkflowDocument): WorkflowRunPinProblem | undefined {
    for (const [handler, version] of Object.entries(document.activityVersions ?? {})) {
      const resolution = contributions.resolveActivity(handler, version);
      if (!resolution.ok) {
        return {
          reason: resolution.reason,
          activity: formatVersionedId(handler, version),
          availableVersions: resolution.availableVersions,
        };
      }
    }
    for (const [name, version] of Object.entries(document.workflowVersions ?? {})) {
      const resolution = contributions.resolveWorkflow(name, version);
      if (!resolution.ok) {
        return {
          reason: resolution.reason,
          workflow: formatVersionedId(name, version),
          availableVersions: resolution.availableVersions,
        };
      }
    }
    return undefined;
  }

  /**
   * What startup does about the in-flight instances of the workflow files: the stored documents of
   * the revisions that are not any file's current one, to register as `retained`, and the
   * instances Bureau cannot register a revision for at all.
   *
   * An instance whose type has no registration makes the engine's default `recoverAll()` refuse
   * the whole batch, so one such instance would strand every durable run in the store on every
   * boot. Each is therefore cancelled (see {@link cancelUnrecoverable}) before the engine
   * recovers, with a reason an operator can read. This is the first line of defence: Bureau also
   * recovers with `acknowledgeUnknownWorkflowTypes`, which skips and reports what has no trace
   * here at all (COR-1583).
   */
  async function planRecovery(): Promise<{
    retained: { id: string; version: string; document: WorkflowDocument }[];
    unrecoverable: Unrecoverable[];
  }> {
    const identifiers = new Set([
      ...catalog.list().map((listing) => listing.id),
      ...(await snapshots.identifiers()),
    ]);
    const retained: { id: string; version: string; document: WorkflowDocument }[] = [];
    const unrecoverable: Unrecoverable[] = [];
    for (const id of identifiers) {
      const current = catalog.find(id)?.version;
      const collides = isCodeName(id);
      // When the name is a code workflow's, only an instance pinned to a revision Bureau stored is
      // Bureau's; the code workflow's own instances are left alone.
      const storedRevisions = collides ? await snapshots.snapshotsOf(id) : [];
      const stored = collides
        ? new Set(storedRevisions.map((snapshot) => snapshot.workflowVersion))
        : undefined;
      const inFlight = await inFlightRuns(id);
      const retainedBefore = retained.length;
      const unrecoverableBefore = unrecoverable.length;
      let leftAlone = false;
      for (const [version, { startedAt, runIds }] of inFlight) {
        if (stored !== undefined && !stored.has(version)) continue;
        // An instance that started before a crash can have lost its history stamp: restore it.
        await snapshots.stampRun(id, version, new Date(startedAt).toISOString());
        if (version === current) continue;
        const cannot = (reason: string): void => {
          unrecoverable.push({ id, workflowVersion: version, runIds, reason });
        };
        if (collides) {
          cannot(`workflow "${id}" is now the name of a code-defined workflow`);
          continue;
        }
        let snapshot: WorkflowSnapshot | undefined;
        try {
          snapshot = await snapshots.load(id, version);
        } catch (error) {
          if (error instanceof WorkflowSnapshotError && error.unrecognizedKeys) {
            // A newer Bureau wrote this revision: its instances are that Bureau's to resume, and
            // cancelling them here would end runs this Bureau cannot even read (COR-1927).
            leftAlone = true;
            options.diagnose(
              `The stored revision ${version} of workflow "${id}" has a key this Bureau does not know, so its ${String(runIds.length)} instance(s) in flight are left as they are: ${error.message}`,
              undefined,
            );
            continue;
          }
          cannot(
            `the stored revision ${version} of workflow "${id}" cannot be used (${error instanceof Error ? error.message : String(error)})`,
          );
          continue;
        }
        if (snapshot === undefined) {
          cannot(`the revision ${version} of workflow "${id}" is not stored`);
          continue;
        }
        const pin = unresolvedPin(snapshot.document);
        if (pin !== undefined) {
          unrecoverable.push({
            id,
            workflowVersion: version,
            runIds,
            reason: `the stored revision ${version} of workflow "${id}" pins ${pin.activity === undefined ? 'the workflow' : 'the activity'} ${pinnedIdOf(pin)}, which is not loaded (${pin.reason}${pin.availableVersions.length === 0 ? '' : `; loaded: ${pin.availableVersions.join(', ')}`})`,
            pin,
          });
          continue;
        }
        try {
          retained.push({
            id,
            version,
            // Already registered, with runs in flight: it keeps the activities it was written
            // against, `compensate` included (O14).
            document: validateBureauWorkflowDocument(snapshot.document, registrationHost, {
              allowCompensate: true,
            }),
          });
        } catch (error) {
          if (!(error instanceof WorkflowDocumentValidationError)) throw error;
          if (triggerHasUnrecognizedKeys(snapshot.document.trigger)) {
            // The stored trigger carries an option a newer Bureau added: its instances are that
            // Bureau's to resume, as with an unrecognized key in the snapshot itself (COR-1927).
            leftAlone = true;
            options.diagnose(
              `The stored revision ${version} of workflow "${id}" has a trigger key this Bureau does not know, so its ${String(runIds.length)} instance(s) in flight are left as they are: ${error.message}`,
              undefined,
            );
            continue;
          }
          cannot(
            `the stored revision ${version} of workflow "${id}" no longer validates against this Bureau (${error.message})`,
          );
        }
      }
      if (leftAlone && current === undefined) {
        // No file of this workflow is readable here, so registering an older revision of it would
        // have the engine fail the instances pinned to the one this Bureau cannot read. Register
        // nothing and cancel nothing: the engine skips and reports a type it has no trace of, and a
        // Bureau that reads the workflow resumes every instance.
        retained.length = retainedBefore;
        unrecoverable.length = unrecoverableBefore;
      }
    }
    return { retained, unrecoverable };
  }

  /**
   * Cancel every instance in `unrecoverable` through the engine, which accepts a stored instance
   * that has not been recovered. The reason is recorded first, so a crash between the two leaves
   * the instance to be cancelled again at the next boot, and each cancellation is reported as an
   * error naming the instance, the workflow, and why. The instance stays readable through
   * `bureau.workflows.runs.*`, ending `cancelled` with that reason.
   */
  async function cancelUnrecoverable(unrecoverable: readonly Unrecoverable[]): Promise<void> {
    for (const entry of unrecoverable) {
      for (const runId of entry.runIds) {
        const reason = `Canceled at startup because it cannot resume: ${entry.reason}.`;
        try {
          await snapshots.recordCancellation({
            schemaVersion: 1,
            runId,
            id: entry.id,
            workflowVersion: entry.workflowVersion,
            reason,
            ...(entry.pin === undefined ? {} : { pin: entry.pin }),
            cancelledAt: options.runtime.clock.nowISO(),
          });
          await engine.cancel(runId);
          if (entry.pin !== undefined) options.onPinnedUnavailable?.(pinnedIdOf(entry.pin), runId);
          options.diagnose(
            `Canceled instance "${runId}" of workflow "${entry.id}": ${entry.reason}.`,
            undefined,
          );
        } catch (error) {
          options.diagnose(
            `Could not cancel instance "${runId}" of workflow "${entry.id}", which cannot resume (${entry.reason}); recovery of the engine may refuse it.`,
            error,
          );
        }
      }
    }
  }

  /** The failure of the latest apply, until a later one succeeds. */
  let applyFailure: unknown;
  /** Whether the engine may be behind the files, so that the next rescan applies them again. */
  let applyPending = false;
  let applyQueued = false;

  async function applyChange(): Promise<void> {
    applyQueued = false;
    if (closed) return;
    try {
      await register([]);
      await reconcileSchedules();
      applyFailure = undefined;
      applyPending = false;
    } catch (error) {
      applyFailure = error;
      applyPending = true;
      options.diagnose('Could not bring the engine in line with the workflow files.', error);
    }
  }

  /** Queue one apply behind the work in progress, unless one is already queued. */
  function queueApply(): void {
    if (applyQueued || closed) return;
    applyQueued = true;
    track(exclusive(applyChange), 'workflow-files-apply');
  }

  /** Wait for whatever the last change started. */
  async function settled(): Promise<void> {
    await applyTail;
    await Promise.allSettled(pendingStamps);
  }

  let stopListening: (() => void) | undefined;
  const onStarted = (event: Event): void => {
    const { workflowId, workflowType } = event as Event & {
      workflowId: string;
      workflowType: string;
    };
    const id = bureauNameOf(workflowType);
    if (!registeredTypes.has(id)) return;
    track(recordContributors(workflowId), 'workflow-run-contributors');
    const stamp = (async () => {
      const state = await engine.get(workflowId);
      if (state === null || state === undefined) return;
      await snapshots.stampRun(
        id,
        state.versionTuple.workflowVersion,
        new Date(state.createdAt).toISOString(),
      );
    })().catch((error: unknown) => {
      options.diagnose(`Could not record that workflow "${id}" ran.`, error);
    });
    pendingStamps.add(stamp);
    void stamp.finally(() => pendingStamps.delete(stamp));
    track(stamp, 'workflow-run-stamp');
  };

  /**
   * The pin of a run of a plugin's code workflow that is no longer loaded (its plugin is disabled
   * or gone): `missing`, since no version of it is. A run of an unregistered type is left as it
   * is, as it always was, so it resumes when the plugin returns at the version it began on; it is
   * never resumed on another (O2). `undefined` for any type that is loaded or is a workflow file's.
   */
  async function missingCodePin(
    type: string,
    version: string,
  ): Promise<WorkflowRunPinProblem | undefined> {
    if (!isMappedWeftName(type) || engine.getWorkflowDefinition(type) !== undefined) {
      return undefined;
    }
    const id = bureauNameOf(type);
    if (registeredTypes.has(id)) return undefined;
    const known = await snapshots.identifiers();
    if (known.includes(id)) return undefined;
    return { reason: 'missing', workflow: formatVersionedId(id, version), availableVersions: [] };
  }

  /** Reports each in-flight run of a code workflow that is not loaded, so its plugin lists it. */
  async function reportMissingCodeRuns(): Promise<void> {
    try {
      for (let offset = 0; offset < 10_000;) {
        const page = await engine.list({ status: [...IN_FLIGHT_STATUSES], limit: 100, offset });
        for (const run of page.items) {
          const pin = await missingCodePin(run.type, run.version);
          if (pin === undefined) continue;
          options.onPinnedUnavailable?.(pinnedIdOf(pin), run.id);
          options.diagnose(
            `Instance "${run.id}" of the code workflow "${bureauNameOf(run.type)}" is waiting: no version of it is loaded (its plugin is disabled or gone). It resumes when the plugin returns at version ${run.version}.`,
            undefined,
          );
        }
        offset += page.items.length;
        if (page.items.length === 0 || offset >= page.total) break;
      }
    } catch (error) {
      options.diagnose('Could not look for runs of code workflows that are not loaded.', error);
    }
  }

  async function start(): Promise<WorkflowStartReport> {
    if (started) return { retained: [] };
    started = true;
    // Listening begins before the first scan: a change that lands while startup is still talking to
    // the engine would otherwise be consumed by a scan nobody was told about, and the engine would
    // not hear of it until some other file changed. The scan the startup itself triggers queues one
    // redundant `applyChange` behind it; registering the same documents again changes nothing.
    engine.addEventListener('workflow:started', onStarted);
    const unsubscribe = catalog.onChange((change) => {
      queueApply();
      // COR-3421: a file that went has no editor. Queued with its writes, ahead of any that makes
      // it again.
      for (const id of change.removed) {
        const forgotten = serializedPerWorkflow(id, async () => {
          if (catalog.list().some((listing) => listing.id === id)) return;
          await workflowEditors.forget(id);
        }).catch((error: unknown) =>
          options.diagnose(`Could not forget who saved "${id}".`, error),
        );
        track(forgotten, 'workflow-editor-forget');
      }
    });
    stopListening = () => {
      engine.removeEventListener('workflow:started', onStarted);
      unsubscribe();
    };
    return exclusive(async () => {
      await catalog.refresh();
      // A code workflow and a file of one identifier cannot both be started by that identifier: a
      // startup error naming both. A file that comes to clash on a later rescan is listed
      // `invalid` with `shadows-code-workflow` and the code workflow keeps running (O1).
      for (const code of codeWorkflows.values()) {
        if (catalog.list().some((listing) => listing.id === code.id)) {
          throw new TypeError(
            `The code workflow "${code.id}" of plugin "${code.plugin}" and the workflow file "${code.id}" share one identifier; rename or remove the file.`,
          );
        }
      }
      await reportMissingCodeRuns();
      const { retained, unrecoverable } = await planRecovery();
      await register(retained.map((entry) => entry.document));
      await cancelUnrecoverable(unrecoverable);
      await reconcileSchedules();
      return {
        retained: retained.map((entry) => ({ id: entry.id, workflowVersion: entry.version })),
      };
    });
  }

  async function liveSchedule(id: string): Promise<WorkflowDetail['schedule']> {
    for (let offset = 0; ;) {
      const page = await engine.listSchedules({ status: ['active', 'paused'], limit: 100, offset });
      for (const summary of page.items) {
        if (parseWorkflowScheduleId(summary.id)?.identifier !== id) continue;
        return {
          id: summary.id,
          status: summary.status as 'active' | 'paused',
          nextFireAt:
            summary.nextFireAt === null ? null : new Date(summary.nextFireAt).toISOString(),
        };
      }
      offset += page.items.length;
      if (page.items.length === 0 || offset >= page.total) return null;
    }
  }

  async function summarize(state: {
    id: string;
    type: string;
    status: WorkflowStatus;
    version: string;
    createdAt: number;
    updatedAt: number;
    tags?: readonly string[] | undefined;
    input?: unknown;
  }): Promise<WorkflowRunSummary> {
    // COR-2546: the origin a Bureau start declared, never one a schedule's caller wrote.
    const { origin, scheduleId, scheduleManual } = await startOfRun(engine, state);
    return {
      id: state.id,
      workflow: bureauNameOf(state.type),
      workflowVersion: state.version,
      status: state.status,
      createdAt: new Date(state.createdAt).toISOString(),
      updatedAt: new Date(state.updatedAt).toISOString(),
      origin,
      schedule: scheduleId === null ? null : { id: scheduleId, manual: scheduleManual === true },
      steps: null,
      awaitingSignal: null,
      failure: null,
    };
  }

  /** The progress a workflow list and detail show for the revision a run actually used. */
  async function progressOf(
    runId: string,
    type: string,
    workflowVersion: string,
    state: WorkflowState | null | undefined,
  ): Promise<Pick<WorkflowRunSummary, 'steps' | 'awaitingSignal' | 'failure'>> {
    if (state === null || state === undefined) {
      return { steps: null, awaitingSignal: null, failure: null };
    }

    const revision = await revisionOf(bureauNameOf(type), workflowVersion);
    const total =
      revision === undefined ? undefined : workflowFileStepsInCanonicalOrder(revision.steps).length;
    const events =
      total === undefined || state.status === 'completed'
        ? undefined
        : await engine.getEvents(runId);
    const latestStep = events?.findLast((event) => event.type === 'file-workflow:step-started');
    const index = latestStep?.data['step'];
    const at =
      total === undefined
        ? null
        : state.status === 'completed'
          ? total
          : typeof index === 'number' && Number.isSafeInteger(index) && index >= 0
            ? index + 1
            : null;
    const unfinished = IN_FLIGHT_STATUSES.includes(state.status);
    const failed = state.status === 'failed' || state.status === 'timed-out';

    return {
      steps: total === undefined ? null : { total, at },
      awaitingSignal: unfinished ? (state.waitingForSignals?.[0] ?? null) : null,
      failure: failed && state.error !== undefined ? state.error.slice(0, 1000) : null,
    };
  }

  const HISTORY_EVENT_TYPES = new Set([
    'file-workflow:step-started',
    'file-workflow:step-completed',
    'file-workflow:activity-started',
    'file-workflow:activity-completed',
    'file-workflow:signal-waiting',
    'file-workflow:signal-received',
    'file-workflow:run-terminal',
  ]);

  function boundedSummary(value: unknown): string {
    const text =
      typeof value === 'string'
        ? value
        : typeof value === 'number'
          ? value.toString()
          : typeof value === 'boolean'
            ? value
              ? 'true'
              : 'false'
            : '';
    const bytes = new TextEncoder().encode(text);
    if (bytes.byteLength <= 256) return text;
    return new TextDecoder().decode(bytes.slice(0, 256));
  }

  function historyEventOf(event: WorkflowEvent): WorkflowRunHistoryEvent | undefined {
    if (!HISTORY_EVENT_TYPES.has(event.type)) return undefined;
    const data = event.data;
    const stepValue = data['step'];
    const step =
      typeof stepValue === 'number' || typeof stepValue === 'string' ? String(stepValue) : null;
    const summaryField = event.type.includes('activity')
      ? data['handler']
      : event.type.includes('signal')
        ? data['signal']
        : event.type === 'file-workflow:run-terminal'
          ? (data['message'] ?? data['status'])
          : data['kind'];
    return {
      type: event.type,
      timestamp: new Date(event.timestamp).toISOString(),
      step,
      summary: boundedSummary(summaryField),
    };
  }

  /** Read retained runs up to the shared history limit and report whether the scan reached the end. */
  async function readRetainedRunHistory(id: string) {
    const runs: WorkflowSummary[] = [];
    let total: number | undefined;
    for (let offset = 0; offset < RUNS_READ_LIMIT_PER_WORKFLOW;) {
      const limit = Math.min(100, RUNS_READ_LIMIT_PER_WORKFLOW - offset);
      const page = await engine.list({ type: weftNameOf(id), limit, offset });
      if (total !== undefined && page.total !== total) break;
      total = page.total;
      runs.push(...page.items);
      offset += page.items.length;
      if (offset >= total) {
        // A new or pruned run can shift the offsets between otherwise valid pages.
        const distinct = new Set(runs.map((run) => run.id));
        return { runs, complete: distinct.size === runs.length };
      }
      if (page.items.length === 0) break;
    }
    return { runs, complete: false };
  }

  /** Stamp the observed run times for each stored revision; report totals after a complete scan. */
  async function syncRunHistory(
    id: string,
  ): Promise<ReadonlyMap<string, WorkflowHistoryRuns> | undefined> {
    const scan = await readRetainedRunHistory(id);
    const bounds = new Map<string, { count: number; first: number; last: number }>();
    for (const summary of scan.runs) {
      const known = bounds.get(summary.version);
      bounds.set(summary.version, {
        count: (known?.count ?? 0) + 1,
        first: Math.min(known?.first ?? summary.createdAt, summary.createdAt),
        last: Math.max(known?.last ?? summary.createdAt, summary.createdAt),
      });
    }
    const runs = new Map<string, WorkflowHistoryRuns>();
    for (const [version, { count, first, last }] of bounds) {
      const firstRunAt = new Date(first).toISOString();
      const lastRunAt = new Date(last).toISOString();
      await snapshots.stampRun(id, version, firstRunAt);
      if (last !== first) await snapshots.stampRun(id, version, lastRunAt);
      runs.set(version, { count, firstRunAt, lastRunAt });
    }
    return scan.complete ? runs : undefined;
  }

  async function knownTypes(): Promise<string[]> {
    return [
      ...new Set([
        ...catalog.list().map((listing) => listing.id),
        ...(await snapshots.identifiers()),
        ...codeWorkflows.keys(),
      ]),
    ].toSorted();
  }

  /**
   * Whether `type`, an identifier or the engine's name for one, is a workflow file's or a plugin's
   * code workflow, whose runs recovery leaves to the engine and the run readers show.
   */
  async function isWorkflowType(type: string): Promise<boolean> {
    const id = bureauNameOf(type);
    if (registeredTypes.has(id) || codeWorkflows.has(id)) return true;
    const stored = await snapshots.identifiers();
    return stored.includes(id);
  }

  /**
   * Append the entry for a write that changed a file. A write that changed nothing (a no-op update,
   * pausing a paused workflow) is not an event. The trail is best effort, so a failure to write it
   * is reported and never fails the write.
   */
  async function audit(
    type: WorkflowAuditType,
    result: WorkflowFileWriteResult,
    actor: string | undefined,
    previousHash: string | undefined,
  ): Promise<void> {
    if (options.audit === undefined) return;
    if (previousHash !== undefined && result.hash === previousHash) return;
    try {
      await options.audit({
        runId: auditTrailWorkflowOwnerId(result.id),
        type,
        detail: {
          id: result.id,
          hash: result.hash,
          ...(previousHash === undefined ? {} : { previousHash }),
        },
        ...(actor === undefined ? {} : { principal: actor }),
      });
    } catch (error) {
      options.diagnose(`Could not record the ${type} audit entry for "${result.id}".`, error);
    }
  }

  /**
   * The writes in flight, by workflow: each one's source (`undefined` for a write no plugin's tool
   * made) and the hashes of the bytes it has put on disk. The rescan a write causes reports its
   * change while the write is still in flight, and an owner can edit the file meanwhile. A change
   * is attributed to a plugin only when the bytes the rescan read are bytes that plugin's own write
   * made, never because a write of the same workflow was merely running (COR-1890).
   */
  const writesInFlight = new Map<
    string,
    {
      readonly source: string | undefined;
      readonly actor: string | undefined;
      readonly surface: TaskPersonSurface | undefined;
      readonly hashes: Set<string>;
    }[]
  >();

  /**
   * Records a write of workflow `id` by `source` until the returned function is called. `wrote` is
   * told the hash of each file the write puts on disk.
   */
  function attributeWrite(
    id: string | undefined,
    context: WorkflowWriteContext | undefined,
  ): { readonly wrote: (hash: string) => void; readonly stop: () => void } {
    if (id === undefined) return { wrote: () => {}, stop: () => {} };
    const entry = {
      source: context?.source,
      actor: context?.actor,
      surface: context?.surface,
      hashes: new Set<string>(),
    };
    writesInFlight.set(id, [...(writesInFlight.get(id) ?? []), entry]);
    return {
      wrote: (hash) => void entry.hashes.add(hash),
      stop: () => {
        const remaining = (writesInFlight.get(id) ?? []).filter((other) => other !== entry);
        if (remaining.length === 0) writesInFlight.delete(id);
        else writesInFlight.set(id, remaining);
      },
    };
  }

  /**
   * The one plugin whose own write made the bytes every workflow in `change` holds now, or
   * `undefined`. A removal is nobody's: no plugin tool deletes a workflow.
   */
  function sourceOfChange(change: DefinitionChange): string | undefined {
    const ids = [...change.added, ...change.changed];
    if (ids.length === 0 || change.removed.length > 0) return undefined;
    const current = new Map(catalog.list().map((listing) => [listing.id, listing.hash]));
    const sources = new Set<string | undefined>();
    for (const id of ids) {
      const hash = current.get(id);
      const writer =
        hash === undefined
          ? undefined
          : writesInFlight.get(id)?.find((pending) => pending.hashes.has(hash));
      sources.add(writer?.source);
    }
    const [only] = sources;
    return sources.size === 1 ? only : undefined;
  }

  /** The tail of the writes to each workflow that carries a hook origin, so two never interleave. */
  const writeTails = new Map<string, Promise<unknown>>();

  /**
   * Run `work` after every write to workflow `id` that is already waiting, and before any later one.
   * The hook origin is claimed, the file written and the claim rolled back inside one turn of it, so
   * a write that loses a hash check puts back the origin it read, which no other write changed in
   * between. Without an `id` it just runs.
   */
  async function serializedPerWorkflow<T>(
    id: string | undefined,
    work: () => Promise<T>,
  ): Promise<T> {
    if (id === undefined) return work();
    const run = (writeTails.get(id) ?? Promise.resolve()).then(work, work);
    const tail = run.catch(() => undefined);
    writeTails.set(id, tail);
    try {
      return await run;
    } finally {
      if (writeTails.get(id) === tail) writeTails.delete(id);
    }
  }

  /**
   * Put the hook that started the writing run on the file's schedule (COR-1952) before the file is
   * written, so the file's schedule cannot be applied, and fire, before its origin is readable. A
   * file created without a hook's origin clears any a previous file under the identifier left; an
   * update without one keeps what is there. A `create` of an identifier that already has a file
   * leaves the record alone, because it will be refused and the file keeps its own origin.
   * Returns what puts the record back as it was, for a write that then fails.
   */
  async function claimHookOrigin(
    type: WorkflowAuditType,
    id: string | undefined,
    hookOrigin: string | undefined,
  ): Promise<() => Promise<void>> {
    const origins = options.hookOrigins;
    const unchanged = async (): Promise<void> => {};
    if (origins === undefined || id === undefined) return unchanged;
    // A file written under the identifier again is no longer one whose record is waiting to go.
    orphanedOrigins.delete(id);
    if (type === 'workflow.created') {
      if (catalog.list().some((listing) => listing.id === id)) return unchanged;
    } else if (type !== 'workflow.updated' || hookOrigin === undefined) {
      return unchanged;
    }
    const prior = await origins.hookOfWorkflow(id);
    if (prior === hookOrigin) return unchanged;
    if (hookOrigin === undefined) await origins.clearWorkflow(id);
    else await origins.recordWorkflow(id, hookOrigin);
    return async () => {
      if (prior === undefined) await origins.clearWorkflow(id);
      else await origins.recordWorkflow(id, prior);
    };
  }

  /**
   * Run a write to a workflow file, record it, and wait until the engine and the schedules have
   * followed it. A write whose apply failed is reported as a failure, because the file now says
   * one thing and the engine another; the next rescan applies it again. The audit entry is written
   * either way, because the file did change.
   *
   * `previousHash` is the hash the write was guarded by, so a write that left the bytes as they
   * were records nothing; `create` and `delete` have none and always record.
   */
  async function write(
    type: WorkflowAuditType,
    context: WorkflowWriteContext | undefined,
    previousHash: string | undefined,
    work: (onWritten: (hash: string) => void) => Promise<WorkflowFileWriteResult>,
    id?: string,
    // The workflow a write names for attribution when it takes no serialization (pause, resume).
    attributedId: string | undefined = id,
  ): Promise<WorkflowFileWriteResult> {
    const attribution = attributeWrite(attributedId, context);
    try {
      return await writeAttributed(type, context, previousHash, () => work(attribution.wrote), id);
    } finally {
      attribution.stop();
    }
  }

  function contentDigestOf(id: string): string | undefined {
    const file = catalog.find(id);
    return file === undefined ? undefined : workflowContentDigest(file);
  }

  /**
   * COR-3421 — who a write is by, read before its first await: the caller owns `context`. A rename
   * cutover's rewrite of a reference keeps the editor the file had.
   */
  function writerOf(context: WorkflowWriteContext | undefined) {
    const keeps = context !== undefined && options.keepsEditor?.(context) === true;
    const by = { actor: context?.actor, startedBy: context?.startedBy };
    return { keeps, editor: keeps ? undefined : editorOfActor(context?.actor), by };
  }

  /**
   * Records what `writer` counts as, before a write of workflow `id` that changes what the file does
   * or switches it on. Any other write leaves the file whose it is, and so does a rename cutover's.
   */
  function recordingStarter(
    id: string,
    writer: ReturnType<typeof writerOf>,
  ): Required<Pick<WorkflowWriteObserver, 'beforeWrite'>> {
    return {
      beforeWrite: async ({ before, after }) => {
        const held = before && revisionContentOf(before);
        const content = revisionContentOf(after);
        const switchesOn = before?.paused === true && !after.paused;
        const same = held !== undefined && filesDoTheSame(held, content);
        if (same && (writer.keeps || !switchesOn)) return async () => {};
        if (writer.keeps && held !== undefined) {
          const kept = await fileStarters.read(id, held);
          return fileStarters.save(id, content, kept?.startedBy);
        }
        const starter = await starterOfWriter(writer.by, options.runStarter);
        return fileStarters.save(id, content, starter);
      },
    };
  }

  /**
   * COR-3421 — runs a write of workflow `id` and records who made the content it put on disk. A
   * write that changes nothing that makes a version keeps the editor. `work` wraps the file write
   * in `wrote`, which reads the content it replaces and, once the source has taken the write, the
   * hash it wrote.
   */
  async function recordingEditor<T>(
    id: string,
    writer: ReturnType<typeof writerOf>,
    creating: boolean,
    work: (
      wrote: <R extends { readonly hash: string }>(
        onWritten: (hash: string) => void,
        run: (told: (hash: string) => void) => Promise<R>,
      ) => Promise<R>,
    ) => Promise<T>,
  ): Promise<T> {
    const { keeps } = writer;
    let editor: StoredDefinitionEditor | undefined = writer.editor;
    let before: string | undefined;
    let written: string | undefined;
    try {
      return await work(async (onWritten, run) => {
        before = contentDigestOf(id);
        // A file made again with the content of one that is gone is its maker's, not the last one's.
        if (creating && before === undefined) await workflowEditors.forget(id);
        if (keeps && before !== undefined) editor = await workflowEditors.read(id, before);
        // The hash is told ahead of the source write, which may still be refused: only a write
        // that was attempted and then answered is this caller's.
        let attempted = false;
        const result = await run((hash) => {
          attempted = true;
          onWritten(hash);
        });
        if (attempted) written = result.hash;
        return result;
      });
    } finally {
      // Also after a failed apply: the file changed. A file another hand changed since is not mine.
      const file = catalog.find(id);
      const after = contentDigestOf(id);
      if (written !== undefined && file?.hash === written && after !== undefined) {
        if (after !== before) {
          await workflowEditors
            .record(id, after, editor)
            .catch((error: unknown) =>
              options.diagnose(`Could not record who saved "${id}".`, error),
            );
        }
      }
    }
  }

  /** COR-3421 — who last edited workflow `id`, or its saved version at `workflowVersion`. */
  async function editorOfWorkflow(id: string, workflowVersion?: string): Promise<DefinitionEditor> {
    if (codeWorkflows.has(id)) return DEPLOYMENT_EDITOR;
    const digest = contentDigestOf(id);
    // Only a plugin's read-only layer holds a file named `plugin:name`.
    if (digest !== undefined && isNamespacedIdentifier(id)) return DEPLOYMENT_EDITOR;
    if (workflowVersion === undefined && digest === undefined) return UNKNOWN_EDITOR;
    return (await workflowEditors.read(id, digest, workflowVersion)) ?? UNKNOWN_EDITOR;
  }

  /**
   * COR-3422 — the editors of the revision of workflow `id` registered as `workflowVersion`, or
   * `undefined` when they are not all known. A file's own schedule is written in the file, so its
   * editors are among them.
   */
  async function editorsOfRevision(
    id: string,
    workflowVersion: string,
  ): Promise<readonly DefinitionEditor[] | undefined> {
    if (codeWorkflows.has(id) || isNamespacedIdentifier(id)) return [DEPLOYMENT_EDITOR];
    const current = catalog.find(id);
    return workflowEditors.readRegistered(
      id,
      workflowVersion,
      current?.version === workflowVersion ? contentDigestOf(id) : undefined,
    );
  }

  async function recordContributors(runId: string, ancestors = 0): Promise<void> {
    const contributors = options.contributors;
    if (contributors === undefined || ancestors > 64) return;
    try {
      const state = await engine.get(runId);
      // Only a workflow of Bureau's: another run's record is written where it starts.
      if (state === null || !(await isWorkflowType(state.type))) return;
      const id = bureauNameOf(state.type);
      const { origin, scheduleId, scheduleManual } = await startOfRun(engine, state);
      const parentRunId = origin?.kind === 'agent-run' ? origin.runId : state.parentWorkflowId;
      if (parentRunId !== undefined) await recordContributors(parentRunId, ancestors + 1);
      await contributors.complete(
        runId,
        async () => {
          // A person who ran a schedule by hand is not recorded, nor is the editor of a schedule
          // that is not the file's own.
          if (
            scheduleId !== null &&
            (scheduleManual === true || parseWorkflowScheduleId(scheduleId)?.identifier !== id)
          ) {
            return undefined;
          }
          return contributors.editorContribution(
            await editorsOfRevision(id, state.versionTuple.workflowVersion),
            runId,
          );
        },
        // A run Bureau started has its pending record already; these have no start of Bureau's.
        {
          instance: state.createdAt,
          createIfAbsent: scheduleId !== null || state.parentWorkflowId !== undefined,
          parentRunId,
        },
      );
    } catch (error) {
      options.diagnose(`Could not record who shaped workflow instance "${runId}".`, error);
    }
  }

  /**
   * COR-3422 — starts an instance under an id chosen here, with `starter` recorded under it first,
   * so it is never without its starter's record once it can act.
   */
  async function startRecorded(
    type: string,
    trigger: unknown,
    startOptions: Parameters<typeof engine.start>[2],
    starter: () => Promise<Contribution>,
    // Recording is awaited after the caller's own check, so it is made again right before the
    // engine is told to start: it throws what the caller's check would.
    stillStartable: () => void,
  ): ReturnType<typeof engine.start> {
    const contributors = options.contributors;
    if (contributors === undefined) return engine.start(type, trigger, startOptions);
    const key = startOptions?.idempotencyKey;
    if (key !== undefined) {
      return startUnderKey(type, trigger, startOptions, key, starter, stillStartable);
    }
    // Once for each start: a host's generator may answer an identifier another instance holds.
    const runId =
      options.generateWorkflowId?.() ?? options.runtime.identifiers.next('workflow-run');
    const held = await lookUp(() => engine.get(runId));
    // That instance's record is its own, and the engine refuses this start.
    if (held !== null && held !== undefined) {
      stillStartable();
      return engine.start(type, trigger, { ...startOptions, id: runId });
    }
    // With the engine unread, a record under this id may be anyone's: not fully known.
    const made = await contributors.beginPending(
      runId,
      held === undefined ? undefined : await starter(),
    );
    let handle: Awaited<ReturnType<typeof engine.start>>;
    try {
      stillStartable();
      handle = await engine.start(type, trigger, { ...startOptions, id: runId });
    } catch (error) {
      if (made) await contributors.forget(runId);
      throw error;
    }
    await recordContributors(runId);
    return handle;
  }

  /**
   * COR-3422 — a read of the engine made only for the record, which never stops a start: one that
   * fails answers `undefined`, and the instance then reads as not fully known.
   */
  async function lookUp<Value>(read: () => Promise<Value>): Promise<Value | undefined> {
    try {
      return await read();
    } catch (error) {
      options.diagnose(
        'Could not read the engine to record who shaped a workflow instance.',
        error,
      );
      return undefined;
    }
  }

  /**
   * COR-3422 — {@link startRecorded} for a start under an idempotency key, which the engine gives
   * its own id: `starter` is recorded once the engine answers, and only on an instance this start
   * may have created. One an earlier start created keeps the record it has, or has none. Nothing
   * waits for that record: a step or child of the instance launched before it is stored is not
   * known.
   */
  async function startUnderKey(
    type: string,
    trigger: unknown,
    startOptions: Parameters<typeof engine.start>[2],
    key: string,
    starter: () => Promise<Contribution>,
    stillStartable: () => void,
  ): ReturnType<typeof engine.start> {
    const people = await starter();
    const earlier = await lookUp(() => engine.getByIdempotencyKey(key));
    stillStartable();
    const handle = await engine.start(type, trigger, startOptions);
    // Not known to have made it: nothing is recorded, and it reads as not fully known.
    if (earlier !== null) return handle;
    const state = await lookUp(() => engine.get(handle.id));
    if (state !== null && state !== undefined) {
      await options.contributors?.beginPending(handle.id, people, state.createdAt);
    }
    await recordContributors(handle.id);
    return handle;
  }

  /** Whose words a start or a signal of `origin` carries: the caller's say, or its own run's record. */
  async function starterFrom(
    given: RunStarter | undefined,
    origin: TaskOrigin | undefined,
  ): Promise<RunStarter | undefined> {
    return (
      given ?? (origin?.kind === 'agent-run' ? await options.runStarter?.(origin.runId) : undefined)
    );
  }

  /** The tags of a start of `origin`, which say how it began. */
  async function starterTagsOf(
    given: RunStarter | undefined,
    origin: TaskOrigin | undefined,
  ): Promise<readonly string[]> {
    const startedBy = await starterFrom(given, origin);
    return startedBy === undefined ? [] : [runStarterTag(startedBy)];
  }

  /** The people the start of a run by `principal` names, for {@link startRecorded}. */
  const startedBy = (principal: string | undefined) => async (): Promise<Contribution> =>
    options.contributors === undefined
      ? undefined
      : options.contributors.starterContribution(principal, '');

  async function writeAttributed(
    type: WorkflowAuditType,
    context: WorkflowWriteContext | undefined,
    previousHash: string | undefined,
    work: () => Promise<WorkflowFileWriteResult>,
    id?: string,
  ): Promise<WorkflowFileWriteResult> {
    const result = await serializedPerWorkflow(id, async () => {
      const restoreHookOrigin = await claimHookOrigin(type, id, context?.hookOrigin);
      if (id !== undefined) writingOrigins.add(id);
      try {
        return await work();
      } catch (error) {
        await restoreHookOrigin();
        throw error;
      } finally {
        if (id !== undefined) writingOrigins.delete(id);
      }
    });
    await audit(type, result, context?.actor, previousHash);
    if (applyPending) queueApply();
    await settled();
    if (applyFailure !== undefined) throw new WorkflowApplyError(applyFailure);
    return result;
  }

  /** The identifiers of the running instances of workflow `id`, read before any is signalled. */
  async function runningInstances(id: string): Promise<string[]> {
    const identifiers: string[] = [];
    for (let offset = 0; ;) {
      const page = await engine.list({
        type: weftNameOf(id),
        status: ['running'],
        limit: 100,
        offset,
      });
      identifiers.push(...page.items.map((summary) => summary.id));
      offset += page.items.length;
      if (page.items.length === 0 || offset >= page.total) return identifiers;
    }
  }

  /**
   * Refuse, before any effect, a start whose trigger the engine could not take: one it cannot
   * encode, or one over its payload limit. `what` names the caller's part of it in the message.
   */
  function assertSendable(what: string, trigger: unknown): void {
    const limit = options.payloadMaximumBytes ?? null;
    let size: number;
    try {
      size = encode(trigger).byteLength;
    } catch (error) {
      throw options.createError(
        `The ${what} cannot be sent: ${error instanceof Error ? error.message : String(error)}`,
        'BAD_REQUEST',
      );
    }
    if (limit !== null && size > limit) {
      throw options.createError(
        `The ${what} is ${String(size)} bytes encoded, over the engine's ${String(limit)} byte limit.`,
        'BAD_REQUEST',
      );
    }
  }

  /**
   * Refuse, before any effect, what the engine would refuse: an empty name, a `signalId` that is
   * empty or over Weft's 128 bytes (counted in UTF-8 bytes, not characters), a payload that is not
   * a JSON value, and a payload that cannot be encoded or is over the engine's payload limit, which
   * also bounds the trigger an instance it starts is given.
   */
  function validateSignal(name: string, payload: unknown, signalId: string | undefined): void {
    const refuse = (message: string): never => {
      throw options.createError(message, 'BAD_REQUEST');
    };
    if (name === '') refuse('A signal needs a non-empty name.');
    if (signalId !== undefined) {
      if (signalId === '') refuse('"signalId" must be non-empty.');
      if (new TextEncoder().encode(signalId).byteLength > SIGNAL_ID_MAXIMUM_BYTES) {
        refuse(`"signalId" must be at most ${String(SIGNAL_ID_MAXIMUM_BYTES)} bytes.`);
      }
    }
    // An agent step renders the trigger with JSON.stringify, so a value the engine can encode but
    // JSON cannot (a Map, a Set, a bigint, NaN) would reach it altered or make it throw after this
    // call reported success.
    if (payload !== undefined && !z.json().safeParse(payload).success) {
      refuse("The signal's payload must be a JSON value.");
    }
    const limit = options.payloadMaximumBytes ?? null;
    for (const value of [payload, { kind: 'signal', name, payload }]) {
      let size: number;
      try {
        size = encode(value).byteLength;
      } catch (error) {
        return refuse(
          `The signal's payload cannot be sent: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (limit !== null && size > limit) {
        refuse(
          `The signal's payload is ${String(size)} bytes encoded, over the engine's ${String(limit)} byte limit.`,
        );
      }
    }
  }

  /** COR-3422 — adds who signals instance `id` to it. Never rejects. */
  async function recordSender(id: string, sender: string | undefined): Promise<void> {
    const contributors = options.contributors;
    if (contributors === undefined) return;
    // Its own record may still be being made.
    await recordContributors(id);
    await contributors.join(id, contributors.changeContribution(sender, id));
  }

  /** How many waits on signal `name` instance `id` has begun, or `undefined` when unread. */
  async function waitsBegun(id: string, name: string): Promise<number | undefined> {
    const events = await lookUp(() => engine.getEvents(id));
    if (events === undefined) return undefined;
    const begun = events.filter(
      (event) => event.type === 'file-workflow:signal-waiting' && event.data['signal'] === name,
    ).length;
    // It is asked about an instance that waits, whose first wait may not be among its events yet.
    return Math.max(1, begun);
  }

  /**
   * Deliver `payload` to every running instance of a workflow file that waits at `name`, and return
   * the instances it reached. The state is read again right before each delivery, so an instance
   * that was cancelled or finished since the listing is skipped. That narrows the window and does
   * not close it: Weft drops a signal sent to a finished instance without saying so, and a signal
   * and a finish can still cross. Any error from the engine stops the delivery, and is reported
   * with what was already reached.
   */
  async function deliverSignal(
    name: string,
    payload: unknown,
    signalId: string | undefined,
    sender: string | undefined,
    from: RunStarter | undefined,
    maySignalRun?: (runId: string) => Promise<boolean>,
  ): Promise<string[]> {
    const delivered: string[] = [];
    const waitsAt = async (id: string): Promise<boolean> => {
      const state = await engine.get(id);
      return state?.status === 'running' && state.waitingForSignals?.includes(name) === true;
    };
    try {
      for (const type of [...registeredTypes].toSorted()) {
        for (const id of await runningInstances(type)) {
          if (maySignalRun !== undefined && !(await maySignalRun(id))) continue;
          if (!(await waitsAt(id))) continue;
          // COR-3422: the sender is on the instance's record before the payload reaches it. The
          // write takes a while, so an instance that moved on to another wait is left alone, and a
          // sender recorded for a signal it never got is the safe side. A count that could not be
          // read says nothing, so it never holds back a signal.
          if (options.contributors !== undefined) {
            const before = await waitsBegun(id, name);
            await recordSender(id, sender);
            const after = await waitsBegun(id, name);
            if (before !== undefined && after !== undefined && after !== before) continue;
            if (maySignalRun !== undefined && !(await maySignalRun(id))) continue;
          }
          // Read again, right before the delivery: the listing and the first read can be stale.
          if (!(await waitsAt(id))) continue;
          if (from !== undefined) {
            if (options.recordWords === undefined) {
              throw new Error('nothing records that its payload came from an API key');
            }
            await options.recordWords(id, from);
            if (!(await waitsAt(id))) continue;
          }
          await engine.signal(id, name, payload, signalId === undefined ? undefined : { signalId });
          delivered.push(id);
        }
      }
    } catch (error) {
      throw new WorkflowSignalFailure(
        'signal-delivery-failed',
        `The signal "${name}" could not be delivered to every waiting instance (${error instanceof Error ? error.message : String(error)}), so it was not delivered further and nothing was started.`,
        delivered,
        error,
      );
    }
    return delivered;
  }

  /**
   * Each revision with Weft's verdict against the file's current revision. A manifest is built
   * from a document by the pipeline registration runs, so it never calls a handler. A document
   * whose manifest cannot be built is reported through `diagnose` and its verdict is `null`; so is
   * every verdict when the workflow has no valid file to compare against.
   */
  async function withCompatibility(
    id: string,
    revisions: readonly WorkflowRevision[],
    runs?: ReadonlyMap<string, WorkflowHistoryRuns>,
  ): Promise<readonly WorkflowRevisionReport[]> {
    const current = catalog.find(id);
    const manifestOf = async (document: WorkflowDocument) => {
      // A revision that pins an activity version that is no longer loaded has no manifest to
      // compare, and every revision from before a plugin upgrade is one: not a fault to report.
      if (unresolvedPin(document) !== undefined) return undefined;
      try {
        return await buildWorkflowDocumentManifest(toWeftDocument(document), registrationHost);
      } catch (error) {
        options.diagnose(`Could not build the manifest of a revision of workflow "${id}".`, error);
        return undefined;
      }
    };
    const currentManifest = current === undefined ? undefined : await manifestOf(current.document);
    return Promise.all(
      revisions.map(async (revision): Promise<WorkflowRevisionReport> => {
        const facts = { ...revision, runs: runs?.get(revision.workflowVersion) ?? null };
        if (current === undefined || currentManifest === undefined) {
          return { ...facts, compatibility: null };
        }
        if (revision.workflowVersion === current.version) {
          return { ...facts, compatibility: { compatible: true } };
        }
        const manifest = await manifestOf(revision.document);
        return {
          ...facts,
          compatibility:
            manifest === undefined ? null : checkWorkflowCompatibility(currentManifest, manifest),
        };
      }),
    );
  }

  /** COR-3422 — the starts a hook made, keyed by their own options. */
  const hookStarts = new WeakMap<
    WorkflowStartOptions,
    { readonly editor: StoredDefinitionEditor | undefined; readonly sentAgain: boolean }
  >();

  const workflows: BureauWorkflows = {
    owner,
    catalog: () => workflowCatalogOf(host, contributions),
    list: () => catalog.list().map(withListener),
    codeList: () =>
      [...codeWorkflows.values()].map((code): CodeWorkflowListing => ({
        kind: 'code',
        id: code.id,
        name: code.id.slice(code.id.indexOf(':') + 1),
        title: code.title,
        plugin: code.plugin,
        version: code.version,
      })),

    async get(id) {
      const snapshot = await catalog.readSnapshot(id);
      if (snapshot === undefined) return undefined;
      return {
        ...withListener(snapshot.listing),
        ...(snapshot.text === undefined ? {} : { text: snapshot.text }),
        ...(snapshot.file === undefined ? {} : { document: snapshot.file.document }),
        schedule: await liveSchedule(id),
      };
    },

    create: async (id, definition, context) => {
      const writer = writerOf(context);
      // The audit entry names who the editor does: a copy. A rename's admission and `writerOf`
      // know the caller's object itself.
      const asked = context && { ...context };
      const release = await options.admitAgentReferencesWrite?.(definition, context);
      try {
        return await recordingEditor(id, writer, true, (wrote) =>
          write(
            'workflow.created',
            asked,
            undefined,
            (onWritten) =>
              wrote(onWritten, (told) =>
                catalog.create(id, definition, {
                  onWritten: told,
                  ...recordingStarter(id, writer),
                }),
              ),
            id,
          ),
        );
      } finally {
        await release?.();
      }
    },
    update: async (id, definition, update) => {
      const writer = writerOf(update);
      const asked = { ...update };
      const release = await options.admitAgentReferencesWrite?.(definition, update);
      try {
        return await recordingEditor(id, writer, false, (wrote) =>
          write(
            'workflow.updated',
            asked,
            asked.expectedHash,
            (onWritten) =>
              wrote(onWritten, (told) =>
                catalog.update(id, definition, {
                  ...asked,
                  onWritten: told,
                  ...recordingStarter(id, writer),
                }),
              ),
            id,
          ),
        );
      } finally {
        await release?.();
      }
    },
    validate: (id, definition, expectedHash) => catalog.validate(id, definition, expectedHash),
    async retryTrigger(id) {
      if (!catalog.list().some((listing) => listing.id === id)) return undefined;
      const file = catalog.find(id);
      if (file === undefined || !contributions.triggers.has(file.document.trigger.kind)) {
        return { outcome: 'no-listener' };
      }
      let listener = await triggers.retry(id);
      if (listener === undefined) {
        // A reconcile starts the files one at a time, so a file queued behind a slow `start` has
        // no listener yet: wait for the apply in progress, as a start does, then look again. An
        // apply that failed is the answer, as for a start, a signal and every write.
        if (applyPending) queueApply();
        await settled();
        if (applyFailure !== undefined) throw new WorkflowApplyError(applyFailure);
        listener = await triggers.retry(id);
      }
      return listener === undefined ? { outcome: 'no-listener' } : { outcome: 'retried', listener };
    },
    async receiveTrigger(id, request) {
      if (closed) return statusResponse(503);
      // The caller owns `request`: read its signal before anything awaits.
      const signal = AbortSignal.any([request.signal, closing.signal]);
      // One synchronous step under the registration lock, which holds nothing of the trigger: the
      // applied file, its kind, the version the kind has now, its configuration and its storage.
      // Nothing here queues an apply or waits for one, and the lock is released before `receive`.
      const resolved = await withRegistration(
        async (): Promise<
          | { readonly status: 404 | 405 | 503 }
          | {
              readonly kind: VersionedCatalogEntry<PluginTrigger>;
              readonly receive: NonNullable<PluginTrigger['receive']>;
              readonly version: string;
              readonly configuration: unknown;
              readonly storage: Storage;
            }
        > => {
          const file = appliedFiles.get(id);
          if (file === undefined || catalog.find(id) === undefined) return { status: 404 };
          const kind = contributions.triggers.get(file.document.trigger.kind);
          if (kind === undefined || kind.value.receive === undefined) return { status: 405 };
          const { kind: _kind, ...configuration } = file.document.trigger;
          const parsed = kind.value.configuration.safeParse(configuration);
          if (!parsed.success) return { status: 503 };
          try {
            const storage = createTriggerStorage(triggerStorage, kind.name, id);
            return {
              kind,
              receive: kind.value.receive.bind(kind.value),
              version: kind.version,
              configuration: parsed.data,
              storage,
            };
          } catch {
            return { status: 503 };
          }
        },
      );
      if (closed) return statusResponse(503);
      if ('status' in resolved) return statusResponse(resolved.status);
      const { kind, receive, version, configuration, storage } = resolved;
      const context: PluginTriggerContext = {
        configuration,
        workflowId: id,
        storage,
        signal,
        fire: (payload, fireOptions) => {
          // The plugin owns `fireOptions`: read the key once, before anything awaits. Closed is
          // checked before aborted, because `close` aborts the signal and that is not a stop.
          const idempotencyKey: unknown = fireOptions?.idempotencyKey;
          // COR-2250: every fire is published once, with its outcome, or `refused` and a code.
          const fired = { workflowId: id, trigger: kind.name, version };
          const answered = (outcome: PluginTriggerOutcome): PluginTriggerOutcome => {
            publishTriggerEvent(triggerFiredRecord(fired, outcome));
            return outcome;
          };
          if (closed) return Promise.resolve(answered(skippedFire('closed')));
          if (signal.aborted) return Promise.resolve(answered(skippedFire('stopped')));
          return fireTrigger({
            workflowId: id,
            kind: kind.name,
            version,
            payload,
            ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
          }).then(
            (outcome) => {
              if (outcome.outcome === 'started') triggers.noteFired(id, kind.name);
              return answered(outcome);
            },
            (error: unknown) => {
              publishTriggerEvent(triggerRefusedRecord(fired, triggerRefusalCode(error)));
              throw error;
            },
          );
        },
      };
      const answer: unknown = await receive(request, context);
      if (!(answer instanceof Response)) {
        throw new TypeError(`The "${kind.name}" trigger's receive did not return a Response.`);
      }
      return answer;
    },
    pause: (id, providedGuard) => {
      const guard = { ...providedGuard };
      return write(
        'workflow.paused',
        guard,
        guard.expectedHash,
        (onWritten) => catalog.setPaused(id, true, { ...guard, onWritten }),
        undefined,
        id,
      );
    },
    resume: async (id, providedGuard) => {
      const guard = { ...providedGuard };
      const starter = recordingStarter(id, writerOf(providedGuard));
      const workspace = options.workspace;
      if (workspace !== undefined && !(await options.resumeAdministrator?.(guard.actor)))
        throw options.createError('Workspace administrator required.', 'CONFLICT');
      return write(
        'workflow.resumed',
        guard,
        guard.expectedHash,
        (onWritten) =>
          exclusive(async () => {
            const resumed = () => catalog.setPaused(id, false, { ...guard, onWritten, ...starter });
            if (workspace === undefined) return resumed();
            const schedule = await liveSchedule(id);
            if (schedule == null) return resumed();
            const snapshot = await engine.getSchedule(schedule.id);
            const input = await storedScheduleInput(engine, schedule.id);
            let binding: ReturnType<typeof workflowScheduleBinding>;
            try {
              binding = workflowScheduleBinding(input);
            } catch {
              throw options.createError('Workspace authority unavailable.', 'CONFLICT');
            }
            if (
              snapshot === null ||
              typeof input !== 'object' ||
              input === null ||
              (await validateRunWorkspaceAuthority(workspace, binding.workspaceAuthority)) ===
                undefined
            )
              throw options.createError('Workspace authority unavailable.', 'CONFLICT');
            let expectedRevision = snapshot.revision;
            // Persist the hold before publishing the unpaused file. Other hosts and crash
            // recovery must keep the schedule paused until this invocation activates it.
            if (binding.authorityHold === undefined) {
              await engine.replaceScheduleInput(
                schedule.id,
                { ...input, authorityHold: 'resuming' },
                {
                  expectedRevision,
                  status: 'paused',
                },
              );
              expectedRevision++;
            }
            const result = await resumed();
            const { authorityHold: _hold, ...released } = input as Record<string, unknown>;
            try {
              await engine.replaceScheduleInput(schedule.id, released, {
                expectedRevision,
                status: 'active',
              });
            } catch (error) {
              if (result.hash !== guard.expectedHash) {
                try {
                  await catalog.setPaused(id, true, {
                    ...guard,
                    expectedHash: result.hash,
                    onWritten,
                  });
                } catch (restoreError) {
                  throw new AggregateError(
                    [error, restoreError],
                    'Workflow resume failed and its catalog pause could not be restored.',
                    { cause: restoreError },
                  );
                }
              }
              throw error;
            }
            return result;
          }),
        id,
      );
    },
    delete: (id, providedGuard) => {
      const guard = { ...providedGuard };
      // A dry run leaves the write pipeline out altogether: it records no audit entry, claims no
      // hook origin and applies nothing.
      return guard.dryRun === true
        ? catalog.delete(id, guard)
        : write(
            'workflow.deleted',
            guard,
            undefined,
            async () => {
              // COR-3421: dropped first, so a stop after the delete leaves none behind.
              const restore = await workflowEditors.forget(id);
              try {
                return await catalog.delete(id, guard);
              } catch (error) {
                await restore();
                throw error;
              }
            },
            undefined,
            id,
          );
    },

    async revisions(id, mayReadRun) {
      if (mayReadRun !== undefined) {
        const usage = new Map<string, { first: string; last: string }>();
        for (let offset = 0; offset < RUNS_READ_LIMIT_PER_WORKFLOW;) {
          const page = await engine.list({ type: weftNameOf(id), limit: 100, offset });
          for (const run of page.items) {
            if (!(await mayReadRun(run.id))) continue;
            const at = new Date(run.createdAt).toISOString();
            const previous = usage.get(run.version);
            usage.set(run.version, {
              first: previous === undefined || at < previous.first ? at : previous.first,
              last: previous === undefined || at > previous.last ? at : previous.last,
            });
          }
          offset += page.items.length;
          if (page.items.length === 0 || offset >= page.total) break;
        }
        const visible: WorkflowRevision[] = [];
        for (const snapshot of await snapshots.snapshotsOf(id)) {
          const times = usage.get(snapshot.workflowVersion);
          if (times !== undefined)
            visible.push({ ...snapshot, firstRunAt: times.first, lastRunAt: times.last });
        }
        if (visible.length > 0)
          return withCompatibility(
            id,
            visible.toSorted((left, right) => right.lastRunAt.localeCompare(left.lastRunAt)),
          );
        return catalog.list().some((entry) => entry.id === id) ? [] : undefined;
      }
      await Promise.allSettled(pendingStamps);
      // The engine's own record of when each revision's instances began is the source of truth: a
      // start event can arrive after the call that made the instance, or never (a crash).
      const runs = await syncRunHistory(id);
      const revisions = await snapshots.revisions(id);
      if (revisions.length > 0) return withCompatibility(id, revisions, runs);
      if (catalog.list().some((entry) => entry.id === id)) return [];
      const stored = await snapshots.snapshotsOf(id);
      return stored.length > 0 ? [] : undefined;
    },

    async history(id) {
      const records = await revisionLedger.list(id);
      if (records.length === 0) {
        return catalog.list().some((entry) => entry.id === id) ? [] : undefined;
      }
      const scan = await readRetainedRunHistory(id);
      const starts = scan.runs.map((summary) => summary.createdAt);
      const savedAt = records.map((record) => Date.parse(record.savedAt));
      const runsOf = (index: number): WorkflowHistoryRuns => {
        const from = savedAt[index]!;
        const until = savedAt[index + 1] ?? Number.POSITIVE_INFINITY;
        const mine = starts.filter((at) => at >= from && at < until).toSorted((a, b) => a - b);
        return {
          count: mine.length,
          firstRunAt: mine.length === 0 ? null : new Date(mine[0]!).toISOString(),
          lastRunAt: mine.length === 0 ? null : new Date(mine.at(-1)!).toISOString(),
        };
      };
      const exists = catalog.list().some((entry) => entry.id === id);
      return records
        .map((record, index): WorkflowHistoryEntry => ({
          ...record,
          current: exists && index === records.length - 1,
          runs: scan.complete ? runsOf(index) : null,
        }))
        .toReversed();
    },

    async impact(id, definition) {
      const parsed = parseWorkflowFile(id, serializeWorkflowFile(id, definition), host);
      if (!parsed.ok) {
        throw new WorkflowFileError(parsed.problem.code, parsed.problem.message, parsed.problem);
      }
      await settled();
      const plan = planWorkflowRevision(
        await revisionLedger.latest(id),
        revisionContentOf(parsed.file),
      );
      let inFlight = 0;
      const inFlightByVersion = await inFlightRuns(id);
      for (const { runIds } of inFlightByVersion.values()) inFlight += runIds.length;
      return { ...plan, inFlight };
    },

    async listRuns(filter) {
      const types =
        filter.workflow === undefined
          ? await knownTypes()
          : (await isWorkflowType(filter.workflow))
            ? [filter.workflow]
            : [];
      const found: Array<{
        readonly summary: WorkflowRunSummary;
        readonly type: string;
        readonly state: WorkflowState | null | undefined;
      }> = [];
      for (const type of types) {
        for (let offset = 0; offset < RUNS_READ_LIMIT_PER_WORKFLOW;) {
          const page = await engine.list({
            type: weftNameOf(type),
            // A recorded code belongs to a failed run only, so it narrows the read when no status does.
            ...(filter.status === undefined
              ? filter.errorCode === undefined
                ? {}
                : { status: 'failed' as const }
              : { status: filter.status }),
            limit: 100,
            offset,
          });
          let readable = page.items;
          if (filter.mayReadRun !== undefined) {
            const authorized = await Promise.all(
              page.items.map(async (run) => ((await filter.mayReadRun!(run.id)) ? run : undefined)),
            );
            readable = authorized.filter(
              (run): run is (typeof page.items)[number] => run !== undefined,
            );
          }
          const states = await Promise.all(
            readable.map(async (run) => ({ run, state: await engine.get(run.id) })),
          );
          for (const { run, state } of states) {
            if (
              filter.errorCode !== undefined &&
              errorCodeOf(state?.errorStack) !== filter.errorCode
            ) {
              continue;
            }
            found.push({
              summary: await summarize({ ...run, input: state?.input }),
              type,
              state,
            });
          }
          offset += page.items.length;
          if (page.items.length === 0 || offset >= page.total) break;
        }
      }
      const ordered = found.toSorted(
        (left, right) =>
          right.summary.createdAt.localeCompare(left.summary.createdAt) ||
          left.summary.id.localeCompare(right.summary.id),
      );
      const runs = await Promise.all(
        ordered
          .slice(filter.offset, filter.offset + filter.limit)
          .map(async ({ summary, type, state }) => ({
            ...summary,
            ...(await progressOf(summary.id, type, summary.workflowVersion, state)),
          })),
      );
      return {
        runs,
        nextOffset:
          ordered.length > filter.offset + filter.limit ? filter.offset + filter.limit : null,
      };
    },

    async runCounts(id) {
      try {
        // The Bureau's clock, which the engine stamps each run's `createdAt` by (COR-2009).
        const now = options.runtime.clock.now();
        const type = weftNameOf(id);
        // Two index-narrowed reads answer the counts. The engine intersects the type index with the
        // status or created-at index before it loads any state, so each read loads only the
        // instances it counts, and `limit: 1` bounds the reply.
        const [all, active, recent] = await Promise.all([
          engine.list({ type, limit: 1 }),
          engine.list({ type, status: [...IN_FLIGHT_STATUSES], limit: 1 }),
          engine.list({ type, createdAt: { gte: now - RECENT_RUN_WINDOW_MS }, limit: 1 }),
        ]);
        // The engine lists newest first, so the first item of a page is the newest in its window.
        // A workflow that ran today already has its newest instance; only a quiet one widens the
        // window, and an unfiltered read of its whole history is the last resort.
        let newest = all.items[0];
        if (newest === undefined) {
          for (const windowMs of [QUIET_RUN_WINDOW_MS, undefined]) {
            const page = await engine.list({
              type,
              ...(windowMs === undefined ? {} : { createdAt: { gte: now - windowMs } }),
              limit: 1,
            });
            newest = page.items[0];
            if (newest !== undefined) break;
          }
        }
        const newestActive = active.items[0];
        const current =
          newestActive === undefined
            ? null
            : await (async () => {
                const state = await engine.get(newestActive.id);
                if (state === null || state === undefined) return null;
                if (!IN_FLIGHT_STATUSES.includes(state.status)) return null;
                const revision = await revisionOf(id, newestActive.version);
                const totalSteps =
                  revision === undefined
                    ? null
                    : workflowFileStepsInCanonicalOrder(revision.steps).length;
                const events = await engine.getEvents(newestActive.id);
                const startedStep = events.findLast(
                  (event) => event.type === 'file-workflow:step-started',
                );
                const index = startedStep?.data['step'];
                return {
                  startedAt: new Date(newestActive.createdAt).toISOString(),
                  status: state.status as Extract<
                    WorkflowStatus,
                    'pending' | 'running' | 'suspended'
                  >,
                  step:
                    typeof index === 'number' && Number.isSafeInteger(index) && index >= 0
                      ? index + 1
                      : null,
                  totalSteps,
                  waitingForSignal: state.waitingForSignals?.[0] ?? null,
                };
              })();
        const failedStepIndex =
          newest?.failedStep === undefined
            ? undefined
            : failedStepIndexOf(await engine.getTimeline(newest.id));
        const last =
          newest === undefined
            ? null
            : {
                status: newest.status,
                failedStep: failedStepIndex === undefined ? null : failedStepIndex + 1,
              };
        return {
          total: all.total,
          active: active.total,
          last24Hours: recent.total,
          lastRunAt: newest === undefined ? null : new Date(newest.createdAt).toISOString(),
          last,
          current,
        };
      } catch (error) {
        // A count the engine would not give is left out, never shown as zero, and never withholds
        // the workflow list it was asked for.
        options.diagnose(`Could not count the instances of workflow "${id}".`, error);
        return null;
      }
    },

    async getRun(runId) {
      const state: WorkflowState | null | undefined = await engine.get(runId);
      if (state === null || state === undefined) return undefined;
      // A run of a code workflow whose plugin is not loaded reports `missing` while it waits.
      const unloaded = IN_FLIGHT_STATUSES.includes(state.status)
        ? await missingCodePin(state.type, state.versionTuple.workflowVersion)
        : undefined;
      if (unloaded === undefined && !(await isWorkflowType(state.type))) return undefined;
      // Weft's cancellation carries no reason; one Bureau cancelled at startup has its own.
      const cancellation =
        state.error === undefined && state.status === 'cancelled'
          ? await snapshots.cancellationOf(runId)
          : undefined;
      const error = state.error ?? cancellation?.reason;
      return {
        ...(await summarize({
          id: state.id,
          type: state.type,
          status: state.status,
          version: state.versionTuple.workflowVersion,
          createdAt: state.createdAt,
          updatedAt: state.updatedAt,
          tags: state.tags,
          input: state.input,
        })),
        ...(await progressOf(runId, state.type, state.versionTuple.workflowVersion, state)),
        trigger: state.input,
        ...(state.result === undefined ? {} : { result: state.result }),
        ...(error === undefined ? {} : { error }),
        finishReason: state.status === 'failed' ? finishReasonOf(state.errorStack) : null,
        outputName: await outputNameOf(
          bureauNameOf(state.type),
          state.versionTuple.workflowVersion,
        ),
        ...(cancellation?.pin === undefined && unloaded === undefined
          ? {}
          : { unresumable: cancellation?.pin ?? unloaded! }),
      };
    },

    async cancel(runId, cancelOptions) {
      const state = await engine.get(runId);
      if (state === null || state === undefined || !(await isWorkflowType(state.type))) {
        throw options.createError(`Workflow run "${runId}" does not exist`, 'NOT_FOUND');
      }
      if (cancelOptions?.dryRun === true) return { runId, status: 'cancel-requested' as const };
      const outcome = await engine.cancel(runId);
      if (outcome.status === 'already-terminal') {
        return { runId, status: 'cancel-requested' as const };
      }
      return { runId, status: 'cancel-requested' as const };
    },

    retryRun(runId, givenOptions) {
      // The caller owns them, and an earlier request of the instance may be awaited first.
      const retryOptions = { ...givenOptions };
      // One request per instance at a time in this process, so two requests never both bump the
      // generation; the engine's own status check stops a second reactivation in any case.
      const result = (retriesInFlight.get(runId) ?? Promise.resolve()).then(
        () => retryRunNow(runId, retryOptions),
        () => retryRunNow(runId, retryOptions),
      );
      const settledResult = result.then(
        () => undefined,
        () => undefined,
      );
      retriesInFlight.set(runId, settledResult);
      void settledResult.then(() =>
        retriesInFlight.get(runId) === settledResult ? retriesInFlight.delete(runId) : false,
      );
      return result;
    },

    retryableStep: retryableStepNow,

    async historyRuns(runId, limit) {
      const state = await engine.get(runId);
      if (state === null || state === undefined || !(await isWorkflowType(state.type)))
        return undefined;
      const history = await engine.getEvents(runId);
      const projected = history
        .map(historyEventOf)
        .filter((event): event is WorkflowRunHistoryEvent => event !== undefined);
      const selected = projected.slice(Math.max(0, projected.length - limit));
      let events = selected;
      let truncated = selected.length < projected.length;
      while (JSON.stringify({ events }).length > 64 * 1024 && events.length > 0) {
        events = events.slice(1);
        truncated = true;
      }
      return { events, truncated };
    },

    async refresh() {
      await catalog.refresh();
      await settled();
    },

    async signal(name, payload, signalOptions) {
      // Delivery first, and it finishes before any instance starts, so an instance this call
      // starts whose first step awaits `name` is not satisfied by the payload it was started with.
      const signalId = signalOptions?.signalId;
      const signalOwner = signalOptions?.owner;
      const maySignalRun = signalOptions?.maySignalRun;
      const givenStarter = signalOptions?.startedBy;
      // COR-3422 — who sends it, and what it starts names, from one copy made before the first
      // await: the caller owns the origin and may reuse it.
      const givenOrigin = structuredClone(signalOptions?.origin);
      const fromRun = givenOrigin?.kind === 'agent-run' ? givenOrigin : undefined;
      const sender =
        fromRun === undefined
          ? (signalOptions?.sender ?? signalOwner)
          : `agent-run:${fromRun.runId}`;
      validateSignal(name, payload, signalId);
      const payloadSnapshot: unknown = structuredClone(payload ?? null);
      await triggerAuthority(signalOwner);
      const delivered = await deliverSignal(
        name,
        payloadSnapshot,
        signalId,
        sender,
        await starterFrom(givenStarter, givenOrigin),
        async (runId) => {
          if (maySignalRun !== undefined && !(await maySignalRun(runId))) return false;
          if (options.workspace === undefined) return true;
          const run = await engine.get(runId);
          const binding = workflowScheduleBinding(run?.input);
          return (
            (await validateRunWorkspaceAuthority(options.workspace, binding.workspaceAuthority)) !==
            undefined
          );
        },
      );
      if (applyPending) queueApply();
      await settled();
      if (applyFailure !== undefined) {
        throw new WorkflowSignalFailure(
          'workflow-apply-failed',
          new WorkflowApplyError(applyFailure).message,
          delivered,
          applyFailure,
        );
      }
      const origin: TaskOrigin | undefined =
        givenOrigin ??
        (signalOwner === undefined
          ? undefined
          : { kind: 'person', principal: signalOwner, surface: 'api' });
      const trigger = {
        ...(await triggerAuthority(signalOwner)),
        kind: 'signal',
        name,
        payload: payloadSnapshot,
        ...(origin === undefined ? {} : { origin }),
      };
      const starterTags = await starterTagsOf(givenStarter, origin);
      const startedIds: string[] = [];
      const rejected: WorkflowSignalResult['rejected'] = [];
      for (const listing of catalog.list()) {
        const file = catalog.find(listing.id);
        if (file?.document.trigger.kind !== 'signal' || file.document.trigger['name'] !== name) {
          continue;
        }
        try {
          workflows.assertStartable(file.id);
        } catch {
          continue;
        }
        // A payload the workflow's schema refuses starts nothing for that workflow, and says why.
        const issues =
          file.inputSchema === null ? [] : inputSchemaIssues(file.inputSchema, trigger.payload);
        if (issues.length > 0) {
          rejected.push({ id: file.id, issues });
          continue;
        }
        try {
          const handle = await startRecorded(
            weftNameOf(file.id),
            trigger,
            origin === undefined && starterTags.length === 0
              ? undefined
              : {
                  tags: [...(origin === undefined ? [] : [taskOriginTag(origin)]), ...starterTags],
                },
            // A calling run's people come through the instance's origin, and no starter.
            startedBy(fromRun === undefined ? sender : undefined),
            () => workflows.assertStartable(file.id),
          );
          startedIds.push(handle.id);
        } catch (error) {
          // Paused or removed while its start was being recorded: skipped, as it is above.
          if (catalog.find(file.id)?.paused !== false) continue;
          throw error;
        }
      }
      return { started: startedIds, delivered, rejected };
    },

    async start(id, startOptions) {
      // COR-3422 — a hook's start, whose instance records the hook's editor and no starter.
      const hook = hookStarts.get(startOptions);
      // The caller owns `startOptions` and its input: snapshot them before the first await.
      const { owner: starter, surface, idempotencyKey, startedBy: givenStarter } = startOptions;
      const givenOrigin = structuredClone(startOptions.origin);
      const extraTags = [...(startOptions.tags ?? [])];
      const requested = startOptions.input ?? null;
      if (!z.json().safeParse(requested).success) {
        throw options.createError('The input must be a JSON value.', 'BAD_REQUEST');
      }
      const input: unknown = structuredClone(requested);
      workflows.assertStartable(id);
      const code = codeWorkflows.get(id);
      let file: ReturnType<typeof catalog.find>;
      if (code === undefined) {
        if (applyPending) queueApply();
        await settled();
        if (applyFailure !== undefined) throw new WorkflowApplyError(applyFailure);
        // The apply may have changed the file: judge the input against the revision that will run.
        file = catalog.find(id);
        if (file === undefined || file.paused) {
          throw options.createError(`Workflow "${id}" does not exist`, 'NOT_FOUND');
        }
      }
      const issues =
        code !== undefined
          ? codeInputIssues(code.definition.inputSchema, input)
          : file!.inputSchema === null
            ? []
            : inputSchemaIssues(file!.inputSchema, input);
      if (issues.length > 0) throw new WorkflowInputInvalidError(id, issues);
      const origin: TaskOrigin = givenOrigin ?? {
        kind: 'person',
        principal: starter,
        surface: surface ?? 'api',
      };
      const trigger = { kind: 'manual', input, origin, ...(await triggerAuthority(starter)) };
      assertSendable('input', trigger);
      const startAs = async (begins: RunStarter | undefined) => {
        const starterTags = await starterTagsOf(begins, origin);
        // An agent run's start takes that run's people, from the instance's origin, and no starter.
        return startRecorded(
          weftNameOf(id),
          trigger,
          {
            tags: [taskOriginTag(origin), ...starterTags, ...extraTags],
            ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
          },
          hook === undefined
            ? startedBy(origin.kind === 'agent-run' ? undefined : starter)
            : async () =>
                options.contributors?.editorContribution(
                  hook.editor === undefined ? undefined : [hook.editor],
                  '',
                ),
          () => workflows.assertStartable(id),
        );
      };
      // Nobody is there as a hook starts a file, so whoever wrote the file counts too. The file is
      // the one the engine has registered, which stays so until the instance is made.
      const handle =
        hook === undefined || hook.sentAgain || file === undefined
          ? await startAs(givenStarter)
          : await withRegistration(async () => {
              if (registrationFailure !== undefined) {
                throw new WorkflowApplyError(registrationFailure);
              }
              const runs = revisionContentOf(appliedFiles.get(id) ?? file);
              const writer = await starterOfFile(id, runs);
              return startAs(nearerToAKey(givenStarter, writer?.startedBy));
            });
      if (options.audit !== undefined && origin.kind === 'agent-run') {
        try {
          await options.audit({
            runId: auditTrailWorkflowOwnerId(id),
            type: 'workflow.started',
            // A code workflow has no file to hash: the entry names the version it pins instead.
            detail: {
              id,
              hash: file?.hash ?? formatVersionedId(id, code!.version),
              runId: handle.id,
            },
            principal: `agent-run:${origin.runId}`,
          });
        } catch (error) {
          options.diagnose(`Could not record the workflow.started audit entry for "${id}".`, error);
        }
      }
      // The revision the run is pinned to is the engine's to say: the catalog can already hold a
      // newer file than the one the engine registered (COR-1927). A run the engine cannot read
      // back is reported on the catalog's revision, the one it was started from.
      let pinned: string | undefined;
      try {
        const state = await engine.get(handle.id);
        pinned = state?.versionTuple.workflowVersion;
      } catch (error) {
        // The run exists: failing the call now would invite a retry that starts a second one.
        options.diagnose(
          `Could not read back the revision of started instance "${handle.id}" of workflow "${id}"; reporting the revision it was started from.`,
          error,
        );
      }
      return {
        runId: handle.id,
        workflow: id,
        workflowVersion: pinned ?? file?.version ?? code!.version,
      };
    },

    async findStart(idempotencyKey) {
      const state = await engine.getByIdempotencyKey(idempotencyKey);
      if (state === null) return undefined;
      return {
        runId: state.id,
        workflow: bureauNameOf(state.type),
        workflowVersion: state.versionTuple.workflowVersion,
      };
    },

    getCode(id) {
      if (registeredTypes.has(id)) return undefined;
      // The engine knows a plugin's `plugin:name` by its Weft name; the detail answers by the id.
      const detail = describeCodeWorkflow(engine, weftNameOf(id));
      return detail === undefined ? undefined : { ...detail, id };
    },

    onChange: (listener) =>
      catalog.onChange((change) => {
        const source = sourceOfChange(change);
        listener(source === undefined ? change : { ...change, source });
      }),

    assertStartable(id) {
      const code = codeWorkflows.get(id);
      if (code !== undefined) {
        // Listed, and refused while its plugin needs setup (O8).
        code.assertAvailable();
        return;
      }
      const file = catalog.find(id);
      if (file === undefined || file.paused) {
        throw options.createError(`Workflow "${id}" does not exist`, 'NOT_FOUND');
      }
    },

    inputIssues(id, input) {
      workflows.assertStartable(id);
      const code = codeWorkflows.get(id);
      if (code !== undefined) return codeInputIssues(code.definition.inputSchema, input);
      const file = catalog.find(id);
      if (file === undefined || file.paused) {
        throw options.createError(`Workflow "${id}" does not exist`, 'NOT_FOUND');
      }
      return file.inputSchema === null ? [] : inputSchemaIssues(file.inputSchema, input);
    },
  };

  return {
    workflows,
    start,
    recordContributors: (runId) => recordContributors(runId),
    startFromHook(id, startOptions, delivery) {
      // A copy, so the entry is this start's alone.
      const own = { ...startOptions };
      // Read before the first await: the delivery record is the caller's.
      hookStarts.set(own, {
        editor: readStoredEditor(delivery.definitionEditor),
        sentAgain: delivery.sentAgain === true,
      });
      return workflows.start(id, own);
    },

    isWorkflowType,
    recordFire,
    isRegisteredType: (type) =>
      registeredTypes.has(bureauNameOf(type)) || codeWorkflows.has(bureauNameOf(type)),

    pauseCallerSchedule: (scheduleId, pause) =>
      exclusive(async () => {
        const key = callerHoldKey(scheduleId);
        const held = await scheduleHolds.held(key);
        if (held !== undefined) await scheduleHolds.release(key);
        try {
          return await pause();
        } catch (error) {
          if (held !== undefined) await scheduleHolds.hold(key, held.scheduleId, held.revision);
          throw error;
        }
      }),

    editorOf: editorOfWorkflow,

    async editorOfSchedule(scheduleId, state) {
      const identifier = parseWorkflowScheduleId(scheduleId)?.identifier;
      if (identifier === undefined) return UNKNOWN_EDITOR;
      const want = desiredSchedules().get(identifier);
      if (want === undefined || !workflowScheduleMatches(scheduleId, identifier, state, want)) {
        return UNKNOWN_EDITOR;
      }
      return editorOfWorkflow(identifier);
    },

    async revisionSteps(type, workflowVersion) {
      if (!(await isWorkflowType(type))) return undefined;
      return revisionOf(bureauNameOf(type), workflowVersion);
    },

    workflowTypes: knownTypes,

    async inFlightRunIds() {
      const runIds: string[] = [];
      for (const id of await knownTypes()) {
        const byVersion = await inFlightRuns(id);
        for (const { runIds: ofVersion } of byVersion.values()) runIds.push(...ofVersion);
      }
      return runIds;
    },

    health: catalog.health,

    async scheduleExists(scheduleId) {
      if (parseWorkflowScheduleId(scheduleId) === undefined) return false;
      return (await engine.getSchedule(scheduleId)) !== null;
    },

    async scheduleBlocker(scheduleId) {
      const identifier = parseWorkflowScheduleId(scheduleId)?.identifier;
      if (identifier === undefined) return undefined;
      const listing = catalog.list().find((entry) => entry.id === identifier);
      const problem = listing?.problem;
      if (problem === undefined || problem.unrecognizedKeys === true) return undefined;
      const summary = await engine.getSchedule(scheduleId);
      if (summary === null || summary.status === 'cancelled') return undefined;
      const hold = await scheduleHolds.held(identifier);
      return {
        kind: 'workflow-cannot-load',
        workflow: identifier,
        message: problem.message,
        status: hold?.scheduleId === scheduleId ? 'active' : summary.status,
      };
    },

    async pruneSnapshots(cutoff) {
      const inFlight = new Map<string, Map<string, unknown>>();
      const versionsOf = async (type: string) => {
        const cached = inFlight.get(type);
        if (cached !== undefined) return cached;
        const found = await inFlightRuns(type);
        inFlight.set(type, found);
        return found;
      };
      return exclusive(() =>
        snapshots.pruneUnheld({
          cutoff,
          isHeld: async (snapshot) => {
            if (catalog.find(snapshot.id)?.version === snapshot.workflowVersion) return true;
            const pinned = await versionsOf(snapshot.id);
            return pinned.has(snapshot.workflowVersion);
          },
          hasInFlight: async (id) => {
            const pinned = await versionsOf(id);
            return pinned.size > 0;
          },
          lastActivityAt: async (snapshot) => {
            let latest: number | undefined;
            for (let offset = 0; offset < RUNS_READ_LIMIT_PER_WORKFLOW;) {
              const page = await engine.list({
                type: weftNameOf(snapshot.id),
                limit: 100,
                offset,
              });
              for (const summary of page.items) {
                if (summary.version !== snapshot.workflowVersion) continue;
                latest = Math.max(latest ?? 0, summary.updatedAt);
              }
              offset += page.items.length;
              if (page.items.length === 0 || offset >= page.total) break;
            }
            return latest;
          },
        }),
      );
    },

    async close() {
      closed = true;
      closing.abort();
      stopListening?.();
      await triggers.close();
      await catalog.close();
      await settled();
    },
  };
}
