import { OPERATION_MAP, type WorkspaceOperationClass } from './operation-map.ts';
import {
  classifyWorkspaceMount,
  registerWorkspaceMount,
  type WorkspaceClassifiedMount,
} from './workspace-authorization.ts';

/**
 * `createBureauHandler`: a Bureau, served as a fetch handler.
 *
 * Built on Weft's `createOperationHandler`, so it speaks the catalog's
 * transports (JSON-RPC over HTTP, and Server-Sent Events for subscriptions) and
 * generates its own OpenAPI, OpenRPC, and AsyncAPI documents from the operations
 * below and nothing else. It serves Bureau's two event feeds and the review
 * queue, and Bureau's managed assets: the upload operations, `bureau.assets.get`,
 * and `GET /assets/{assetId}/content` (a mount, `assets-mount.ts`), which is why
 * it needs a Bureau with an asset service. It does not start a task: `bureau.tasks.start` reaches
 * outside callers through protocol adapters mounted with `mounts`.
 *
 * Access follows the decision document's owner of record plus operator scopes
 * (`documentation/external-control-plane.md`, "The predicate per action"). An
 * authenticated principal reaches the resources it owns without any Bureau scope;
 * a kind's operator scope grants cross-owner access; a caller who may not see a
 * resource is answered as if it did not exist. The owner comes from the caller's
 * credential and never from a payload.
 *
 * @module create-bureau-handler
 */

import {
  withWorkspaceMembership,
  resolveWorkspaceOwner,
  lookUpWorkspaceOwner,
  workspaceOwnerAuthority,
  type WorkspaceMembershipOptions,
} from './workspace-principal.ts';
import {
  AUTHORIZATION_SCOPES,
  WEFT_SCOPE_VOCABULARY,
  encode,
  type Outbox,
  VERSION as WEFT_VERSION,
} from '@lostgradient/weft';
import { bureauFaultPolicy } from './bureau-fault-policy.ts';
import {
  type AuthConfig,
  type AuthorizationScope,
  createOperationHandler,
  createOperationHandlerAuthenticator,
  createGetPrincipalOperation,
  type OperationHandler,
  type OperationHandlerMount,
  type OperationHandlerAuthenticate,
  type AuthenticatedPrincipal,
  type Principal,
  unauthenticatedLocalAuthContext,
} from '@lostgradient/backchannel';
import type { RegistrableOperation } from '@lostgradient/backchannel/internals';
import type { z } from 'zod';
import {
  type ConditionalTextValueStore,
  MemoryStorage,
  textValueStore,
} from '@lostgradient/storage';
import {
  type AgentSkillDescriptor,
  readGenerationProfile,
  type RunEventsOperationHost,
} from '@lostgradient/operative';
import {
  type A2ASigningOptions,
  type OutboxPushNotificationSender,
  securitySchemesFromAuthConfig,
} from '@lostgradient/weft/a2a';

import {
  type BureauEventsOperationHost,
  defineBureauEventsSubscriptionOperation,
} from '../bureau-events-operation.ts';
import { type AgentDefinitions, mediaCapabilitiesOf } from '../agent-catalog.ts';
import { agentDisplayName } from '../agent-display-name.ts';
import type { HiddenModel } from '../agent-models.ts';
import { type WithheldAgentsHost, withholdingAgents } from './withheld-agents.ts';
import { agentExamplesSchema } from '../agent-examples.ts';
import { readFileAgentBinding } from '../agent-file-catalog.ts';
import { AGENT_IDENTIFIER_PATTERN } from '../agent-file.ts';
import { isTryAgentName } from '../agent-try.ts';
import {
  COMMAND_LEDGER_DEFAULT_TERMINAL_RETENTION_MS,
  createPrunedCommandLedger,
} from '../command-ledger.ts';
import { isReservedOwnerSubject } from '../owner-of-record.ts';
import { runFailureStateOf } from '../run-failure-read.ts';
import { readRunVerdicts } from '../run-failure-verdicts.ts';
import type { SaysHowRunsBegin } from '../run-starter.ts';
import type { RunWorker, RunWorkerDescription } from '../run-worker.ts';
import { isChatOrigin } from '../task-origin.ts';
import { type AgUiOptions, createAgUiMount } from './ag-ui-mount.ts';
import { forA2ACallers } from './a2a-caller-view.ts';
import { withContinuedTasks } from './a2a-continued-tasks.ts';
import { type BureauA2AMountOptions, createBureauA2AMount } from './a2a-mount.ts';
import { type BureauMcpOptions, createBureauMcpMount } from './mcp-mount.ts';
import {
  A2A_SEND_LEDGER_KEY_PREFIX,
  type A2ASendClaim,
  type A2ASendLedger,
  type A2ASendResult,
} from './a2a-request-handler.ts';
import { createA2APushCheckpoints } from './a2a-push-checkpoint.ts';
import { createA2APushProjector } from './a2a-push-projector.ts';
import { type A2ATaskRecords, createA2ATaskRecords } from './a2a-task-record.ts';
import { mediaInputModesOf, mediaOutputModesOf } from './a2a-agent-card.ts';
import { createTaskReader } from './a2a-task-reader.ts';
import { a2aOptInOverridesOf, isOptedIntoA2A, servesOverA2A } from './a2a-opt-in.ts';
import type { Bureau, BureauInternals } from '../bureau-types/facade.ts';
import type { BureauAgents, BureauTasks } from '../bureau-types/tasks.ts';
import type { BureauAudit } from '../bureau-types/audit.ts';
import type { BureauReviews } from '../bureau-types/reviews.ts';
import type { BureauContexts } from '../bureau-types/contexts.ts';
import type { BureauSchedules } from '../bureau-types/schedules.ts';
import type { BureauNotifications } from '../notifications/notification-types.ts';
import { describeCodeWorkflow } from '../workflow-runtime.ts';
import {
  bureauReviewsOperations,
  reviewsOperationsWithEffects,
  type BureauReviewsOperationHost,
} from './bureau-reviews-operations.ts';
import { bureauRunEventsSubscriptionOperation } from './bureau-run-events-operation.ts';
import { createAssetsMount } from './assets-mount.ts';
import { BUREAU_SCOPES } from './bureau-scopes.ts';
import { type BureauOwnershipHost, mayAccessOwnedResource } from './owner-predicate.ts';
import { createReviewContinuation } from './review-continuation.ts';
import {
  type BureauAgentModelsOperationHost,
  agentsModelsOperation,
} from './management/agents-models-operation.ts';
import {
  type BureauAgentReferencesOperationHost,
  agentsReferencesOperation,
} from './management/agent-references-operation.ts';
import { findAgentReferences } from '../agent-references.ts';
import { type BureauDryRunHost, dryRunEffectsOf } from './management/dry-run-references.ts';
import {
  type BureauContextsInputOperationHost,
  contextsInputOperation,
} from './management/contexts-input-operation.ts';
import {
  type BureauContextsRetractOperationHost,
  contextsRetractOperation,
} from './management/contexts-retract-operation.ts';
import {
  type BureauContextsForgetGrantsOperationHost,
  contextsForgetGrantsOperation,
} from './management/contexts-forget-grants-operation.ts';
import {
  type BureauContextsForkOperationHost,
  contextsForkOperation,
} from './management/contexts-fork-operation.ts';
import {
  type BureauContextsRegenerateOperationHost,
  contextsRegenerateOperation,
} from './management/contexts-regenerate-operation.ts';
import {
  type BureauContextsDiscardTurnOperationHost,
  contextsDiscardTurnOperation,
} from './management/contexts-discard-turn-operation.ts';
import {
  type BureauContextsResumeTurnOperationHost,
  contextsResumeTurnOperation,
} from './management/contexts-resume-turn-operation.ts';
import {
  type BureauContextsRenameOperationHost,
  contextsRenameOperation,
} from './management/contexts-rename-operation.ts';
import {
  type BureauContextsArchiveOperationHost,
  contextsArchiveOperation,
} from './management/contexts-archive-operation.ts';
import {
  type BureauContextsUnarchiveOperationHost,
  contextsUnarchiveOperation,
} from './management/contexts-unarchive-operation.ts';
import {
  type BureauContextsWindowOperationHost,
  contextsWindowOperation,
} from './management/contexts-window-operation.ts';
import {
  type BureauContextsSteerOperationHost,
  contextsSteerOperation,
} from './management/contexts-steer-operation.ts';
import {
  type BureauContextsOperationHost,
  contextsDeleteOperation,
  contextsGetOperation,
  contextsListOperation,
} from './management/contexts-operations.ts';
import {
  type BureauContextsSharingOperationHost,
  contextsRevokeShareOperation,
  contextsRequestShareOperation,
  contextsResolveShareRequestOperation,
  contextsListShareRequestsOperation,
  contextsShareStatusOperation,
  contextsShareOperation,
} from './management/contexts-sharing-operations.ts';
import {
  type BureauAgentDefinitionsOperationHost,
  bureauAgentDefinitionsOperations,
} from './management/agent-definitions-operations.ts';
import {
  type BureauAgentRenameImpactOperationHost,
  agentRenameImpactOperation,
} from './management/agent-rename-impact-operation.ts';
import { bureauAgentOverridesOperations } from './management/agent-overrides-operations.ts';
import { bureauAgentDisableOperations } from './management/agent-disable-operations.ts';
import {
  type BureauDiagnosticsOperationHost,
  diagnosticsGetOperation,
} from './management/diagnostics-operations.ts';
import {
  type BureauAttentionOperationHost,
  healthAttentionOperation,
} from './management/attention-operations.ts';
import {
  agentsListOperation,
  type BureauDeploymentOperationHost,
  deploymentGetOperation,
  type DeploymentRecovery,
  describeOperations,
  type ListedAgent,
  mayNameAgent,
} from './management/deployment-operations.ts';
import {
  type BureauWorkerDeploymentsOperationHost,
  bureauWorkerDeploymentsOperations,
} from './management/deployments-operations.ts';
import {
  type BureauHooksOperationHost,
  bureauHooksOperations,
} from './management/hooks-operations.ts';
import {
  type BureauWorkflowsOperationHost,
  bureauWorkflowsOperations,
} from './management/workflows-operations.ts';
import {
  auditQueryOperation,
  type BureauAuditOperationHost,
} from './management/audit-operations.ts';
import {
  type BureauChecksOperationHost,
  checksListOperation,
} from './management/checks-operations.ts';
import {
  type BureauNotificationsOperationHost,
  bureauNotificationsOperations,
} from './management/notifications-operations.ts';
import {
  type BureauAssetsOperationHost,
  bureauAssetsOperations,
} from './management/assets-operations.ts';
import {
  type BureauDecisionsOperationHost,
  bureauDecisionsOperations,
} from './management/decisions-operations.ts';
import {
  type BureauSettingsOperationHost,
  bureauSettingsOperations,
} from './management/settings-operations.ts';
import {
  createSkillArtifactLoader,
  type SkillArtifactLoader,
} from '../skills/client/artifact-loader.ts';
import {
  type BureauSkillsOperationHost,
  bureauSkillsOperations,
  type SkillsStanding,
} from './management/skills-operations.ts';
import {
  type BureauGoalsOperationHost,
  bureauGoalsOperations,
} from './management/goals-operations.ts';
import {
  type BureauMemoryOperationHost,
  bureauMemoryOperations,
} from './management/memory-operations.ts';
import {
  type BureauSchedulesOperationHost,
  bureauSchedulesOperations,
} from './management/schedules-operations.ts';
import {
  type BureauTaskEventsOperationHost,
  tasksEventsOperation,
} from './management/tasks-events-operation.ts';
import {
  type BureauTasksInspectOperationHost,
  tasksInspectOperation,
} from './management/tasks-inspect-operation.ts';
import {
  type BureauRunsTimelineOperationHost,
  runsTimelineOperation,
} from './management/runs-timeline-operation.ts';
import {
  type BureauRunsCompareOperationHost,
  runsCompareOperation,
} from './management/runs-compare-operation.ts';
import {
  type BureauTasksExplainOperationHost,
  tasksExplainOperation,
} from './management/tasks-explain-operation.ts';
import {
  type BureauTasksModelExplanationOperationHost,
  tasksExplanationGenerateOperation,
  tasksExplanationGetOperation,
} from './management/tasks-model-explanation-operation.ts';
import {
  type BureauEventsCatalogOperationHost,
  eventsCatalogOperation,
} from './management/events-catalog-operation.ts';
import {
  type BureauGuardrailsOperationHost,
  guardrailsListOperation,
} from './management/guardrails-operations.ts';
import {
  type BureauValidatorsOperationHost,
  validatorsListOperation,
} from './management/validators-operations.ts';
import {
  type BureauEventFormatOperationHost,
  type BureauPluginKindsOperationHost,
  eventsFormatOperation,
  pluginKindsOperation,
} from './management/plugin-kinds-operations.ts';
import {
  type BureauTasksOperationHost,
  tasksCancelOperation,
  tasksGetOperation,
  tasksListOperation,
} from './management/tasks-operations.ts';
import {
  type BureauTasksRespondOperationHost,
  respondToTask,
  tasksRespondOperation,
} from './management/tasks-respond-operation.ts';

/**
 * The part of a {@link Bureau} the handler reads. A structural type rather than
 * `Bureau`, because `Bureau<D>` is invariant in its agent definitions and a
 * Bureau built with named agents would not otherwise be accepted.
 */
export type BureauHandlerSource = Pick<
  Bureau,
  | 'id'
  | 'workspaceBinding'
  | 'runtimeServices'
  | 'displayClock'
  | 'durableEngine'
  | 'ownerOf'
  | 'lifecycle'
  | 'recovery'
  | 'frames'
  | 'children'
  | 'models'
  | 'decisions'
  | 'settings'
  | 'workflows'
  | 'deployments'
  | 'hooks'
  | 'plugins'
  | 'attention'
  | 'formatEvent'
  | 'goals'
  | 'memory'
  | 'assets'
  | 'surfaces'
  | 'addEventListener'
  | 'removeEventListener'
> & { readonly tasks: Pick<BureauTasks, 'start'> } & {
  readonly tasks: Pick<
    BureauTasks,
    | 'cancel'
    | 'detail'
    | 'get'
    | 'snapshot'
    | 'workflow'
    | 'wait'
    | 'events'
    | 'subscribeEvents'
    | 'receipt'
    | 'inspect'
    | 'respond'
  >;
} & {
  // Every member of `BureauReviews`, so the adapter below cannot drop one: a missing member is a
  // type error here, not a list that silently falls back to empty (COR-1849 `listResolved`).
  readonly reviews: BureauReviews;
  readonly audit: Pick<BureauAudit, 'query'>;
  readonly notifications: Pick<BureauNotifications, 'list' | 'markRead' | 'dismiss'>;
  readonly contexts: Pick<
    BureauContexts,
    | 'list'
    | 'get'
    | 'delete'
    | 'rename'
    | 'archive'
    | 'unarchive'
    | 'window'
    | 'input'
    | 'retract'
    | 'forgetGrants'
    | 'inputsDeliveredBy'
    | 'steer'
    | 'steering'
    | 'fork'
    | 'regenerate'
    | 'discardTurn'
    | 'resumeTurn'
    | 'subscribeEvents'
  >;
  readonly schedules: Pick<
    BureauSchedules,
    | 'create'
    | 'createWorkflow'
    | 'get'
    | 'list'
    | 'pause'
    | 'resume'
    | 'cancel'
    | 'update'
    | 'skipNext'
    | 'unskip'
    | 'runNow'
    | 'missed'
    | 'agentName'
    | 'inputPreview'
    | 'continuesChat'
    | 'blocker'
  >;
} & {
  readonly internals: Pick<
    BureauInternals,
    | 'hasExplicitId'
    | 'approvals'
    | 'runStarter'
    | 'a2aCallerNames'
    | 'lapsedApprovalOf'
    | 'reviewPolicy'
    | 'reviewedProvenance'
    | 'reviewedRunState'
    | 'taskRetention'
    | 'kv'
    | 'eventFeed'
    | 'runEventFeeds'
    | 'taskRegistry'
    | 'workflowRevisionSteps'
    | 'sessionStore'
    | 'hasDurableEngine'
    | 'auditTrail'
    | 'whenTaskRecorded'
    | 'saveEndedRunRows'
    | 'diagnostics'
  >;
} & {
  readonly agents: {
    has(name: string): boolean;
    find(name: string): AgentDescription | undefined;
    readonly supportsSavedAgentRename?: boolean | undefined;
  } & Pick<
    BureauAgents<AgentDefinitions>,
    | 'list'
    | 'detail'
    | 'models'
    | 'withheld'
    | 'workerRefusal'
    | 'tools'
    | 'revisions'
    | 'versions'
    | 'overrides'
    | 'create'
    | 'update'
    | 'addReference'
    | 'rename'
    | 'delete'
    | 'duplicate'
    | 'try'
    | 'disable'
    | 'canDisable'
    | 'enable'
  >;
};

/** The part of a catalog agent the deployment operations describe. */
type AgentDescription = { readonly name: string; readonly description?: string | undefined };

/** What every operation `createBureauHandler` serves reads from `host`. */
export type BureauHandlerHost = {
  readonly reviewedTasks: SaysHowRunsBegin<Pick<BureauTasks, 'start'>, 'start'>;
  readonly reviewedRunState: BureauInternals['reviewedRunState'];
} & WithheldAgentsHost &
  BureauEventsOperationHost &
  RunEventsOperationHost &
  BureauReviewsOperationHost &
  BureauOwnershipHost &
  BureauDeploymentOperationHost &
  BureauDiagnosticsOperationHost &
  BureauAttentionOperationHost &
  BureauTasksOperationHost &
  BureauTasksInspectOperationHost &
  BureauRunsTimelineOperationHost &
  BureauRunsCompareOperationHost &
  BureauTasksExplainOperationHost &
  BureauTasksModelExplanationOperationHost &
  BureauTaskEventsOperationHost &
  BureauTasksRespondOperationHost &
  BureauContextsOperationHost &
  BureauContextsSharingOperationHost &
  BureauContextsInputOperationHost &
  BureauContextsRetractOperationHost &
  BureauContextsForgetGrantsOperationHost &
  BureauContextsSteerOperationHost &
  BureauContextsForkOperationHost &
  BureauContextsRegenerateOperationHost &
  BureauContextsDiscardTurnOperationHost &
  BureauContextsResumeTurnOperationHost &
  BureauContextsRenameOperationHost &
  BureauContextsArchiveOperationHost &
  BureauContextsUnarchiveOperationHost &
  BureauContextsWindowOperationHost &
  BureauAgentModelsOperationHost &
  BureauAgentReferencesOperationHost &
  BureauAgentDefinitionsOperationHost &
  BureauAgentRenameImpactOperationHost &
  BureauWorkflowsOperationHost &
  BureauWorkerDeploymentsOperationHost &
  BureauHooksOperationHost &
  BureauPluginKindsOperationHost &
  BureauEventsCatalogOperationHost &
  BureauGuardrailsOperationHost &
  BureauValidatorsOperationHost &
  BureauEventFormatOperationHost &
  BureauSchedulesOperationHost &
  BureauGoalsOperationHost &
  BureauMemoryOperationHost &
  BureauAuditOperationHost &
  BureauChecksOperationHost &
  BureauNotificationsOperationHost &
  BureauAssetsOperationHost &
  BureauDecisionsOperationHost &
  BureauSettingsOperationHost &
  BureauSkillsOperationHost &
  BureauDryRunHost;

export type BureauHandlerOptions = {
  /**
   * Names of the code-defined agents that opt into A2A. Every name must exist in the Bureau's
   * code-defined agents and match {@link A2A_AGENT_NAME_PATTERN}, because a name served over A2A
   * becomes a URL path segment. Omitted, no code-defined agent opts in.
   *
   * It governs code-defined agents only, and the A2A mount and what a caller without
   * `bureau.agents:read` may list, start, schedule, or set goals for (COR-1904): every ready agent,
   * code-defined or persisted, is listed to a caller holding that scope and can be started by it
   * over AG-UI. A persisted agent (an agent file, COR-1524) opts in with `a2a: true` in its own
   * frontmatter and is never named here.
   *
   * `bureau.agents.list`, `bureau.deployment.get`, and the A2A mount read the opt-in on every
   * request.
   */
  readonly a2aAgents?: readonly string[];
  /**
   * The executable skills the host discovered, which `bureau.skills.list` reports (COR-1818).
   * Discovery and trust belong to the host (COR-752, Decision 1): it reads its skill directories,
   * decides which sources it admits, and returns that standing here. `standing` is read on every
   * request, so a host that changes trust or rediscovers returns the new catalog from the next
   * call. Omitted, the list is empty.
   */
  readonly skills?: {
    readonly standing: () => SkillsStanding | Promise<SkillsStanding>;
    /**
     * Reads a catalogued skill's files back for `bureau.skills.get` (COR-2435). Defaults to the
     * loader a run activates skills with (`createSkillArtifactLoader`, the filesystem), which
     * refuses a symbolic link that leaves a skill's directory and files that changed since
     * discovery.
     */
    readonly loadArtifact?: SkillArtifactLoader;
  };
  /**
   * The handler's public URL, which mounts A2A 1.0.1 (`a2a-mount.ts`): every agent that opts in is
   * served at `<publicUrl>/a2a/<catalog-name>`, its public Agent Card at
   * `<publicUrl>/a2a/<catalog-name>/.well-known/agent-card.json`. It is the only source of the
   * card's interface URL: nothing is derived from a request. An absolute `http` or `https` URL
   * with no query or fragment. Omitted, A2A is not mounted.
   */
  readonly publicUrl?: string;
  /**
   * Base of the A2A discovery URLs (a signed card's `jku`), when discovery is served from another
   * listener. Defaults to `publicUrl`, and needs it.
   */
  readonly discoveryUrl?: string;
  /**
   * Signs every opted-in agent's Agent Card and serves its public key at
   * `<path>/.well-known/jwks.json` (the kit's option shape). Needs `publicUrl`.
   */
  readonly signing?: A2ASigningOptions;
  /**
   * Delivers A2A push notifications (COR-1543): Weft's outbox push sender
   * (`createOutboxPushNotificationSender`) and the outbox it enqueues to, whose adapter is
   * `createHttpDeliveryAdapter`. Needs `publicUrl`. An opted-in agent's card declares
   * `capabilities.pushNotifications` only when this is set and the Bureau also keeps a durable
   * event history, because a push notification is a projection of that history; otherwise every
   * push operation answers `PushNotificationNotSupportedError`.
   *
   * The sender's push store holds the configurations and the Bureau stores each configuration's
   * checkpoint beside the task's A2A record. The host drives delivery itself, with
   * `startPushDelivery` on the same outbox, and stops it when it shuts down.
   */
  readonly pushNotifications?: {
    readonly sender: OutboxPushNotificationSender;
    readonly outbox: Outbox;
    /**
     * How often, in milliseconds, the projector sweeps every push checkpoint for a task that no
     * longer exists and removes its configurations, checkpoints, and settled deliveries. A sweep
     * also runs at start. A positive integer of at most 2147483647; defaults to one hour. The timer does not keep the
     * process alive and ends with the Bureau.
     */
    readonly sweepIntervalMs?: number;
  };
  /**
   * How a caller proves who it is. API-key authentication only in v1, and only
   * through `resolveApiKeyPrincipal`: a `jwt` or `mtls` configuration throws at
   * construction, and so does a static `apiKeys` list, because every static key
   * authenticates as one shared caller and so would own every resource together.
   * `resolveApiKeyPrincipal` returns the principal a key stands for; its `subject`
   * names the credential. Without `workspace`, the subject determines the owner
   * (`api-key:<encodeURIComponent(subject)>`). With `workspace`, the trusted membership
   * resolver explicitly maps credentials to stable actors and opaque durable owners.
   * A subject in the reserved `system:` or
   * `anonymous:` namespace is refused with 401. Required unless
   * `unauthenticatedAccess` is `'allow'`; with it, a request that carries a
   * credential is authenticated by it, and A2A requires one (COR-1904).
   */
  readonly authentication?: AuthConfig;
  /** Host-owned request authentication, including the host's cookie write policy. */
  readonly authenticateRequest?: OperationHandlerAuthenticate;
  /** Explicit catalog contributions served by this deployment. */
  readonly operations?: readonly RegistrableOperation<BureauHandlerHost>[];
  /** Public effect schemas contributed to this deployment's Reviews responses. */
  readonly reviewEffects?: readonly z.ZodObject[];
  /**
   * The model catalog rows withheld from a caller, or `undefined` when it reads every row. Every
   * operation that lists models answers that caller as for a catalog without them. Omitted, every
   * caller reads every row.
   */
  readonly hiddenModels?: (principal: Principal) => Promise<HiddenModel | undefined>;
  /**
   * Whether a caller may be told why the host refused a run (`Bureau.recordRunRefusal`), asked at
   * each read by `bureau.tasks.get` and `bureau.tasks.explain`, after their own access check.
   * Omitted, or when it fails, nobody is told.
   */
  readonly readsRunRefusals?: (principal: Principal) => Promise<boolean>;
  /**
   * Whether a caller may be told that a run billed a plan (COR-3643). When it fails, nobody is told.
   * Omitted, a caller from whom `hiddenModels` withholds nothing is; a host that withholds rows that
   * are not the plan's (an agent on somebody else's Worker, COR-3670) says it here.
   */
  readonly readsPlanBilling?: (principal: Principal) => Promise<boolean>;
  /**
   * What a caller is told of the paired Worker a run uses (COR-3671), asked at each read of the run
   * after its own access check: the Worker by name for somebody who may know which it is, what the
   * run waits for now, and the failure in the caller's words. `worker` is what
   * `Bureau.recordRunWorker` stored, and `undefined` for a run on none. Omitted, or when it fails,
   * nothing is told of the Worker, and a failure reads as it is stored.
   */
  readonly describeRunWorker?: (
    principal: Principal,
    runId: string,
    worker: RunWorker | undefined,
  ) => Promise<RunWorkerDescription | undefined>;
  /** Server-supplied current membership for this runtime's workspace, resolved after authentication. */
  readonly workspace?: WorkspaceMembershipOptions;
  /**
   * `'reject'` (the default) requires `authentication` and answers 401 to a
   * request without credentials on every route. `'allow'` serves every request
   * as the one local caller: its `authenticate` hook returns method
   * `unauthenticated-local` with every built-in Weft scope and every scope in
   * {@link BUREAU_SCOPES}, and Bureau owns what it creates as `anonymous:local`,
   * so two uncredentialed callers see each other's resources. `'allow'` has no
   * loopback guard: binding the port, and keeping an unauthenticated handler off a
   * public interface, belongs to the host that binds it (COR-1488).
   *
   * Combined with `authentication` (COR-1904), a request that carries a credential
   * (an `X-API-Key` or an `Authorization` header) is authenticated by it, and one
   * the authentication refuses is answered 401, never served as the local caller.
   * A request with neither header is the local caller everywhere except A2A, whose
   * JSON-RPC routes then need a credential, as the Agent Cards advertise. A host
   * thereby keeps its own pages anonymous while A2A clients present a key.
   */
  readonly unauthenticatedAccess?: 'reject' | 'allow';
  /** Protocol adapters, each claiming a path prefix ahead of the catalog. */
  readonly mounts?: readonly WorkspaceClassifiedMount[];
  /**
   * Mounts the AG-UI adapter (`ag-ui-mount.ts`): four routes under
   * `agUi.pathPrefix` (default `/ag-ui`) that start or resume a run, attach to
   * one, and cancel one, as AG-UI 1.0 Server-Sent Events. Omitted, nothing is
   * mounted and those paths are the handler's ordinary 404.
   *
   * Any ready agent can be started by a caller holding `bureau.agents:read`; a
   * caller without it starts only an agent that opts into A2A, and any other is
   * `THREAD_NOT_FOUND`, as an unknown name is (COR-1904). Resuming a run does not
   * ask. The mount needs
   * a Bureau with a durable engine, because its human-wait parks and its
   * run-creation receipts both do, and `createBureauHandler` throws at
   * construction without one. It is prepended to `mounts`, so Weft still refuses a
   * prefix that overlaps a catalog route or another mount.
   */
  readonly agUi?: AgUiOptions;
  /**
   * Mounts the MCP adapter (`mcp-mount.ts`, COR-839) at `mcp.pathPrefix` (default `/mcp`): Bureau's
   * `mcpExposable` operations as MCP tools, in both MCP protocol eras, each call run through the
   * catalog pipeline as the authenticated caller. Omitted, nothing is mounted.
   */
  readonly mcp?: BureauMcpOptions;
  /**
   * The most bytes a JSON-RPC request body may hold, a positive integer. Weft refuses a larger one
   * with 413 before any operation runs, so an oversized `bureau.assets.uploads.append` chunk writes
   * nothing. Omitted, Weft's own default (1 MB) applies.
   */
  readonly maxRequestBodyBytes?: number;
};

/**
 * An A2A agent name is a URL path segment: a bare name needs no encoding, and a `plugin:name`
 * (COR-1871) is percent-encoded where Bureau builds a URL from it and decoded where one is read.
 */
export const A2A_AGENT_NAME_PATTERN = AGENT_IDENTIFIER_PATTERN;

/**
 * Every `agUi` option, as a record keyed by `AgUiOptions`: a key added to the type
 * and not to this record is a compile error, so the allowlist cannot drift from
 * what the mount reads. The value says whether the option is a positive integer.
 */
const AG_UI_OPTIONS: Readonly<Record<keyof AgUiOptions, 'positive-integer' | 'other'>> = {
  pathPrefix: 'other',
  maxStreamDurationMs: 'positive-integer',
  liveBufferSize: 'positive-integer',
  keepAliveIntervalMs: 'positive-integer',
  leaseDurationMs: 'positive-integer',
  runtime: 'other',
};

const AG_UI_OPTION_NAMES: ReadonlySet<string> = new Set(Object.keys(AG_UI_OPTIONS));

const OPTION_NAMES: ReadonlySet<string> = new Set([
  'a2aAgents',
  'skills',
  'publicUrl',
  'discoveryUrl',
  'signing',
  'pushNotifications',
  'authentication',
  'authenticateRequest',
  'operations',
  'reviewEffects',
  'hiddenModels',
  'readsRunRefusals',
  'readsPlanBilling',
  'describeRunWorker',
  'workspace',
  'unauthenticatedAccess',
  'mounts',
  'agUi',
  'mcp',
  'maxRequestBodyBytes',
]);

function fail(message: string): never {
  throw new Error(`createBureauHandler: ${message}`);
}

function assertKnownOptions(options: object): void {
  for (const name of Object.keys(options)) {
    if (!OPTION_NAMES.has(name)) {
      fail(`unknown option "${name}". Accepted options: ${[...OPTION_NAMES].join(', ')}`);
    }
  }
}

function resolveUnauthenticatedAccess(options: BureauHandlerOptions): 'reject' | 'allow' {
  const value = options.unauthenticatedAccess ?? 'reject';
  if (value !== 'reject' && value !== 'allow') {
    fail(`unauthenticatedAccess must be 'reject' or 'allow' (got ${JSON.stringify(value)})`);
  }
  return value;
}

function assertAuthentication(
  authentication: AuthConfig | undefined,
  unauthenticatedAccess: 'reject' | 'allow',
): void {
  if (authentication === undefined) {
    if (unauthenticatedAccess === 'reject') {
      fail(
        "authentication is required unless unauthenticatedAccess is 'allow'. Pass " +
          "`authentication`, or `unauthenticatedAccess: 'allow'` to serve every request as the anonymous caller",
      );
    }
    return;
  }
  if (authentication.jwt !== undefined) {
    fail('authentication.jwt is not supported yet; only API-key authentication is');
  }
  if (authentication.mtls !== undefined) {
    fail('authentication.mtls is not supported yet; only API-key authentication is');
  }
  if (authentication.apiKeys !== undefined) {
    fail(
      'authentication.apiKeys (static keys) is not supported: every static key authenticates as ' +
        'one shared caller, so all of them would own every resource together. Pass ' +
        '`resolveApiKeyPrincipal`, which returns the principal, and so the owner, each key stands for',
    );
  }
  if (authentication.resolveApiKeyPrincipal === undefined) {
    fail('API-key authentication requires `authentication.resolveApiKeyPrincipal`');
  }
}

function assertA2AAgents(
  bureau: BureauHandlerSource,
  a2aAgents: readonly string[] | undefined,
): void {
  if (a2aAgents === undefined) return;
  if (!Array.isArray(a2aAgents)) fail('a2aAgents must be an array of agent names');
  for (const entry of a2aAgents as readonly unknown[]) {
    const shown = JSON.stringify(entry);
    if (typeof entry !== 'string' || !A2A_AGENT_NAME_PATTERN.test(entry)) {
      fail(`a2aAgents name ${shown} must match ${A2A_AGENT_NAME_PATTERN.source}`);
    }
    if (!bureau.agents.has(entry)) {
      fail(`a2aAgents names ${shown}, which is not in the Bureau's agent catalog`);
    }
  }
}

function assertAgUi(bureau: BureauHandlerSource, options: BureauHandlerOptions): void {
  const agUi = options.agUi;
  if (agUi === undefined) return;
  if (typeof agUi !== 'object' || agUi === null) fail('agUi must be an object');
  for (const name of Object.keys(agUi)) {
    if (!AG_UI_OPTION_NAMES.has(name)) {
      fail(`unknown agUi option "${name}". Accepted: ${[...AG_UI_OPTION_NAMES].join(', ')}`);
    }
  }
  if (agUi.pathPrefix !== undefined && !/^\/[^\s?#]+$/.test(agUi.pathPrefix)) {
    fail('agUi.pathPrefix must be an absolute path with no query or fragment');
  }
  for (const [name, kind] of Object.entries(AG_UI_OPTIONS) as Array<
    [keyof AgUiOptions, 'positive-integer' | 'other']
  >) {
    if (kind !== 'positive-integer') continue;
    const value = agUi[name] as number | undefined;
    if (value !== undefined && (!Number.isInteger(value) || value <= 0)) {
      fail(`agUi.${name} must be a positive integer`);
    }
  }
  if (!bureau.internals.hasDurableEngine) {
    fail(
      'agUi needs a Bureau with a durable engine: its human-wait parks and run-creation receipts ' +
        'both depend on one. Configure storage and `durable` on createBureau',
    );
  }
}

function assertA2AUrl(name: string, value: unknown): void {
  let parsed: URL | undefined;
  try {
    parsed = typeof value === 'string' ? new URL(value) : undefined;
  } catch {
    parsed = undefined;
  }
  if (
    parsed === undefined ||
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    fail(`${name} must be an absolute http or https URL with no query or fragment`);
  }
}

function assertA2A(bureau: BureauHandlerSource, options: BureauHandlerOptions): void {
  if (options.publicUrl === undefined) {
    if (options.discoveryUrl !== undefined) fail('discoveryUrl needs publicUrl, which mounts A2A');
    if (options.signing !== undefined) fail('signing needs publicUrl, which mounts A2A');
    if (options.pushNotifications !== undefined) {
      fail('pushNotifications needs publicUrl, which mounts A2A');
    }
    return;
  }
  assertA2AUrl('publicUrl', options.publicUrl);
  const sweepIntervalMs = options.pushNotifications?.sweepIntervalMs;
  if (sweepIntervalMs !== undefined) {
    if (!Number.isInteger(sweepIntervalMs) || sweepIntervalMs <= 0) {
      fail('pushNotifications.sweepIntervalMs must be a positive integer');
    }
    if (sweepIntervalMs > 2_147_483_647) {
      fail('pushNotifications.sweepIntervalMs must be at most 2147483647');
    }
  }
  if (options.discoveryUrl !== undefined) assertA2AUrl('discoveryUrl', options.discoveryUrl);
  if (!bureau.internals.hasDurableEngine) {
    fail(
      'publicUrl needs a Bureau with a durable engine: every A2A send creates its task through a ' +
        'run-creation receipt, which only a durable engine keeps. Configure storage and ' +
        '`durable` on createBureau',
    );
  }
  // An exact retry of a send resolves through its binding to the task it created, so the task
  // has to outlive the binding: a binding left pointing at a removed task would answer a retry
  // with not-found, or start the work again.
  const retention = bureau.internals.taskRetention;
  if (
    retention !== 'forever' &&
    retention.olderThan < COMMAND_LEDGER_DEFAULT_TERMINAL_RETENTION_MS
  ) {
    fail(
      `serving A2A needs the Bureau's retention.tasks window to be at least the ` +
        `${COMMAND_LEDGER_DEFAULT_TERMINAL_RETENTION_MS} ms a send's idempotency binding is kept ` +
        `(got ${retention.olderThan} ms)`,
    );
  }
}

function assertAssets(bureau: BureauHandlerSource): void {
  if (bureau.assets === undefined) {
    fail(
      'the handler serves the asset operations and the asset content route, so it needs a Bureau ' +
        'with an asset service. Pass `assets` (an `AssetStorage` and an optional policy) to createBureau',
    );
  }
}

function assertMaxRequestBodyBytes(value: number | undefined): void {
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    fail(`maxRequestBodyBytes must be a positive integer (got ${String(value)})`);
  }
}

function assertBureauId(bureau: BureauHandlerSource): void {
  // `bureau.events` takes a non-empty `bureauId`, so an empty id would leave the
  // Bureau's own feed unreachable.
  if (bureau.id === '') {
    fail('the Bureau has an empty id, so its event feed could not be addressed by bureauId');
  }
}

function assertPersistence(bureau: BureauHandlerSource): void {
  if (bureau.internals.kv !== undefined && !bureau.internals.hasExplicitId) {
    fail(
      'this Bureau persists to storage but was created without an explicit `id`. A generated ' +
        'identifier changes on every restart and would orphan what the storage holds. Pass `id` to createBureau',
    );
  }
}

/**
 * The operations `createBureauHandler` serves, and nothing else. A test that must
 * cover every served operation reads this list, so an operation added here is
 * covered without editing the test.
 *
 * `bureau.events` is the fleet-wide feed, so it requires
 * `bureau.events:observe-all` rather than `events:read`, and `bureau.tasks:read`
 * alone does not grant it. `operative.runs.events` and the reviews operations are
 * owner-scoped (see their modules).
 */
export const BUREAU_HANDLER_OPERATIONS = [
  createGetPrincipalOperation(WEFT_SCOPE_VOCABULARY),
  deploymentGetOperation,
  diagnosticsGetOperation,
  healthAttentionOperation,
  agentsListOperation,
  agentsModelsOperation,
  agentsReferencesOperation,
  agentRenameImpactOperation,
  tasksListOperation,
  tasksGetOperation,
  tasksInspectOperation,
  runsTimelineOperation,
  runsCompareOperation,
  tasksExplainOperation,
  tasksExplanationGetOperation,
  tasksExplanationGenerateOperation,
  tasksCancelOperation,
  tasksEventsOperation,
  tasksRespondOperation,
  contextsListOperation,
  contextsGetOperation,
  contextsDeleteOperation,
  contextsInputOperation,
  contextsRetractOperation,
  contextsForgetGrantsOperation,
  contextsSteerOperation,
  contextsForkOperation,
  contextsRegenerateOperation,
  contextsDiscardTurnOperation,
  contextsResumeTurnOperation,
  contextsRenameOperation,
  contextsArchiveOperation,
  contextsUnarchiveOperation,
  contextsWindowOperation,
  contextsShareOperation,
  contextsRevokeShareOperation,
  contextsRequestShareOperation,
  contextsResolveShareRequestOperation,
  contextsListShareRequestsOperation,
  contextsShareStatusOperation,
  ...bureauAgentDefinitionsOperations,
  ...bureauAgentOverridesOperations,
  ...bureauAgentDisableOperations,
  ...bureauWorkflowsOperations,
  defineBureauEventsSubscriptionOperation('bureau.events:observe-all'),
  eventsCatalogOperation,
  eventsFormatOperation,
  pluginKindsOperation,
  guardrailsListOperation,
  validatorsListOperation,
  bureauRunEventsSubscriptionOperation,
  ...bureauReviewsOperations,
  ...bureauSchedulesOperations,
  ...bureauGoalsOperations,
  ...bureauMemoryOperations,
  auditQueryOperation,
  checksListOperation,
  ...bureauNotificationsOperations,
  ...bureauAssetsOperations,
  ...bureauDecisionsOperations,
  ...bureauSettingsOperations,
  ...bureauSkillsOperations,
  ...bureauWorkerDeploymentsOperations,
  ...bureauHooksOperations,
] as const;

/** Compose the same operation set for the handler and its offline catalog. */
export function composeBureauOperations(
  contributions: readonly RegistrableOperation<BureauHandlerHost>[] = [],
  effects: readonly z.ZodObject[] = [],
): readonly RegistrableOperation<BureauHandlerHost>[] {
  const replacements = new Map(
    reviewsOperationsWithEffects(effects).map((operation) => [operation.name, operation]),
  );
  return [
    ...BUREAU_HANDLER_OPERATIONS.map((operation) => replacements.get(operation.name) ?? operation),
    ...contributions,
  ];
}

/**
 * The principal every request is served as under `unauthenticatedAccess:
 * 'allow'`: Weft's `unauthenticated-local` principal, with its built-in scopes,
 * plus every Bureau scope. It names nobody, so Bureau owns what it creates as
 * `anonymous:local`. A new set per request, so nothing can widen the next one's.
 */
function createLocalPrincipal(): AuthenticatedPrincipal {
  const scopes = new Set<AuthorizationScope>([
    ...(unauthenticatedLocalAuthContext(WEFT_SCOPE_VOCABULARY).principal?.scopes ??
      AUTHORIZATION_SCOPES),
    ...BUREAU_SCOPES,
  ]);
  return Object.freeze({
    method: 'unauthenticated-local',
    scopes,
    claims: undefined,
    subject: undefined,
    hasScope: (scope: AuthorizationScope) => scopes.has(scope),
  });
}

const authenticateLocalCaller: OperationHandlerAuthenticate = async () => ({
  method: 'unauthenticated-local' as const,
  principal: createLocalPrincipal(),
});

/**
 * Whether a request presents a credential: an `X-API-Key` or an `Authorization` header, empty or
 * not. Presence alone decides, so a malformed or empty credential reaches the authenticator and is
 * refused rather than served as the local caller.
 */
function presentsCredential(request: Request): boolean {
  return request.headers.has('x-api-key') || request.headers.has('authorization');
}

/**
 * The `authenticate` hook for `authentication` with `unauthenticatedAccess: 'allow'` (COR-1904): a
 * request that presents a credential is authenticated by it, and one that presents none is the
 * local caller.
 */
function withLocalCaller(
  authenticateCredential: OperationHandlerAuthenticate,
): OperationHandlerAuthenticate {
  return (request) =>
    presentsCredential(request)
      ? authenticateCredential(request)
      : authenticateLocalCaller(request);
}

/** The handler's `authenticate` hook for its `authentication` and `unauthenticatedAccess`. */
function handlerAuthenticate(
  authentication: AuthConfig | undefined,
  unauthenticatedAccess: 'reject' | 'allow',
): OperationHandlerAuthenticate {
  if (authentication === undefined) return authenticateLocalCaller;
  const authenticateCredential = createApiKeyAuthenticate(authentication);
  return unauthenticatedAccess === 'allow'
    ? withLocalCaller(authenticateCredential)
    : authenticateCredential;
}

/**
 * The API-key authenticator, with the credentials Bureau cannot own resources
 * for refused as the rest of Weft refuses any rejected key (401, and one
 * authentication audit event): a key with no subject, or whose subject falls in
 * the `system:` or `anonymous:` namespace Bureau reserves for itself.
 */
function createApiKeyAuthenticate(authentication: AuthConfig): OperationHandlerAuthenticate {
  const resolve = authentication.resolveApiKeyPrincipal;
  if (resolve === undefined) {
    throw new Error('createBureauHandler: authentication.resolveApiKeyPrincipal is required');
  }
  return createOperationHandlerAuthenticator(
    {
      ...authentication,
      resolveApiKeyPrincipal: async (key) => {
        const principal = await resolve(key);
        if (principal === null) return null;
        const { subject } = principal;
        return subject === undefined || subject === '' || isReservedOwnerSubject(subject)
          ? null
          : principal;
      },
    },
    { scopeVocabulary: WEFT_SCOPE_VOCABULARY, additionalScopes: BUREAU_SCOPES },
  );
}

/** How long a recovery that has not finished is waited for before it reads as pending. */
async function recoveryOf(bureau: BureauHandlerSource): Promise<DeploymentRecovery> {
  if (bureau.recovery === undefined) return { status: 'not-applicable', failedRunCount: 0 };
  const pending = Symbol('pending');
  const report = await Promise.race([bureau.recovery(), Promise.resolve(pending)]);
  if (report === pending) return { status: 'pending', failedRunCount: 0 };
  return { status: report.outcome, failedRunCount: report.perRunFailures.length };
}

/** The `tools` field of a {@link ListedAgent}, which is absent when the agent does not say. */
function toolsOf(names: readonly string[] | undefined): { readonly tools?: readonly string[] } {
  return names === undefined ? {} : { tools: names };
}

/** The `examples` field of a {@link ListedAgent}, which is absent when the agent has none. */
function examplesOf(prompts: readonly string[] | undefined): {
  readonly examples?: readonly string[];
} {
  return prompts === undefined || prompts.length === 0 ? {} : { examples: prompts };
}

/**
 * The example prompts a code-defined agent states (`StandaloneAgent.examples`), or `undefined` for
 * an agent that is not a `createAgent` result or states anything else. A runnable agent may be any
 * object with a `run`, so the property is checked rather than trusted.
 */
function readCodeExamples(agent: object): readonly string[] | undefined {
  // The same bounds `createAgent` enforces: a runnable that states more, or longer, says nothing,
  // so one odd agent cannot make the whole list fail its output schema.
  const prompts = agentExamplesSchema.safeParse(
    (agent as { readonly examples?: unknown }).examples,
  );
  return prompts.success ? prompts.data : undefined;
}

/**
 * The tool names a code-defined agent states (`StandaloneAgent.toolNames`), or `undefined` for an
 * agent that is not a `createAgent` result, or states anything else. A runnable agent may be any
 * object with a `run`, so the property is checked rather than trusted.
 */
function readCodeToolNames(agent: object): readonly string[] | undefined {
  const names = (agent as { readonly toolNames?: unknown }).toolNames;
  return Array.isArray(names) && names.every((name) => typeof name === 'string')
    ? names
    : undefined;
}

/**
 * The agents this deployment lists: every code-defined agent, and every persisted agent (COR-1526)
 * whose file is ready. An agent file that is invalid is not an agent, so it is not listed. `a2a`
 * says whether the agent opts into A2A: the `a2a.agents` setting where it names the agent
 * (`a2a-opt-in.ts`), else the `a2aAgents` allowlist for a code-defined agent, or the file's own
 * `a2a` frontmatter for a persisted one.
 */
function listedAgentsOf(
  bureau: BureauHandlerSource,
  a2aAgents: readonly string[],
): readonly ListedAgent[] {
  const overrides = a2aOptInOverridesOf(bureau.settings);
  const code = bureau.agents.list().flatMap((listing): ListedAgent[] => {
    if (listing.source !== 'code') return [];
    const agent = bureau.agents.find(listing.id);
    if (agent === undefined) return [];
    return [
      {
        name: listing.id,
        kind: 'code',
        displayName: agentDisplayName(listing, agent),
        description: agent.description ?? null,
        definitionRevision: readGenerationProfile(agent as never).revision,
        a2a: isOptedIntoA2A(overrides, listing, a2aAgents),
        media: mediaCapabilitiesOf(readGenerationProfile(agent as never).descriptors),
        ...toolsOf(readCodeToolNames(agent)),
        ...examplesOf(readCodeExamples(agent)),
        ...(listing.visibility === 'hidden' ? { visibility: 'hidden' as const } : {}),
      },
    ];
  });
  const persisted = bureau.agents.list().flatMap((listing): ListedAgent[] => {
    if (listing.source !== 'file' || listing.state !== 'ready') return [];
    const agent = bureau.agents.find(listing.id);
    if (agent === undefined) return [];
    return [
      {
        name: listing.id,
        kind: 'file',
        displayName: agentDisplayName(listing, agent),
        description: listing.description,
        definitionRevision: readGenerationProfile(agent as never).revision,
        a2a: isOptedIntoA2A(overrides, listing, a2aAgents),
        media: mediaCapabilitiesOf(readGenerationProfile(agent as never).descriptors),
        ...(readFileAgentBinding(agent)?.definition.worker === undefined
          ? {}
          : { worker: true as const }),
        ...toolsOf(readFileAgentBinding(agent)?.definition.tools),
        ...examplesOf(readFileAgentBinding(agent)?.definition.examples),
      },
    ];
  });
  return [...code, ...persisted];
}

/**
 * Whether a caller may start `name` through an adapter: the Bureau has a ready agent by that name,
 * code-defined or persisted, and the caller may name it (`mayNameAgent`, COR-1904): any ready
 * agent with `bureau.agents:read`, only one that opts into A2A without it. Read when asked, so an
 * agent created or deleted takes effect on the next request.
 *
 * A tried agent (COR-1911) is in no catalog, so it is not decided here: its name is a way to a
 * chat only in the context it was started with, by its owner, which Bureau checks when the run
 * starts (a name held for no context, another context or another owner is `NOT_FOUND`).
 *
 * An agent whose own model is withheld from the caller (`hiddenModels`) is answered as one that
 * cannot be started, which is what it is while the model is not connected (COR-3235).
 */
function createStartable(
  bureau: BureauHandlerSource,
  a2aAgents: readonly string[],
  hiddenModels: BureauHandlerOptions['hiddenModels'],
): {
  readonly includes: (agentName: string, principal: Principal) => Promise<boolean>;
  readonly refusalOf: (agentName: string, principal: Principal) => Promise<string | undefined>;
} {
  return {
    refusalOf: async (agentName, principal) =>
      mayNameAgent(principal, agentName, () => listedAgentsOf(bureau, a2aAgents))
        ? bureau.agents.workerRefusal(agentName, await hiddenModels?.(principal))
        : undefined,
    includes: async (agentName, principal) => {
      if (isTryAgentName(agentName)) return true;
      // Asked first: a host may judge its agents again before it answers (COR-3670).
      const hides = await hiddenModels?.(principal);
      const agent = bureau.agents.find(agentName);
      if (
        agent === undefined ||
        !mayNameAgent(principal, agentName, () => listedAgentsOf(bureau, a2aAgents))
      ) {
        return false;
      }
      return hides === undefined || !bureau.agents.withheld(hides).has(agentName);
    },
  };
}

/**
 * Whether the A2A mount serves `name`: the `a2a.agents` setting says so, or, where it does not
 * name the agent, it is in the `a2aAgents` allowlist or is a persisted agent whose file says
 * `a2a: true`. Read when asked, so a file or a setting that turns the opt-in on or off takes
 * effect on the next request without a restart.
 */
function createA2AOptIn(
  bureau: BureauHandlerSource,
  a2aAgents: readonly string[],
): { readonly includes: (agentName: string) => boolean; readonly ready: Promise<void> } {
  const overrides = a2aOptInOverridesOf(bureau.settings);
  return {
    ready: overrides.ready,
    includes: (agentName) => servesOverA2A(overrides, agentName, bureau.agents.list(), a2aAgents),
  };
}

/**
 * The A2A mount: one interface per agent that opts in. A task's A2A record leaves with its task:
 * the mount deletes it when the run leaves the store (`run.removed`).
 */
function createA2AMount(
  source: BureauHandlerSource,
  options: BureauHandlerOptions,
  host: BureauHandlerHost,
): OperationHandlerMount {
  // Everything below reads tasks as an A2A caller sees them (COR-3664): one task over the runs that
  // carry it out, with no word of an approval someone else answers.
  const bureau = forA2ACallers(withContinuedTasks(source));
  const a2aAgents = options.a2aAgents ?? [];
  const kv = bureau.internals.kv ?? textValueStore(new MemoryStorage());
  const records = createA2ATaskRecords(kv);
  const push = createPushSupport(bureau, options, kv, records);
  // A record whose removal failed holds message text for a task that is gone, so the removal is
  // retried with the next one, and a sweep at start-up deletes the records of tasks the store no
  // longer holds (a failure that no later removal retried, or a crash before the removal ran).
  const unremoved = new Set<string>();
  async function removeRecords(taskId: string): Promise<void> {
    unremoved.add(taskId);
    for (const id of Array.from(unremoved)) {
      try {
        await records.remove(id);
        unremoved.delete(id);
      } catch {
        // Kept in `unremoved` for the next attempt.
      }
    }
  }
  void records
    .sweep(async (taskId) => (await bureau.internals.taskRegistry.get(taskId)) !== undefined)
    .catch(() => undefined);
  bureau.addEventListener('run.removed', (event) => {
    void removeRecords(event.runId);
    // Each configuration is deleted through the sender, which stops its deliveries, and only
    // then its checkpoint.
    void push?.projector.cleanup(event.runId).catch(() => undefined);
  });
  // Message text does not outlive its context: deleting one empties its tasks' A2A history, as
  // it empties their own. Another instance clears a record when it next reads it.
  bureau.addEventListener('session.deleted', (event) => {
    // Only the incarnation that was deleted: a context created again under the same id keeps its
    // tasks' history.
    void records.clearContext(event.sessionId, event.incarnation).catch(() => undefined);
    // Nor do its push deliveries (COR-1934): they carry the task's status message and terminal
    // reply, and one still queued would go out after the delete. The tasks' records outlive the
    // delete, so their removal never reaches their configurations. Each is deleted through the
    // sender, which fences, cancels and purges the destination's deliveries.
    if (push !== undefined) {
      void bureau.internals.taskRegistry
        .taskIdsOfContext(event.sessionId, event.incarnation)
        .then((taskIds) => Promise.all(taskIds.map((taskId) => push.projector.cleanup(taskId))))
        .catch(() => undefined);
    }
  });
  const ledger: A2ASendLedger = createPrunedCommandLedger<A2ASendClaim, A2ASendResult>(
    kv,
    A2A_SEND_LEDGER_KEY_PREFIX,
    'a2a-send-conflict',
    bureau.runtimeServices,
  );
  return createBureauA2AMount({
    workspaceAuthority: host.workspaceAuthority,
    // The bureau's own clock and timers, so a custom runtime governs command deadlines and the
    // handler's waits as it governs the bureau.
    runtime: bureau.runtimeServices,
    publicUrl: options.publicUrl as string,
    ...(options.discoveryUrl === undefined ? {} : { discoveryUrl: options.discoveryUrl }),
    ...(options.signing === undefined ? {} : { signing: options.signing }),
    bureau,
    optedIn: createA2AOptIn(bureau, a2aAgents),
    withheldFrom: async (principal) => {
      const hides = await options.hiddenModels?.(principal);
      return hides === undefined ? new Set<string>() : bureau.agents.withheld(hides);
    },
    shared: () =>
      listedAgentsOf(bureau, a2aAgents)
        .filter((agent) => agent.a2a)
        .map((agent) => ({
          catalogName: agent.name,
          displayName: agent.displayName,
          description: agent.description ?? undefined,
        })),
    // Only a task A2A served has a record, so an agent that never opted in, whose tasks came
    // through Bureau's other surfaces, never gets a tombstone.
    hasTasks: async (agentName) => {
      for (let offset = 0; ; offset += TOMBSTONE_SCAN_PAGE) {
        const page = await bureau.internals.taskRegistry.enumerate({
          agentName,
          limit: TOMBSTONE_SCAN_PAGE,
          offset,
        });
        for (const task of page.tasks) if ((await records.read(task.id)) !== undefined) return true;
        if (page.tasks.length < TOMBSTONE_SCAN_PAGE) return false;
      }
    },
    describe: (agentName) => {
      const described = listedAgentsOf(bureau, a2aAgents).find((agent) => agent.name === agentName);
      const agent = bureau.agents.find(agentName) as
        { readonly skillDescriptors?: readonly AgentSkillDescriptor[] | undefined } | undefined;
      if (described === undefined || agent === undefined) return undefined;
      const descriptors = readGenerationProfile(
        agent as Parameters<typeof readGenerationProfile>[0],
      ).descriptors;
      return {
        outputModes: mediaOutputModesOf(descriptors),
        // A file part is a managed asset: without the asset service none can be read.
        inputModes:
          bureau.assets === undefined
            ? undefined
            : mediaInputModesOf(descriptors, bureau.assets.policy.allowedMediaTypes),
        catalogName: agentName,
        displayName: described.displayName,
        description: described.description ?? undefined,
        definitionRevision: described.definitionRevision,
        skillDescriptors: agent.skillDescriptors,
      };
    },
    security:
      options.authentication === undefined
        ? undefined
        : securitySchemesFromAuthConfig(options.authentication),
    records,
    ledger,
    push,
    respond: (principal, input) =>
      respondToTask(host, principal, input, bureau.heldTasks !== undefined),
    ...(options.maxRequestBodyBytes === undefined
      ? {}
      : { maxRequestBodyBytes: options.maxRequestBodyBytes }),
  });
}

/** The push projector, its checkpoints, and delivery, when the handler was given an outbox. */
function createPushSupport(
  bureau: BureauHandlerSource,
  options: BureauHandlerOptions,
  kv: ConditionalTextValueStore,
  records: A2ATaskRecords,
): NonNullable<BureauA2AMountOptions['push']> | undefined {
  const delivery = options.pushNotifications;
  if (delivery === undefined) return undefined;
  const checkpoints = createA2APushCheckpoints(kv);
  const projector = createA2APushProjector({
    bureau,
    checkpoints,
    delivery,
    tenant: bureau.id,
    reader: createTaskReader({ bureau, records, publicUrl: options.publicUrl as string }),
    timers: bureau.runtimeServices.timers,
    sweepMs: delivery.sweepIntervalMs,
  });
  // A restart resumes every checkpoint from where it stopped. Recovery retries with backoff and
  // `ready` settles only once it succeeds (or the Bureau stops), so no install races an
  // unsettled pending checkpoint.
  const ready = projector.recoverUntilReady();
  return { delivery, checkpoints, projector, ready };
}

/** How many schedules one page of {@link scheduleReferencesOf} reads. */
const SCHEDULE_REFERENCE_PAGE = 100;

/** Every schedule of the Bureau with the agent it runs and its name, for `bureau.agents.references`. */
async function scheduleReferencesOf(
  bureau: BureauHandlerSource,
): Promise<{ id: string; agentName: string | undefined; name: string | null }[]> {
  const found: { id: string; agentName: string | undefined; name: string | null }[] = [];
  for (let offset = 0; ; offset += SCHEDULE_REFERENCE_PAGE) {
    const page = await bureau.schedules.list({ limit: SCHEDULE_REFERENCE_PAGE, offset });
    if (page === undefined) return found;
    for (const summary of page.items) {
      found.push({
        id: summary.id,
        agentName: await bureau.schedules.agentName(summary.id),
        name: summary.description ?? null,
      });
    }
    if (offset + page.items.length >= page.total || page.items.length === 0) return found;
  }
}

/** How many of an opted-out agent's tasks one tombstone check reads at a time. */
const TOMBSTONE_SCAN_PAGE = 50;

/**
 * The `host` every served operation reads. Exported so a test can serve the same
 * operations with one part replaced, such as an instrumented owner predicate.
 */
export function buildBureauHandlerHost(
  bureau: BureauHandlerSource,
  a2aAgents: readonly string[],
  skills?: BureauHandlerOptions['skills'],
  workspace?: WorkspaceMembershipOptions,
  contributions: readonly RegistrableOperation<BureauHandlerHost>[] = [],
  effects: readonly z.ZodObject[] = [],
  hiddenModels?: BureauHandlerOptions['hiddenModels'],
  readsRunRefusals?: BureauHandlerOptions['readsRunRefusals'],
  readsPlanBilling?: BureauHandlerOptions['readsPlanBilling'],
  describeRunWorker?: BureauHandlerOptions['describeRunWorker'],
): BureauHandlerHost {
  const operations = describeOperations(composeBureauOperations(contributions, effects));
  return {
    reviewedTasks: bureau.tasks,
    workspaceAuthority: (principal) => workspaceOwnerAuthority(workspace, principal),
    resolveWorkspaceOwner: async (owner) =>
      workspace === undefined ? undefined : resolveWorkspaceOwner(workspace, owner),
    // A Bureau owns exactly one feed, so the registry answers for its id alone.
    bureauFeeds: {
      get: (bureauId) => (bureauId === bureau.id ? bureau.internals.eventFeed : undefined),
    },
    runFeeds: bureau.internals.runEventFeeds,
    // COR-2016: a decision through `bureau.reviews.resolve` continues the chat as its resume does.
    reviewContinuation: createReviewContinuation(bureau),
    ...(bureau.internals.reviewPolicy === undefined
      ? {}
      : { reviewPolicy: bureau.internals.reviewPolicy }),
    ...(bureau.internals.approvals === undefined ? {} : { approvals: bureau.internals.approvals }),
    runStarter: (runId) => bureau.internals.runStarter(runId),
    remoteCallerNameOf: async (runId) => bureau.internals.a2aCallerNames?.nameOf(runId),
    a2aTaskOf: async (runId) => {
      const record = await bureau.internals.taskRegistry.record(runId);
      return record?.a2aTask;
    },
    lapsedApprovalOf: (id) => bureau.internals.lapsedApprovalOf(id),
    isChatRun: async (runId) => {
      const record = await bureau.internals.taskRegistry.record(runId);
      return isChatOrigin(record?.origin);
    },
    reviewedProvenance: bureau.internals.reviewedProvenance,
    reviewedRunState: bureau.internals.reviewedRunState,
    displayClock: bureau.displayClock,
    reviews: {
      mayRemember: (review) => bureau.reviews.mayRemember(review),
      list: () => bureau.reviews.list(),
      listPending: () => bureau.reviews.listPending(),
      listResolved: (filter) => bureau.reviews.listResolved(filter),
      get: (id) => bureau.reviews.get(id),
      resolve: (input) => bureau.reviews.resolve(input),
      pendingOf: (taskId) => bureau.reviews.pendingOf(taskId),
      durableEngine: () => bureau.durableEngine(),
    },
    ownership: {
      runOwner: (runId) => bureau.ownerOf({ kind: 'run', id: runId }),
      mayAccess: mayAccessOwnedResource,
    },
    tasks: bureau.internals.taskRegistry,
    inspect: (id, options) => bureau.tasks.inspect(id, options),
    // The engine's own timeline of a run, read by `bureau.runs.timeline` after it has authorized.
    runTimeline: async (runId) => bureau.durableEngine()?.getTimeline(runId),
    // The engine's own lineage and comparison of a run, read by `bureau.runs.compare` after it has
    // authorized the fork and, once it knows it, the source.
    runForkSource: async (runId) => {
      const engine = bureau.durableEngine();
      if (engine === undefined) return undefined;
      const state = await engine.get(runId);
      return { forkedFrom: state?.forkedFrom?.workflowId };
    },
    runComparison: async (runId, compareOptions) =>
      bureau.durableEngine()?.compare(runId, {
        ...(compareOptions.limit === undefined ? {} : { limit: compareOptions.limit }),
        ...(compareOptions.cursor === undefined ? {} : { cursor: compareOptions.cursor }),
      }),
    // What `bureau.tasks.explain` reads of a run it has authorized: the engine's state of it, the
    // steps of the workflow version it ran, and the guardrails the audit trail holds for it (and,
    // for a workflow instance, for its steps).
    runState: async (runId) => runFailureStateOf(await bureau.durableEngine()?.get(runId)),
    revisionSteps: (type, workflowVersion) =>
      bureau.internals.workflowRevisionSteps(type, workflowVersion),
    workerReason: (runId) => bureau.internals.taskRegistry.workerReasonOf(runId),
    runVerdicts: (runId, kind) =>
      readRunVerdicts(
        { trail: bureau.internals.auditTrail, tasks: bureau.internals.taskRegistry },
        runId,
        kind,
      ),
    // COR-2534: where a model's longer explanation of a failed run is kept and dated, and the
    // catalog that prices the model that wrote it. `decisions` is the Bureau's configured model.
    modelExplanations: {
      record: (taskId) => bureau.internals.taskRegistry.record(taskId),
      recordModelExplanation: (taskId, explanation, fence) =>
        bureau.internals.taskRegistry.recordModelExplanation(taskId, explanation, fence),
      now: () => bureau.runtimeServices.clock.nowISO(),
    },
    catalog: () => bureau.models.catalog().descriptors,
    taskHistory: bureau.tasks,
    contexts: {
      list: (listOptions) => bureau.contexts.list(listOptions),
      get: (id) => bureau.contexts.get(id),
      delete: (id, deleteOptions) => bureau.contexts.delete(id, deleteOptions),
      rename: (id, title, renameOptions) => bureau.contexts.rename(id, title, renameOptions),
      archive: (id, archiveOptions) => bureau.contexts.archive(id, archiveOptions),
      unarchive: (id, unarchiveOptions) => bureau.contexts.unarchive(id, unarchiveOptions),
      steering: (id) => bureau.contexts.steering(id),
      window: (id, windowOptions) => bureau.contexts.window(id, windowOptions),
      input: (id, request) => bureau.contexts.input(id, request),
      retract: (id, request) => bureau.contexts.retract(id, request),
      forgetGrants: (id, tools, forgetOptions) =>
        bureau.contexts.forgetGrants(id, tools, forgetOptions),
      steer: (id, request) => bureau.contexts.steer(id, request),
      fork: (id, request) => bureau.contexts.fork(id, request),
      regenerate: (id, request) => bureau.contexts.regenerate(id, request),
      discardTurn: (id, request) => bureau.contexts.discardTurn(id, request),
      resumeTurn: (id, request) => bureau.contexts.resumeTurn(id, request),
      get lifecycle() {
        return bureau.lifecycle;
      },
      internals: bureau.internals,
    },
    hiddenModels: async (principal) => hiddenModels?.(principal),
    ...(readsPlanBilling === undefined ? {} : { readsPlanBilling }),
    ...(describeRunWorker === undefined ? {} : { describeRunWorker }),
    readsRunRefusals: async (principal) => {
      try {
        return (await readsRunRefusals?.(principal)) === true;
      } catch {
        return false;
      }
    },
    withheldAgents: (hides) => bureau.agents.withheld(hides),
    agentModels: {
      describe: (agentName, hides) => bureau.agents.models(agentName, hides),
    },
    agentReferences: {
      has: (agentName) => bureau.agents.list().some((agent) => agent.id === agentName),
      supportsSavedAgentRename: bureau.agents.supportsSavedAgentRename === true,
      find: (agentName) =>
        findAgentReferences(agentName, {
          schedules: () => scheduleReferencesOf(bureau),
          ...(bureau.workflows === undefined
            ? {}
            : {
                workflows: () => bureau.workflows?.list() ?? [],
                workflowText: async (id) => {
                  const detail = await bureau.workflows?.get(id);
                  return detail?.text;
                },
              }),
          hooks: async () => {
            const hooks = bureau.hooks;
            return hooks === undefined ? [] : hooks.list();
          },
        }),
    },
    agentDefinitions: {
      agents: bureau.agents,
      optsIntoA2A: (listing) =>
        isOptedIntoA2A(a2aOptInOverridesOf(bureau.settings), listing, a2aAgents),
      // The rows an agent can choose from: a row that only decides is not one (COR-2156). A retired
      // row stays listed, so the agent editor can say why a file's model cannot be chosen.
      models: () =>
        bureau.models.catalog().descriptors.filter((row) => row.decisions?.only !== true),
      audit: async (entry) => {
        await bureau.internals.auditTrail?.record(entry);
      },
    },
    skills: {
      standing: () => skills?.standing(),
      tools: () => bureau.agents.tools(),
      loadArtifact: skills?.loadArtifact ?? createSkillArtifactLoader({}),
    },
    dryRun: dryRunEffectsOf(bureau),
    workflows: bureau.workflows,
    workflowConcurrency: () => bureau.durableEngine()?.runConcurrency() ?? undefined,
    codeWorkflow: (id) => {
      if (bureau.workflows !== undefined) return bureau.workflows.getCode(id);
      const engine = bureau.durableEngine();
      return engine === undefined ? undefined : describeCodeWorkflow(engine, id);
    },
    deployments: bureau.deployments,
    hooks: bureau.hooks,
    plugins: bureau.plugins,
    formatEvent: bureau.formatEvent,
    schedules: {
      create: bureau.schedules.create,
      createWorkflow: bureau.schedules.createWorkflow,
      get: bureau.schedules.get,
      list: bureau.schedules.list,
      pause: bureau.schedules.pause,
      resume: bureau.schedules.resume,
      cancel: bureau.schedules.cancel,
      update: bureau.schedules.update,
      skipNext: bureau.schedules.skipNext,
      unskip: bureau.schedules.unskip,
      runNow: bureau.schedules.runNow,
      missed: bureau.schedules.missed,
      owner: (scheduleId) => bureau.ownerOf({ kind: 'schedule', id: scheduleId }),
      agentName: bureau.schedules.agentName,
      inputPreview: bureau.schedules.inputPreview,
      continuesChat: bureau.schedules.continuesChat,
      blocker: bureau.schedules.blocker,
      hasAgent: (name) => bureau.agents.find(name) !== undefined,
    },
    goals: bureau.goals,
    agentVisibility: {
      mayName: (principal, agentName) =>
        mayNameAgent(principal, agentName, () => listedAgentsOf(bureau, a2aAgents)),
      refusalOf: async (principal, agentName) =>
        bureau.agents.workerRefusal(agentName, await hiddenModels?.(principal)),
    },
    memory: {
      governed: bureau.memory,
      tenantId: bureau.id,
      hasAgent: (name) => bureau.agents.find(name) !== undefined,
    },
    audit: {
      keepsTrail: () => bureau.internals.auditTrail !== undefined,
      query: bureau.audit.query,
      agentOfRun: async (runId) => {
        const task = await bureau.tasks.get(runId);
        return task?.agentName ?? undefined;
      },
      ...(workspace === undefined
        ? {}
        : { lookUpOwner: (owner: string) => lookUpWorkspaceOwner(workspace, owner) }),
    },
    checks: {
      trail: () => bureau.internals.auditTrail,
      ownerOfRecord: (record) =>
        bureau.ownerOf({ kind: 'audit', runId: record.runId, detail: record.detail }),
      goals: bureau.goals,
      sessions: () => bureau.internals.sessionStore,
    },
    notifications: bureau.notifications,
    assets: bureau.assets,
    decisions: bureau.decisions,
    settings: bureau.settings,
    respond: (request) => bureau.tasks.respond(request),
    diagnostics: { snapshot: () => bureau.internals.diagnostics() },
    attention: (hides) => bureau.attention(hides),
    deployment: {
      id: bureau.id,
      state: () => bureau.lifecycle,
      agents: () => listedAgentsOf(bureau, a2aAgents),
      operations: () => operations,
      recovery: () => recoveryOf(bureau),
    },
  };
}

/** One live operation or protocol mount in the composed handler. */
export interface BureauResourceInventoryEntry {
  /** Whether this entry is an operation or delegated protocol mount. */
  readonly kind: 'operation' | 'mount';
  /** Registered operation name or mount path prefix. */
  readonly key: string;
  /** Declared resource policy; absent only on an unclassified standalone mount. */
  readonly workspaceClass: WorkspaceOperationClass | undefined;
  /** Enabled wire transports from the registered operation or mount. */
  readonly transports: readonly string[];
}

/**
 * Create a fetch handler that serves `bureau`'s native operations: the
 * `bureau.events` and `operative.runs.events` feeds as Server-Sent Events with
 * live-only cursors, and `bureau.reviews.list`, `get`, and `resolve` as
 * JSON-RPC methods.
 *
 * Every misconfiguration throws here, synchronously, before a request is served.
 * The scopes its operations declare are registered with the authenticator, so a
 * credential's claims for any name in {@link BUREAU_SCOPES} are kept.
 *
 * @example
 * ```ts
 * const handler = createBureauHandler(bureau, {
 *   authentication: {
 *     resolveApiKeyPrincipal: async (key) =>
 *       key === process.env.BUREAU_API_KEY
 *         ? principalFromApiKey({ subject: 'operations', scopes: [] })
 *         : null,
 *   },
 * });
 * Bun.serve({ fetch: handler });
 * ```
 */
export function createBureauHandler(
  bureau: BureauHandlerSource,
  options: BureauHandlerOptions,
): OperationHandler & { readonly resourceInventory: readonly BureauResourceInventoryEntry[] } {
  if (typeof options !== 'object' || options === null) fail('options must be an object');
  assertKnownOptions(options);
  const binding = bureau.workspaceBinding;
  const requested = options.workspace;
  if (
    (binding === undefined) !== (requested === undefined) ||
    binding?.workspaceId !== requested?.workspaceId ||
    binding?.resolveMembership !== requested?.resolveMembership ||
    binding?.resolveOwnerMembership !== requested?.resolveOwnerMembership
  ) {
    fail('workspace must match the Bureau construction binding');
  }
  const unauthenticatedAccess = resolveUnauthenticatedAccess(options);
  if (options.authenticateRequest !== undefined && options.authentication !== undefined)
    fail('authenticateRequest and authentication cannot both be configured');
  if (options.authenticateRequest === undefined)
    assertAuthentication(options.authentication, unauthenticatedAccess);
  assertA2AAgents(bureau, options.a2aAgents);
  assertAgUi(bureau, options);
  assertA2A(bureau, options);
  assertAssets(bureau);
  assertMaxRequestBodyBytes(options.maxRequestBodyBytes);
  assertBureauId(bureau);
  assertPersistence(bureau);

  const host = buildBureauHandlerHost(
    bureau,
    options.a2aAgents ?? [],
    options.skills,
    options.workspace,
    options.operations,
    options.reviewEffects,
    options.hiddenModels,
    options.readsRunRefusals,
    options.readsPlanBilling,
    options.describeRunWorker,
  );
  const authenticate =
    options.authenticateRequest ??
    handlerAuthenticate(options.authentication, unauthenticatedAccess);
  // COR-3235 — every operation answers a caller as though the agents withheld from them were not
  // there.
  const operations = composeBureauOperations(options.operations, options.reviewEffects).map(
    withholdingAgents,
  );

  const mounts: WorkspaceClassifiedMount[] = [
    classifyWorkspaceMount(createAssetsMount(bureau.assets!, options.workspace), 'explicit-share'),
    ...(options.agUi === undefined
      ? []
      : [
          classifyWorkspaceMount(
            createAgUiMount(
              bureau,
              {
                workspaceAuthority: host.workspaceAuthority,
                mayAccess: host.ownership.mayAccess,
                ownerOf: (resource) => bureau.ownerOf(resource),
                hiddenModels: host.hiddenModels,
                readsPlanBilling: options.readsPlanBilling,
                tasks: bureau.internals.taskRegistry,
                describeRunWorker: options.describeRunWorker,
              },
              createStartable(bureau, options.a2aAgents ?? [], options.hiddenModels),
              options.agUi,
            ),
            'private-owned',
          ),
        ]),
    ...(options.mcp === undefined
      ? []
      : [
          classifyWorkspaceMount(
            createBureauMcpMount(options.mcp, options.maxRequestBodyBytes),
            'private-owned',
          ),
        ]),
    ...(options.publicUrl === undefined
      ? []
      : [classifyWorkspaceMount(createA2AMount(bureau, options, host), 'private-owned')]),
    ...(options.workspace === undefined
      ? (options.mounts ?? [])
      : (options.mounts ?? []).map(registerWorkspaceMount)),
  ];
  const handler = createOperationHandler({
    operations,
    scopeVocabulary: WEFT_SCOPE_VOCABULARY,
    host,
    authenticate:
      options.workspace === undefined
        ? authenticate
        : withWorkspaceMembership(authenticate, options.workspace),
    ...(options.maxRequestBodyBytes === undefined
      ? {}
      : { maxRequestBodyBytes: options.maxRequestBodyBytes }),
    mounts,
    // Whether a route authenticates is decided by `authentication` alone, so the
    // health route and the documents are no more public than anything else.
    publicPaths: [],
    // The documents are Bureau's: its own title, at the version of the Weft it is built on.
    discoveryInfo: { title: 'Bureau', version: WEFT_VERSION },
    // Bureau's operations run on Weft's engine: its error classes and its strict-fault setting, with
    // Bureau's own errors mapped to their faults in one place.
    faultPolicy: bureauFaultPolicy,
    // `/v1/health` answers MessagePack to a client that asks for it, as it always has.
    encodeBinary: encode,
  });
  const resourceInventory: BureauResourceInventoryEntry[] = [
    ...operations.map((operation): BureauResourceInventoryEntry => ({
      kind: 'operation',
      key: operation.name,
      workspaceClass: Object.hasOwn(OPERATION_MAP, operation.name)
        ? OPERATION_MAP[operation.name as keyof typeof OPERATION_MAP].workspaceClass
        : undefined,
      transports: Object.entries(operation.transports)
        .filter(([, available]) => available)
        .map(([transport]) => transport),
    })),
    ...mounts.map((mount): BureauResourceInventoryEntry => ({
      kind: 'mount',
      key: mount.pathPrefix,
      workspaceClass: mount.workspaceClass,
      transports: ['http'],
    })),
  ];
  return Object.assign(handler, {
    resourceInventory: Object.freeze(resourceInventory.map((entry) => Object.freeze(entry))),
  });
}
