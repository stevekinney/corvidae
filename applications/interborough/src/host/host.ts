import {
  authorizeHostRoutes,
  inventoryEngineRelay,
  inventoryHostRoutes,
  type HostRouteInventoryEntry,
} from './host-route-policy.ts';
/**
 * The Interborough host: one loopback origin that serves the browser application, Weft's engine
 * API for the Engine console, and a Bureau.
 *
 * The state lives in Bungalow's home (`~/.interborough`, or `INTERBOROUGH_HOME`): the Bureau runs on
 * Bun SQLite at Bungalow's database path with `BureauOptions.id` set to Bungalow's stable
 * `workspaceId`, so a restart finds its tasks, sessions, schedules, and goals where it left them.
 *
 * Setting `INTERBOROUGH_DATABASE_URL` and `INTERBOROUGH_BUCKET` selects remote mode instead
 * (README, "Running on Postgres and S3"): the Bureau runs on Postgres, the agent and workflow
 * definitions are objects in the bucket, the approval secret is `INTERBOROUGH_SECRET_APPROVAL_SECRET`,
 * and Bureau's durable ownership and maintenance settings are locked, so any number of hosts, such as the old and new release
 * of a rolling deploy, can run at once on the same state.
 * A fresh host defines no agent of its own. The `demo` plugin (`plugins/demo`, off by default)
 * contributes the scripted agents, tools, validators, goal and schedule a new install can try.
 * Agents are Markdown files in `agents/` under the home, which the Bureau loads and watches
 * (COR-1524): `researcher.md` is the agent `researcher`, its `model` is `<provider>/<model>` from
 * the catalog below, and its `tools` come from the loaded plugins and the saved tool sources.
 *
 * Memory is governed memory over the same database (`memory.ts`), embedded with a hashing
 * embedder that needs no model provider, so every agent, the demo ones included, remembers across
 * its owner's chats.
 *
 * The model catalog holds the models of the providers the loaded plugins contribute (the anthropic,
 * openai and gemini plugins) that have an API key in Bungalow's secrets (`providers.ts`), limited
 * by each plugin's `configuration.models` in `configuration.json`, with the catalog edits beside them
 * (`catalog-edits.ts`). The demo agents still answer from a script. A local host writes the
 * configuration and a provider's key, and reloads the catalog, without a restart
 * (`provider-manager.ts`, `provider-routes.ts`); a remote host refuses, reporting the reason
 * `deployment`.
 *
 * Every request without a credential acts as the one local caller, `anonymous:local`, holding
 * every Weft scope and every Bureau scope. There is no sign-in: the host binds `127.0.0.1` only,
 * and the Bureau handler (`unauthenticatedAccess: 'allow'`) serves every such request as that
 * caller. A host that listened on anything but loopback would hand every operation to whoever could
 * reach the port, which is why the hostname is not an option. The one credential the host knows is
 * the operator's A2A key (COR-1904, `a2a-authentication.ts`): once it is stored, A2A requires it,
 * and it is the only way a request from beyond loopback, through a reverse proxy serving the public
 * origin `INTERBOROUGH_PUBLIC_ORIGIN` names, reaches anything, and then only `/bureau/a2a/*`,
 * `/bureau/assets/*` and `POST /triggers/<workflow-id>` (COR-2169), the one route that needs no
 * credential, because the trigger's own `receive` authenticates the sender (`trigger-routes.ts`).
 *
 * Weft's server would report its own shared `unauthenticated-local` caller for a request with no
 * credential, so it listens on a second, private loopback port that answers only a per-process
 * key mapped to `anonymous:local`, and the public listener relays to it (`engine-proxy.ts`). Both
 * halves of the application therefore name the same caller.
 *
 * The routes on the public origin:
 *
 * - `/api/runs`, `/api/runs/<run>`, `/api/chats/<chat>/messages`, `/api/agents`, `/api/schedules`,
 *   `/api/reviews/<review>/decision`, their description at `/api/openapi.json`, and `/host/session`:
 *   Interborough's own API over the Bureau, each operation checked against the session's scopes
 *   (`api-routes.ts`, `api-description.ts`).
 * - `POST /triggers/<workflow-id>`: a delivery to a workflow file whose trigger kind defines
 *   `receive` (COR-2169). No session and no key; the trigger authenticates the sender, the body is
 *   capped at 4 MiB, and the public origin reaches this route too (`trigger-routes.ts`).
 * - The rest of `/api/*` (`/api/v1/*` and so on), `/v1/*`, `/jsonrpc`, `/mcp`, and Weft's discovery
 *   documents: Weft's engine operations, relayed to its server. `POST /jsonrpc` also answers a
 *   Bureau method, and `rpc.discover` over both catalogs, itself (`composed-json-rpc.ts`, COR-2269):
 *   Weft's calls are relayed, Bureau's go to its handler as at `/bureau/jsonrpc`.
 * - `/bureau/*`: Bureau's operations and its AG-UI mount (`/bureau/ag-ui`, which Chat talks to),
 *   served by `createBureauHandler` with the `/bureau` prefix removed. A request that needs a scope
 *   of Interborough's API the session does not hold is refused before it reaches Bureau
 *   (`scope-gate.ts`), as a write to `/host/plugins` or `/host/providers` is without
 *   `settings:write`. A WebSocket upgrade there
 *   (`bureau.events` at `/bureau/jsonrpc`) goes to the same handler's `upgrade`, and
 *   `host-websocket.ts` dispatches the upgraded socket to Bureau beside the engine relay's. They
 *   do not share Weft's root because both catalogs claim `/v1/…`, and `/jsonrpc` is composed over
 *   HTTP only.
 * - `/bureau/a2a/<agent>`: the A2A 1.0.1 interface of every agent that opts in, and its public Agent
 *   Card at `/bureau/a2a/<agent>/.well-known/agent-card.json` (COR-1819). A file agent opts in with
 *   `a2a: true` in its own file; a code agent opts in by being named in {@link HostOptions.a2aAgents}.
 *   The URL a card names is derived from the origin the listener ended up on, or is the public
 *   origin when one is set. With no A2A key, A2A is served under the same posture as the rest of
 *   the host: loopback only, every call as `anonymous:local`. With the key (the Bungalow secret
 *   `a2a-api-key`), every A2A JSON-RPC call must present it and acts as `api-key:a2a`, which sees
 *   only the agents that opt in; with the public origin as well, the request guard lets that
 *   origin's `Host` through for these paths and, with a credential, `/bureau/assets/*`, where the
 *   media their tasks generate is read (`request-guard.ts`).
 * - `/host/paths`: where the host keeps the files a person edits by hand, so the agent editor and
 *   the Workflows pages can show an agent's file path and a workflow's, and the agent editor can
 *   say where to configure a model provider: the configuration file, and the file that holds each
 *   provider's API key.
 * - `/host/providers`, `/host/providers/<name>`, `/host/providers/reload`, and `/host/catalog`:
 *   read and change the provider configuration (`provider-routes.ts`).
 * - `/host/chatgpt` and `/host/chatgpt/sign-in`: sign in with ChatGPT, read the sign-in's standing,
 *   and sign out (`chatgpt-routes.ts`). A remote host refuses with the reason `deployment`.
 * - `/host/plugins`, `/host/plugins/<name>`, and `/host/plugins/<name>/secrets/<key>`: the plugins the
 *   host loads, the owner's choices for them in `configuration.json` (`plugins`), and the secrets they
 *   declare (`plugin-routes.ts`). A remote host refuses a change with the reason `deployment`.
 *   `/host/panels` and `/host/plugins/<name>/apps/<app>[/tool-calls]` serve a plugin's
 *   panels (`panel-routes.ts`).
 * - `/host/tool-sources`, `/host/tool-sources/<id>`, `/host/tool-sources/<id>/affected-agents`,
 *   `/host/tool-sources/<id>/test`, `/host/tool-sources/<id>/authorize`, and `/host/oauth/callback/<id>`: the saved MCP and OpenAPI tool sources in `configuration.json`
 *   (`toolSources`), their encrypted credentials, and the OAuth sign-in (`tool-source-routes.ts`).
 *   The sources load before the Bureau is built, so an agent file lists their tools as
 *   `<id>__<tool>` after the host starts again. A remote host refuses a change with the reason
 *   `deployment`.
 * - `POST /host/restart`: asks the host to restart. It is registered only for a host started with
 *   `onRestartRequested` (the entries, which run under the supervisor), and answers `202` before
 *   the callback runs. `GET /host/restart` says whether it is registered, and the terminal command
 *   the supervisor recorded when it started this host (`launch-command.ts`), or `null`.
 * - `/_assets/*` and application pages: the published Velveteen generation handles assets,
 *   documents and client navigation data.
 *
 * @module host
 */

import type { Tool } from 'armorer';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { AccessKeysFetch } from './access-assertion.ts';
import {
  combineHostAuthentication,
  createHostAuthority,
  hostWorkspaceWithA2a,
  type HostAuthority,
  type HostWorkspaceAuthentication,
} from './host-authority.ts';
import {
  createHostedIngress,
  gateRoutes,
  hostedAdmission,
  type HostedIngress,
} from './hosted-ingress.ts';

import { createScopeVocabulary, unauthenticatedLocalAuthContext } from '@lostgradient/backchannel';

import {
  openBungalow,
  type Bungalow,
  type BungalowEnvironment,
  type OpenBungalowOptions,
  type SecretProviderFactory,
} from '@lostgradient/bungalow';
import {
  ANONYMOUS_LOCAL_OWNER,
  BUREAU_PLUGIN_ENTRY,
  BUREAU_SCOPES,
  createBureau,
  createBureauHandler,
  createDurableAssetStorage,
  resolveProviderGenerate,
  startIdleTurn,
  type AgentDefinitions,
  type AgentWithBureauTools,
  type Bureau,
  type BureauHandlerOptions,
  type BureauOptions,
  type BureauPluginEntry,
  type SettingsOptions,
  type WorkspaceMembershipOptions,
} from '@lostgradient/bureau';
import type { SkillCatalogChange } from '@lostgradient/bureau/skills';
import { sha256HexSync } from '@lostgradient/cryptography';
import {
  chatgptEligibility,
  createCredentialEligibilityStore,
  installationEnvironment,
  workloadOfRun,
} from '@lostgradient/host-eligibility';
import {
  createDefaultRuntimeServices,
  type GenerateFunction,
  type RuntimeClock,
  type RuntimeServices,
  type Validator,
} from '@lostgradient/operative';
import { type PeerCallJournal } from '@lostgradient/operative/a2a';
import { DEMO_AGENT_NAMES } from '@lostgradient/plugin-demo';
import { type Storage } from '@lostgradient/storage';
import {
  serve,
  WEFT_SCOPE_VOCABULARY,
  type AlertingOptions,
  type RegistryAgnosticEngine,
  type ServeOptions,
  type WeftServer,
} from '@lostgradient/weft';
import { createEgressPolicy, type A2APeerUpdate, type EgressPolicy } from '@lostgradient/weft/a2a';
import { bunServerHost } from '@lostgradient/weft/bun';

import {
  connectionForChoice,
  type RegisteredConnection,
} from '@lostgradient/model-connections/sign-in-store';
import { HOST_PATHS_ROUTE } from '~/src/lib/host-paths.ts';
import { HOST_STORAGE_ROUTE, HOST_STORAGE_SUMMARY_ROUTE } from '~/src/lib/host-storage.ts';
import { A2A_API_KEY_SECRET_KEY, resolveA2aExposure } from './a2a-authentication.ts';
import { createA2APeerTools, readA2APeersConfiguration } from './a2a-peers.ts';
import { startHostPushDelivery, type HostPushDelivery } from './a2a-push.ts';
import { ANSWER_ENCRYPTION_KEY, answerEncryptionKeys } from './answer-encryption.ts';
import { API_DESCRIPTION_ROUTE, apiDescription } from './api-description.ts';
import {
  createLocalA2aKeys,
  desktopSettingsServerHooks,
  keySettingsAccessHandler,
  localKeySettingsHandler,
  settingsAccessResponse,
} from './api-key-settings.ts';
import { apiRoutes, localApiPrincipal, type ApiPrincipal } from './api-routes.ts';
import { openAtAddresses, type HostAddresses } from './applications-by-address.ts';
import { publishedBrowserBuildDirectory } from './build-info.ts';
import {
  CHATGPT_CONNECTION_ID,
  chatgptFailureRecords,
  createChatgptPlan,
  type ChatgptPlan,
  type ChatgptPlanOptions,
} from './chatgpt-plan.ts';
import { CODEX_ONE_PERSON_ONLY, createCodexHost } from './codex-host.ts';
import { codexRoutes } from './codex-routes.ts';
import {
  COMPOSED_JSON_RPC_PATH,
  composeOperationNames,
  serveComposedJsonRpc,
} from './composed-json-rpc.ts';
import { createConfigurationQueue, type ConfigurationQueue } from './configuration-queue.ts';
import { createHostConnections } from './connection-host.ts';
import { createDevReload, DEV_RELOAD_ROUTE, type DevReload } from './dev-reload.ts';
import {
  createLocalAuthentication,
  isEngineRequestPath,
  relayRequest,
  webSocketRelayData,
} from './engine-proxy.ts';
import {
  DEFAULT_BUILD_DIRECTORY,
  processEnvironment,
  PUBLIC_ORIGIN_VARIABLE,
  resolveHostedSettings,
  resolvePort,
  resolvePublicOrigin,
} from './environment-configuration.ts';
import {
  HOST_DEPENDENCIES,
  loadFolderPlugins,
  PLUGIN_FOLDER_NAME,
  PLUGIN_RUNTIME_DIRECTORY_VARIABLE,
} from './folder-plugins.ts';
import { createHomeCredentials, PLAN_CONNECTION_SOURCE } from './home-credentials.ts';
import { hookOptionsFor } from './hook-options.ts';
import { createHostApprovals } from './host-approvals.ts';
import { buildDiagnostics, providerDiagnostics, type HostDiagnostics } from './host-diagnostics.ts';
import { createHostEvents } from './host-events.ts';
import { HOST_STATUS_ROUTE, type HostStatus } from './host-status.ts';
import { hostStorageReport, hostStorageSummary } from './host-storage.ts';
import {
  bureauUpgradeServer,
  hostWebSocketHandlers,
  isWebSocketUpgrade,
  type BureauHandler,
  type HostSocketData,
} from './host-websocket.ts';
import {
  instanceRecordPath,
  removeInstanceRecord,
  writeInstanceRecord,
} from './instance-record.ts';
import { resolveLaunchCommand } from './launch-command.ts';
import { createLoadedFolders } from './loaded-folders.ts';
import {
  canStoreLocalCredential,
  claimWorkspaceBinding,
  createAgentSource,
  createGuardrailSource,
  createHostStorage,
  createPluginAgentSource,
  createPluginSkillSource,
  createPluginWorkflowSource,
  createValidatorSource,
  createWorkflowSource,
  DEFAULT_CONTENT_KINDS,
  DEFAULT_DATABASE_KINDS,
  describeDatabaseState,
  disposeHostStorage,
  hostPathsReport,
  localContentDirectory,
  localDatabaseHome,
  redactDatabase,
  type ContentKinds,
  type DatabaseKinds,
  type HostDatabase,
  type LocalDirectoryOptions,
} from './locations.ts';
import { createHostMemory } from './memory.ts';
import { openPublishedNativeDocuments } from './native-document-path.ts';
import { isDocumentRequest } from './native-document-request.ts';
import { cleanUpRoutes, startNightlyCleanUp, type NightlyCleanUp } from './nightly-clean-up.ts';
import {
  hostPanelMountOptions,
  panelCacheDirectoryOf,
  reportPanelFallbacks,
} from './panel-mount-options.ts';
import {
  commitPanelDigests,
  panelMounts,
  reportPanelChanges,
  type PanelMountOptions,
} from './panel-mounts.ts';
import {
  createPanelReviewEligibility,
  sharedPanelBrowserCredentials,
} from './panel-review-eligibility.ts';
import { panelRoutes } from './panel-routes.ts';
import { pluginAttention } from './plugin-attention.ts';
import { createPluginManager, pluginStartupLines, type PluginManager } from './plugin-manager.ts';
import { pluginRoutes } from './plugin-routes.ts';
import { defaultDecisionOptions, workspacePlugins } from './plugins.ts';
import { providerAttention } from './provider-attention.ts';
import { createProviderManager, type ProviderManager } from './provider-manager.ts';
import { providerRoutes } from './provider-routes.ts';
import { contributedProviders, type ModelSelection } from './providers.ts';
import {
  allowedHosts,
  createRequestGuard,
  createSharedWebGuard,
  rawPathOf,
} from './request-guard.ts';
import { HOST_RESTART_ROUTE, type HostRestartStanding } from './restart.ts';
import { bureauScopeRefusal, refuseWritesWithoutScope } from './scope-gate.ts';
import {
  createSharedBrowserSignIn,
  sharedBrowserRoutes,
  sharedBrowserServerHooks,
  type SharedBrowserSignInOptions,
} from './shared-browser-sign-in.ts';
import {
  createSkillManager,
  discoverFirstSkills,
  type SkillManager,
  type SkillManagerOptions,
} from './skill-manager.ts';
import { skillRoutes } from './skill-routes.ts';
import { storageDeletionApplied, storageDeletionOf, storageResourceOf } from './storage-audit.ts';
import {
  createToolListingMemory,
  pluginListingOwner,
  rememberPluginListings,
  withoutListingOf,
  type ToolListingMemory,
} from './tool-listing-memory.ts';
import { agentToolUseOf, toolsNamedBy } from './tool-source-agents.ts';
import { createToolSourceManager, type ToolSourceManager } from './tool-source-manager.ts';
import { toolSourceRoutes } from './tool-source-routes.ts';
import { TOOL_SOURCE_SECRET_PREFIX } from './tool-source-vault.ts';
import { TRIGGER_ROUTE, triggerRoutes } from './trigger-routes.ts';
import { authorizeTaskQueue } from './worker-access.ts';
import { createHostWorkerAgents } from './worker-agent.ts';
import { createHostWorkerEnrollment } from './worker-enrollment-operations.ts';
import { createWorkerModelSteps, type WorkerModelSteps } from './worker-model-step.ts';
import type { WorkerPresence } from './worker-presence.ts';
import { createRunWorkerView } from './worker-run-view.ts';
import { createWorkspaceSecrets } from './workspace-secrets.ts';

/** The application name Bungalow keys the state directory, `INTERBOROUGH_HOME`, and lock on. */
export const APPLICATION_NAME = 'interborough';

/** The only address the host listens on. */
const LOOPBACK = '127.0.0.1';

/**
 * The Bungalow secret that signs the approvals a file agent's tools raise. The host keeps it for
 * itself: a plugin that declares it is refused (`reservedSecretKeys`), so a plugin signs with a
 * secret of its own.
 */
export const APPROVAL_SECRET_KEY = 'approval-secret';
/** Bungalow secret used to sign durable child-run authority grants. */
export const DELEGATION_SECRET_KEY = 'delegation-secret';

/**
 * The restart-applied settings a remote host holds to their code options (COR-1797): ownership,
 * maintenance, the durable engine, and the claim TTL and renew interval, whose code defaults keep
 * renew below TTL. Hosts that share a database must all run the same overlap-safe configuration,
 * so the Bureau reports each as locked for the reason `shared-storage`. The cap on workflow runs
 * executing at once is the deployment's to size (board SettingsShell, "Locked settings, remote
 * mode"), so it is locked for the reason `deployment`.
 */
const REMOTE_LOCKED_SETTINGS = {
  'durableOwnership.ownership': 'shared-storage',
  maintenance: 'shared-storage',
  durable: 'shared-storage',
  'engine.workflowClaimTtl': 'shared-storage',
  'engine.workflowClaimRenewInterval': 'shared-storage',
  'engine.maxConcurrentRuns': 'deployment',
} as const satisfies NonNullable<SettingsOptions['locked']>;

/**
 * The actor of what the host itself does, as the audit trail names it: `host.started` (COR-2009).
 * It sits in the `system:` namespace Bureau reserves for its own actors, so no credential can
 * claim it, and the audit log shows it as Interborough.
 */
export const HOST_ACTOR = 'system:host';

/**
 * How long the host keeps its audit trail by default: 90 days, in milliseconds (COR-1810). It is
 * the `retention.audit` window the Bureau starts with; a value stored on the Settings page replaces it.
 */
export const AUDIT_RETENTION_MILLISECONDS = 90 * 24 * 60 * 60 * 1000;

/**
 * How long the host keeps a notification by default: 30 days, in milliseconds (COR-1941). It is the
 * `retention.notifications` window the Bureau starts with; a value stored on the Settings page
 * replaces it.
 */
export const NOTIFICATION_RETENTION_MILLISECONDS = 30 * 24 * 60 * 60 * 1000;

/**
 * How long the host keeps a settled hook delivery record by default: 30 days, in milliseconds
 * (COR-1943). It is the `retention.hookDeliveries` window the Bureau starts with; a value stored on
 * the Settings page replaces it.
 */
export const HOOK_DELIVERY_RETENTION_MILLISECONDS = 30 * 24 * 60 * 60 * 1000;

/**
 * How long the host keeps a finished run's workflow log lines after the run last wrote one: 7 days, in
 * milliseconds (COR-1811). It is the `retention.logs` window the Bureau starts with; a value stored
 * on the Settings page replaces it.
 */
export const WORKFLOW_LOG_RETENTION_MILLISECONDS = 7 * 24 * 60 * 60 * 1000;

/**
 * How many workflow log lines a run keeps by default: 500, with the oldest evicted past it
 * (COR-1811). It is the `logs.maximumLinesPerRun` setting the Bureau starts with.
 */
export const WORKFLOW_LOG_MAXIMUM_LINES_PER_RUN = 500;

/** The directory of agent files under the Interborough home: `researcher.md` is the agent `researcher`. */
export const AGENT_DIRECTORY_NAME = 'agents';

/**
 * The directory of workflow files under the Interborough home: `nightly-digest.json` is the
 * workflow `nightly-digest` (COR-1527). Its steps may name any agent, the files in `agents/`
 * included, and it runs as the deployment's one owner.
 */
export const WORKFLOW_DIRECTORY_NAME = 'workflows';

/**
 * The directory of validator files under the Interborough home: `staging-notes.json` is the
 * validator `staging-notes`, which a goal may name by that name and the digest of what the file
 * says (COR-2119).
 */
export const VALIDATOR_DIRECTORY_NAME = 'validators';

/**
 * The directory of guardrail files under the Interborough home: `no-secrets.json` is the guardrail
 * `no-secrets`, which an agent file lists in `guardrails` by that name (COR-2120).
 */
export const GUARDRAIL_DIRECTORY_NAME = 'guardrails';

/** The path prefix under which the Bureau handler is mounted. */
export const BUREAU_PATH_PREFIX = '/bureau';

/** Agents a host serves beside the ones its plugins contribute. */
export type ExtraAgents = {
  /** The agents, by name. */
  readonly agents: Readonly<Record<string, AgentDefinitions[string]>>;
  /**
   * Agents that hold Bureau's own tools (COR-2009), by name: each function builds its agent from
   * them (`bureau:workflows-create`, `bureau:discover-agents`, …), once the Bureau has made them.
   * They are served as {@link ExtraAgents.agents} are, and a name may be in only one of the two.
   */
  readonly withBureauTools?: Readonly<Record<string, AgentWithBureauTools>>;
  /**
   * Goal validators to register beside the ones the plugins contribute (COR-2009), passed through
   * as `BureauOptions.validators`: a goal names one by its exact name and version. The showcase's
   * built-in checks are registered this way.
   */
  readonly validators?: readonly Validator[];
};

/**
 * The agent a run belongs to, by the run's id, read from the host's Bureau: its name, or
 * `undefined` for a run the Bureau holds no task of (one it never started, one recovered before the
 * Bureau finished starting, or one whose record has expired).
 */
export type RunAgentLookup = (runId: string) => Promise<string | undefined>;

/**
 * What `startHost` reads to start a host. Every field is optional and defaults to the environment
 * and the checked-in build.
 */
type DocumentCandidate = {
  fetch(request: Request): Response | Promise<Response>;
  refresh?(): Promise<void>;
  dispose(): Promise<void>;
};

/** Configuration and injected services for starting the host. */
export type HostOptions = {
  /** Optional metadata-only observations for new Chat runs. The caller owns exporter shutdown. */
  readonly chatSemanticEventExporter?: BureauOptions['chatSemanticEventExporter'];
  /** The environment to read `INTERBOROUGH_HOME` and `INTERBOROUGH_PORT` from. Defaults to the process's. */
  readonly environment?: BungalowEnvironment;
  /**
   * Opens the home. It receives the options the host would pass to `openBungalow` and resolves the
   * `Bungalow` the host runs on, so a caller with its own lock or secret store opens the home its
   * own way and the host follows what that home says it can do. Defaults to `openBungalow`.
   */
  readonly openHome?: (options: OpenBungalowOptions) => Promise<Bungalow>;
  /**
   * How each kind of database location is opened, reported, and described, keyed by the location's
   * `kind`. Replaces the default entries for `sqlite` and `postgres`.
   */
  readonly databaseKinds?: DatabaseKinds;
  /** Test-only interception of storage operations after the host has claimed its backing store. */
  readonly decorateStorageForTesting?: (storage: Storage) => Storage;
  /**
   * How each kind of content location is read and described, keyed by the location's `kind`.
   * Replaces the default entries for `directory` and `s3`.
   */
  readonly contentKinds?: ContentKinds;
  /** The workspace identity to bind to the trusted backing store. */
  readonly workspaceId?: string;
  /** Inject verified credentials and a directory for this exact workspace; no listener expansion. */
  readonly workspaceAuthentication?: HostWorkspaceAuthentication;
  /**
   * The clock and HTTP client hosted mode verifies Access tokens with (COR-2273), for tests that
   * sign their own tokens. A person's host passes neither: the clock is `Date.now`, not the
   * runtime's, because a token's lifetime is real time.
   */
  readonly accessIdentity?: {
    readonly now?: () => number;
    readonly fetch?: AccessKeysFetch;
  };
  /** Explicit HTTPS browser origin and trusted identity and delegation policy. */
  readonly sharedBrowserSignIn?: SharedBrowserSignInOptions;
  /** Trusted provider factory; browser payloads cannot select it. */
  readonly secretProvider?: SecretProviderFactory;
  /** Opt in to revision-checked remote configuration publication. */
  readonly writableConfiguration?: boolean;
  /**
   * How the host watches its local agent and workflow directories, the owner's and each plugin's
   * (COR-2291). Omitted or `true`, a directory is watched natively with the once-a-second rescan
   * behind it; `false` watches nothing; `'poll'` opens no native watcher and finds changes by the
   * rescan alone, for a machine where native watchers are unavailable or slow to close. A remote
   * home's sources poll their bucket and ignore it.
   */
  readonly directoryWatch?: LocalDirectoryOptions['watch'];
  /** The port to listen on; `0` asks for a free one. Defaults to `INTERBOROUGH_PORT`, then 7234. */
  readonly port?: number;
  /** The built application to serve. Defaults to `build/` at the package root. */
  readonly buildDirectory?: string;
  /** Development preparation that must succeed before application routes or the listener exist. */
  readonly browserReady?: PromiseLike<void>;
  /** Open a development or test document application after the build is ready. The host owns disposal. */
  readonly openDocumentCandidate?: (publicOrigin: string) => Promise<DocumentCandidate>;
  /**
   * Replaces the engine behind the Engine console, for a host whose console must start and inspect
   * workflows of its own (the end-to-end fixtures). The default is the Bureau's durable engine:
   * the one that owns the Bureau's runs, so a cancel from the console is fenced by their owner
   * and the live feed sees them. A replacement is a second engine over the same storage and the
   * host disposes it, so it must register its own workflows and run no background tasks of its
   * own on the Bureau's runs.
   */
  readonly createConsoleEngine?: (
    storage: Storage,
  ) => RegistryAgnosticEngine | Promise<RegistryAgnosticEngine>;
  /**
   * Replaces how the host builds a panel's page and how long it waits (COR-2219), for a test that
   * counts, stalls or times a build without a real one. The defaults are `buildPanelPage` and the
   * platform's timers, with the deadline `PANEL_BUILD_DEADLINE_MILLISECONDS`.
   */
  readonly panelBuild?: Pick<PanelMountOptions, 'build' | 'clock'>;
  /** The few Weft server settings a host may tune for the engine API it relays. */
  readonly engineServer?: Pick<
    ServeOptions,
    'cancellationGracePeriodMs' | 'workerReconnectGracePeriodMs'
  >;
  /**
   * The model steps sent to paired Workers (COR-3669), made by a caller whose
   * {@link HostOptions.extraAgents} answer with them. The host attaches and stops them, and makes its
   * own when it is given none.
   */
  readonly workerModelSteps?: WorkerModelSteps;
  /** Agents to define beside the ones the plugins contribute, for tests that need an agent of their own. */
  readonly extraAgents?: ExtraAgents;
  /** Reviewed operation contributions and their background worker, owned by the host. */
  readonly reviewedOperations?: {
    readonly agents: AgentDefinitions;
    readonly reviewPolicy: NonNullable<BureauOptions['reviewPolicy']>;
    readonly operations: NonNullable<BureauHandlerOptions['operations']>;
    readonly reviewEffects: NonNullable<BureauHandlerOptions['reviewEffects']>;
    readonly releasePlugin: BureauPluginEntry;
    readonly attach: (bureau: Bureau<AgentDefinitions>) => Promise<{ dispose(): Promise<void> }>;
  };
  /**
   * Tools to offer beside the ones tool sources bring: an agent file may name them and the catalog
   * lists them with their tier. The sample world's built-in tools (Lookup order, Issue refund and
   * Triage refunds) are offered this way, so a screen that says whether a tool is dangerous can
   * read it from the catalog.
   */
  readonly extraTools?: Readonly<Record<string, Tool>>;
  /** Egress policy for configured A2A peers; tests may allow an explicit loopback destination. */
  readonly a2aPeerEgressPolicy?: EgressPolicy;
  /** Fetch implementation for configured peers; used by end-to-end fixtures to observe requests. */
  readonly a2aPeerFetch?: typeof fetch;
  /** Observes nonterminal updates from a configured peer during durable recovery. */
  readonly a2aPeerRecoveryUpdate?: (update: A2APeerUpdate) => void;
  /**
   * The code-defined agents that opt into A2A (COR-1819): each is served at
   * `/bureau/a2a/<name>` with an Agent Card, as a file agent with `a2a: true` is. Every name must
   * be an agent the host defines (one a plugin contributes, or one of {@link HostOptions.extraAgents}) and a
   * valid A2A name, or the host does not start. Defaults to none, so a code agent is reachable
   * over A2A only when it is named here.
   */
  readonly a2aAgents?: readonly string[];
  /**
   * The package plugins to load, in order. Defaults to the workspace's own (`plugins.ts`). A host
   * started with others, such as a test's fixtures, loads exactly these. The array is copied
   * before the host opens anything. The folder plugins (COR-1881) load after them, whatever this is.
   */
  readonly plugins?: readonly BureauPluginEntry[];
  /**
   * Leaves the built-in `bureau` plugin out of Settings › Plugins. The Bureau still supplies its
   * tools; only the listing and the manager's entry for it go. The showcase host sets it, because the
   * sample world's plugin list (decisions.md, "Plugins: the sample world uses real plugins") holds
   * the plugins a person adds, never Interborough's own.
   */
  readonly omitBuiltInPlugin?: boolean;
  /**
   * Plugin folders to load as well, each marked `development-source` (`--plugin <path>` on the
   * development entry). They load like the folders in Bungalow's `plugins/`. Copied before the host
   * opens anything.
   */
  readonly developmentPlugins?: readonly string[];
  /** Receives the host's progress lines, such as one per plugin at startup. Defaults to `console.info`. */
  readonly log?: (message: string) => void;
  /**
   * Replaces Bureau's provider resolver, which {@link Host.generateFor} calls with the host's provider
   * definitions and the provider, model, and API key from Bungalow's secret. For tests that stand a fake client in for the SDK.
   */
  readonly resolveProviderGenerate?: typeof resolveProviderGenerate;
  /**
   * Builds the provider resolver from the host's {@link RunAgentLookup}, in place of
   * {@link HostOptions.resolveProviderGenerate}, for a resolver whose generate answers by whose run
   * it is. The showcase host passes it, so a built-in agent's step that a model override sent to the
   * provider still answers from the agent's script (`showcase.ts`).
   */
  readonly resolveProviderGenerateFor?: (
    agentOfRun: RunAgentLookup,
  ) => typeof resolveProviderGenerate;
  /**
   * What the ChatGPT plan reaches (COR-3127): the issuer, the plan endpoint and the callback
   * listener, with the clock. For tests that stand fakes in for them; a person's host passes none.
   */
  readonly chatgptPlan?: Omit<ChatgptPlanOptions, 'available' | 'store' | 'eligibility'> &
    Partial<Pick<ChatgptPlanOptions, 'eligibility'>>;
  /** Receives the host's startup warnings. Defaults to `console.warn`. */
  readonly warn?: (message: string) => void;
  /**
   * The version this host runs, recorded with its `host.started` audit event so the audit log can
   * say "Server started, Interborough 2.4.1". Left out, the event carries no version and the log
   * names the host alone. The showcase host passes the sample world's (`showcase.ts`).
   */
  readonly version?: string;
  /**
   * Which runtime settings the Bureau holds to their code options (`settings.locked`, each with
   * the reason it is held), so the settings page shows them read-only and says why. A person's
   * host locks none; the end-to-end host locks one, so the page's locked state is exercised
   * against the real Bureau. A remote host adds the settings its shared storage requires.
   */
  readonly settings?: SettingsOptions;
  /**
   * Whether this is the development host (`dev.ts`). It serves the reload stream at
   * `/__dev/reload` and injects its client into the development document template, and {@link Host.notifyRebuilt}
   * sends the reload. A host without it has no such route and serves the page as built. Defaults
   * to `false`.
   */
  readonly development?: boolean;
  /**
   * What to do when a person asks the host to restart (`POST /host/restart`). The entry that owns
   * the process stops the host and exits with `RESTART_EXIT_CODE`, which its supervisor answers by
   * starting the host again. The host calls it once, after it has answered the request, so a second
   * request while the first is in flight is answered and ignored. A host without it registers no
   * `POST` on the route, so a restart request is a 404, and `GET /host/restart` reports it
   * unavailable.
   */
  readonly onRestartRequested?: () => void | Promise<void>;
  /**
   * How long a probe of a tool source that is not saved yet (`POST /host/tool-sources/<id>/probe`)
   * may take to connect and list its tools before the host answers that the source did not
   * answer. Defaults to ten seconds.
   */
  readonly toolSourceProbeTimeoutMilliseconds?: number;
  /**
   * Alert rules the Bureau's engine evaluates against its own metrics, passed through as
   * `BureauOptions.alerts`, such as a `storage.size` rule. A firing rule is listed under Needs
   * attention. Omitted, the host configures none.
   */
  readonly alerts?: AlertingOptions;
  /**
   * How often, in milliseconds, the Bureau's engine reports its storage's size, passed through as
   * `BureauOptions.storageSizeReportIntervalMs` (COR-2009). Omitted, every minute; `0` turns the
   * report off, which the showcase does so its sample world's one 1.6 GB reading stands.
   */
  readonly storageSizeReportIntervalMilliseconds?: number;
  /**
   * The runtime services the host and its Bureau run on, passed through as `BureauOptions.runtime`
   * (COR-2009): its clock stamps every record the Bureau and its engine write, and the host's own
   * times (when its plugins loaded, its workers' ages, the nightly clean-up) read it too. The
   * showcase runs its sample world on an offset clock this way. Omitted, the process's own clock and
   * timers.
   */
  readonly runtime?: RuntimeServices;
  /**
   * The clock of the times a person reads in a chat, passed through as `BureauOptions.displayClock`,
   * which names the messages that do not take it (COR-3319), and of the approvals the demo plugin
   * signs. The design-review capture holds it still, so two boots of one revision show the same times
   * on it, while {@link HostOptions.runtime} runs on in real time for every lease and timer. A toolbox
   * in {@link HostOptions.extraAgents} that signs approvals must be built with its `now` as
   * `approvalNow`. Omitted, as every host a person runs omits it, those times are read as they always
   * were.
   */
  readonly displayClock?: RuntimeClock;
  /**
   * Where a run gets its id when its start names none, passed through as
   * `BureauOptions.generateWorkflowId` (COR-2952). The showcase's sample world gives its workflow
   * runs ids it derives from its story, so the Run ID the run page shows is the same each time it
   * is seeded. Omitted, each is a random UUID.
   */
  readonly generateWorkflowId?: () => string;
  /**
   * The HTTP client hook deliveries send with, passed through as `BureauOptions.webhooks.fetch`
   * (COR-2009). The showcase answers every delivery itself, so its sample hooks keep delivery
   * records without ever posting to the real addresses they name. Omitted, the global `fetch`.
   */
  readonly hookFetch?: typeof fetch;
  /**
   * The nightly clean-up of expired records (COR-2009): the IANA time zone its 3:00 AM is in, which
   * defaults to the process's, and the clock it reads, which defaults to `Date.now`. The showcase
   * pins both to its sample world.
   */
  readonly nightlyCleanUp?: {
    /** The IANA time zone the nightly time is in, such as `America/Chicago`. */
    readonly timeZone?: string;
    /** The clock the clean-up reads, in milliseconds since the epoch. */
    readonly now?: () => number;
  };
  /**
   * Who a request to Interborough's own operations acts as, and the scopes of Interborough's API it
   * holds (`src/lib/api-scopes.ts`): the seven `/api` operations, the Bureau operations and AG-UI
   * runs the pages call, and the plugin and provider settings check them (`scope-gate.ts`).
   * Omitted, every request is the local person holding every scope, because Interborough is
   * single-user for now.
   */
  readonly apiPrincipal?: (request: Request) => ApiPrincipal;
};

/**
 * A running Interborough host: its origin, the Bureau and engine behind it, Weft's server, and the
 * means to stop it.
 */
export type Host = {
  /** The exact public listener routes, classified before registration. */
  readonly routeInventory: readonly HostRouteInventoryEntry[];
  /** The origin the host listens on, `http://127.0.0.1:<port>/`. */
  readonly url: URL;
  /** The Bureau, running on Bungalow's database. */
  readonly bureau: Bureau<AgentDefinitions>;
  /** The engine behind the Engine console: the Bureau's durable engine unless the host was given another. */
  readonly engine: RegistryAgnosticEngine;
  /** Weft's server, which owns the listening socket. */
  readonly server: WeftServer;
  /** The legacy deployment identifier persisted by Bungalow. */
  readonly deploymentId: string;
  /** The stable logical workspace identity, distinct from this process's runtime instance. */
  readonly workspaceId: string;
  /** A process-local identity that is intentionally not used as the durable memory tenant. */
  readonly runtimeInstanceId: string;
  /**
   * Where the Bureau and the engine share their database: the SQLite file, or the Postgres server
   * and database name with no credential. The connection URL carries the password, so the host
   * never hands it out.
   */
  readonly database: HostDatabase;
  /**
   * Where the host's state lives, as a person reads it: the SQLite file's directory, or the
   * configured Postgres database. It holds no credential; `dev.ts` and `serve.ts` print it.
   */
  readonly stateDescription: string;
  /**
   * The generate for an agent assigned a model in the Bureau's catalog, resolved through Bureau's
   * provider path with the API key from Bungalow's secrets. Throws for a model the catalog does
   * not hold.
   */
  generateFor(selection: ModelSelection): GenerateFunction;
  /**
   * The connection a saved model choice (`provider/model`) names: the same identifier on every
   * start. `undefined` when the home holds no plan or key for the provider.
   */
  connectionForChoice(choice: string): Promise<RegisteredConnection | undefined>;
  /**
   * Change the model providers without a restart: connect one with its key, edit the catalog, or
   * read the configuration again. A remote host refuses a change with
   * {@link ProviderWriteLockedError}, reason `deployment`. See {@link ProviderManager}.
   */
  readonly providers: Pick<
    ProviderManager,
    'connect' | 'disconnect' | 'editCatalog' | 'reload' | 'snapshot'
  >;
  /**
   * The plugins the host loads: report each with the owner's choices and its secrets, store the
   * choices (`plugins.<name>` in `configuration.json`, applied on the next start), and store a
   * secret a plugin declared, which a plugin that needs it uses at once. A remote host refuses a
   * change with {@link PluginWriteLockedError}, reason `deployment`. See {@link PluginManager}.
   */
  readonly plugins: Pick<PluginManager, 'snapshot' | 'update' | 'saveSecret'>;
  /**
   * The nightly clean-up of expired records (COR-2009): its standing, which `GET /host/clean-up`
   * serves, and a clean-up by hand, which `POST /host/clean-up` runs. See {@link NightlyCleanUp}.
   */
  readonly cleanUp: Pick<NightlyCleanUp, 'standing' | 'cleanUpNow'>;
  /**
   * The queue every writer of `configuration.json` runs its read-change-write through, so two
   * writers never start from text the other is about to replace. The provider manager uses it;
   * another writer of the file takes it from here (`configuration-queue.ts`).
   */
  readonly configurationQueue: ConfigurationQueue;
  /**
   * The executable skills the host discovered from the `skills` sources in `configuration.json`,
   * and the one way they change: deciding whether a source is trusted, which is written to the
   * file, applied, and recorded in the audit trail as `skill.source.trusted`. A remote host
   * refuses a change with {@link SkillWriteLockedError}, reason `deployment`. See {@link SkillManager}.
   */
  readonly skills: Pick<SkillManager, 'setTrust' | 'refresh' | 'standing'>;
  /**
   * The saved MCP and OpenAPI tool sources: connect or remove one, start an OAuth sign-in, and
   * read where each stands. Credentials are encrypted at rest and never returned. A change is
   * listed after the host starts again; a remote host refuses one with
   * {@link ToolSourceWriteLockedError}, reason `deployment`. See {@link ToolSourceManager}.
   */
  readonly toolSources: Pick<
    ToolSourceManager,
    | 'probe'
    | 'test'
    | 'connect'
    | 'configureTools'
    | 'remove'
    | 'affectedAgents'
    | 'snapshot'
    | 'authorize'
    | 'completeAuthorization'
  >;
  /**
   * A point-in-time reading of the host's own state: the Bureau's diagnostics, the engine server's
   * lease, workers, and connections, the build it serves, and the providers it offers. It holds no
   * credential: a provider is its name and its models. The lock holder is left out, because it is
   * always this process while the host runs.
   */
  diagnostics(): HostDiagnostics;
  /**
   * Tell every open page of a development host that the build has been replaced, so each reloads.
   * Call it after a successful rebuild. It does nothing on a host started without `development`.
   */
  notifyRebuilt(): void;
  /** Refresh the native document application after a successful child build. */
  refreshBrowserDocuments(): Promise<void>;
  /** Stop listening, shut the Bureau and the engine down, close the database, and release the lock. */
  close(): Promise<void>;
};

/**
 * The installation's approval secret. Locally it is created on first use and kept in Bungalow's
 * `secrets/`. Remotely it is the variable Bungalow names (`INTERBOROUGH_SECRET_APPROVAL_SECRET`),
 * the same on every host, and a host without it does not start: a secret one host made up would
 * not verify an approval another host signed.
 */
async function approvalSecret(bungalow: Bungalow): Promise<string> {
  const existing = await bungalow.deploymentSecrets.read(APPROVAL_SECRET_KEY);
  if (existing !== undefined) return existing;
  if (!bungalow.deploymentSecrets.writable) {
    throw new Error(
      `${bungalow.deploymentSecrets.location(APPROVAL_SECRET_KEY)} is not set. Remote mode needs it: it signs the approvals every host verifies.`,
    );
  }
  const created = `${crypto.randomUUID()}${crypto.randomUUID()}`;
  await bungalow.deploymentSecrets.write(APPROVAL_SECRET_KEY, created);
  return created;
}

async function delegationSecret(bungalow: Bungalow): Promise<string> {
  const existing = await bungalow.deploymentSecrets.read(DELEGATION_SECRET_KEY);
  if (existing !== undefined) return existing;
  if (!bungalow.deploymentSecrets.writable) {
    throw new Error(
      `${bungalow.deploymentSecrets.location(DELEGATION_SECRET_KEY)} is not set. Remote mode needs it: it signs durable child-run authority grants every host verifies.`,
    );
  }
  const created = `${crypto.randomUUID()}${crypto.randomUUID()}`;
  await bungalow.deploymentSecrets.write(DELEGATION_SECRET_KEY, created);
  return created;
}

/**
 * The guards the two public surfaces get: with no public origin, the loopback guard itself; with
 * one, a guard that also admits that origin's `Host` for the paths of its own surface only, so no
 * allowlist decides for a route that did not ask for an entry.
 */
/**
 * The addresses `/host/paths` reports under `origin`, the one a caller reaches: the A2A directory
 * card, and where a trigger that receives is sent its deliveries (`/triggers/`, then the workflow's
 * identifier; COR-2171).
 */
function reachableAddresses(origin: string): {
  readonly a2aDirectoryUrl: string;
  readonly triggersUrl: string;
} {
  return {
    a2aDirectoryUrl: `${origin}${BUREAU_PATH_PREFIX}/a2a/.well-known/agent-card.json`,
    triggersUrl: `${origin}${TRIGGER_ROUTE.slice(0, TRIGGER_ROUTE.indexOf(':'))}`,
  };
}

function publicOriginGuards(
  port: () => number,
  publicOrigin: URL | undefined,
  loopback: (request: Request) => Response | undefined,
): {
  readonly bureau: (request: Request) => Response | undefined;
  readonly trigger: (request: Request) => Response | undefined;
} {
  if (publicOrigin === undefined) return { bureau: loopback, trigger: loopback };
  return {
    bureau: createRequestGuard(port, publicOrigin),
    trigger: createRequestGuard(port, publicOrigin, ['triggers']),
  };
}

/**
 * Hosted mode's checks (COR-2273), or `undefined` when it is off. A missing or unusable setting,
 * a second way to sign in, or no member directory throws here, before anything is opened.
 */
function hostedIngressForHost(
  options: HostOptions,
  environment: BungalowEnvironment,
  a2aOrigin: URL | undefined,
): HostedIngress | undefined {
  const settings = resolveHostedSettings(environment);
  if (settings === undefined) return undefined;
  if (a2aOrigin !== undefined)
    throw new Error(
      `Hosted mode serves one origin: unset ${PUBLIC_ORIGIN_VARIABLE} (--a2a-public-origin).`,
    );
  if (options.sharedBrowserSignIn !== undefined)
    throw new Error('Hosted mode and shared browser sign-in cannot both be configured.');
  const configured = options.workspaceAuthentication;
  if (
    configured?.workspace === undefined ||
    typeof configured.scopes !== 'function' ||
    configured.authentication !== undefined
  )
    throw new Error(
      'Hosted mode needs workspaceAuthentication with a workspace directory and scopes, and no other authentication (INTERBOROUGH_HOST_CONFIGURATION).',
    );
  return createHostedIngress({
    settings,
    workspace: configured.workspace,
    scopes: configured.scopes,
    now: options.accessIdentity?.now ?? Date.now,
    fetch: options.accessIdentity?.fetch,
    warn: options.warn ?? ((message) => console.warn(message)),
  });
}

/**
 * The trusted deployment facts: what the home says it is (never inferred from its mode), and
 * whether hosted ingress is on. Only one person's own machine, held by one instance, that can also
 * keep a local credential is the user's installation. A hosted host (COR-3303) or a shared home
 * with a writable local store is not, and names no environment, so the plan is refused as
 * `deployment`.
 */
function environmentOfHost(
  hosted: HostedIngress | undefined,
  capabilities: Parameters<typeof installationEnvironment>[0],
  localCredentialStorage: boolean,
): ReturnType<typeof installationEnvironment> {
  return hosted === undefined
    ? installationEnvironment(capabilities, localCredentialStorage)
    : undefined;
}

/**
 * Why this host never runs Codex, or `undefined` where it may (COR-3660): the one place that decides
 * it. A host has members when it has a workspace directory, also while one person is in it, and no
 * setting turns Codex back on.
 */
function codexRefusal(options: HostOptions): string | undefined {
  return options.workspaceAuthentication === undefined ? undefined : CODEX_ONE_PERSON_ONLY;
}

/** Who is told that a call an API key set off waits: the one person here, or nobody with members. */
function notifiedOwnerOf(options: HostOptions): string | undefined {
  return options.workspaceAuthentication === undefined ? ANONYMOUS_LOCAL_OWNER : undefined;
}

/** The plugins' last listings: without the ones of `codex`, on a host that never runs it (COR-3660). */
function pluginListingsOf(
  memory: ToolListingMemory,
  codex: BureauPluginEntry,
  refusal: string | undefined,
): ToolListingMemory {
  return refusal === undefined ? memory : withoutListingOf(memory, pluginListingOwner(codex));
}

/** The operator's member directory: in hosted mode, the one read before the host opened. */
function directoryOption(
  options: HostOptions,
  hosted: HostedIngress | undefined,
): { readonly workspace?: WorkspaceMembershipOptions } {
  const workspace = hosted?.workspace ?? options.workspaceAuthentication?.workspace;
  return workspace === undefined ? {} : { workspace };
}

/**
 * Who the public listener admits: the host's authority over its configured credentials. Hosted
 * mode admits an Access token and nothing else, the A2A key included.
 */
async function createListenerAuthority(listener: {
  readonly options: HostOptions;
  readonly workspace: WorkspaceMembershipOptions;
  readonly hosted: HostedIngress | undefined;
  readonly sharedBrowser: ReturnType<typeof createSharedBrowserSignIn> | undefined;
  readonly a2a: Parameters<typeof createHostAuthority>[1];
  readonly managedA2aKeys: { hasIssued(): Promise<boolean> };
}) {
  const { options, workspace, hosted, sharedBrowser, a2a, managedA2aKeys } = listener;
  const sharedWeb = options.sharedBrowserSignIn !== undefined;
  const injected = options.workspaceAuthentication;
  const authentication = hosted
    ? undefined
    : await combineHostAuthentication(injected?.authentication, sharedWeb ? undefined : a2a);
  const authority = await createHostAuthority(
    workspace,
    authentication,
    injected === undefined,
    hosted ?? sharedBrowser,
    sharedWeb ? a2a : undefined,
    !sharedWeb && injected === undefined
      ? async () => !(await managedA2aKeys.hasIssued())
      : undefined,
  );
  return { authentication, authority };
}

function validateWorkspaceConfiguration(
  options: HostOptions,
  workspaceId: string,
  hosted: boolean,
): void {
  const configured = options.workspaceAuthentication;
  if (
    configured !== undefined &&
    ((!hosted && !configured.authentication && !options.sharedBrowserSignIn) ||
      configured.workspace?.workspaceId !== workspaceId)
  )
    throw new Error('Workspace authentication requires credentials and this workspace directory.');
  if (options.sharedBrowserSignIn && !configured)
    throw new Error('Shared browser sign-in requires a workspace directory.');
}

function sharedBrowserForHost(
  options: HostOptions,
  workspace: WorkspaceMembershipOptions,
  storage: Storage,
  a2aOrigin: URL | undefined,
) {
  const configured = options.sharedBrowserSignIn;
  if (!configured) return undefined;
  if (a2aOrigin?.origin === configured.origin)
    throw new Error('The shared web and A2A origins must be distinct.');
  return createSharedBrowserSignIn(configured, workspace, storage);
}

function sharedConnectorDirectory(
  workspace: WorkspaceMembershipOptions,
  enabled: boolean,
): WorkspaceMembershipOptions {
  if (!enabled) return workspace;
  return {
    ...workspace,
    resolveMembership: (credential) =>
      workspace.resolveMembership(
        credential.method === 'connector-token'
          ? { ...credential, method: 'browser-session' }
          : credential,
      ),
  };
}

function hostRequestGuards(
  port: () => number,
  a2aOrigin: URL | undefined,
  browser: ReturnType<typeof createSharedBrowserSignIn> | undefined,
  browserOrigin: string | undefined,
  hosted: HostedIngress | undefined,
) {
  // Hosted mode has one origin and one rule for every route; no loopback or public exception.
  if (hosted !== undefined)
    return {
      refuse: hosted.refuse,
      refuseBureau: hosted.refuse,
      refuseTrigger: hosted.refuse,
      // Hosted admission refuses a Worker's machine call first; this refuses its public `Host` too.
      refuseMachine: createRequestGuard(port),
    };
  const loopback = createRequestGuard(port);
  const refuse = browserOrigin ? createSharedWebGuard(new URL(browserOrigin), loopback) : loopback;
  const { bureau: a2a, trigger } = publicOriginGuards(port, a2aOrigin, loopback);
  return {
    refuse,
    refuseBureau: (request: Request) =>
      browser?.matches(request) ? refuse(request) : a2a(request),
    refuseTrigger: trigger,
    refuseMachine: loopback,
  };
}

/** The addresses besides the loopback listener, as `hostRequestGuards` admits them. */
function hostAddresses(
  hosted: HostedIngress | undefined,
  browser: ReturnType<typeof createSharedBrowserSignIn> | undefined,
  browserOrigin: string | undefined,
): HostAddresses {
  return {
    hosted: hosted?.publicOrigin.origin,
    shared:
      browser && browserOrigin
        ? { origin: browserOrigin, matches: browser.matches, publicRequest: browser.publicRequest }
        : undefined,
  };
}

/** Open each loopback application, now that the listener has its port. */
async function openLoopbackApplications(
  port: number,
  ...applications: readonly ({ listen(port: number): Promise<void> } | undefined)[]
) {
  await Promise.all(applications.map(async (application) => application?.listen(port)));
}

async function startPrivateSettingsServer(
  options: SharedBrowserSignInOptions | undefined,
  authority: HostAuthority,
  port: () => number,
  held: Held,
  buildDirectory: string,
  addresses: HostAddresses,
) {
  const hooks =
    options === undefined
      ? desktopSettingsServerHooks(authority, port)
      : sharedBrowserServerHooks(authority, options.origin, port);
  const privateDirectory = join(buildDirectory, 'private');
  const create = options?.createPrivateServer;
  const open = create
    ? (publicOrigin: string) => create(hooks, publicOrigin)
    : (await Bun.file(join(privateDirectory, 'current.json')).exists())
      ? async (publicOrigin: string) => {
          const { readProductionGeneration } =
            await import('@lostgradient/velveteen/build/publication');
          const { createApplication } = await import('@lostgradient/velveteen/server');
          return createApplication({
            publicOrigin,
            generation: await readProductionGeneration(privateDirectory),
            hooks,
          });
        }
      : undefined;
  const server = open && (await openAtAddresses(open, addresses));
  if (server) held.privateServer = server;
  return server;
}

const localBureauScopes = createScopeVocabulary([
  ...WEFT_SCOPE_VOCABULARY.scopes,
  ...BUREAU_SCOPES,
]);

function bureauAuthenticationOptions(
  /** Set for a host whose credentials only the host's authority can verify. */
  browser: object | undefined,
  configured: HostWorkspaceAuthentication | undefined,
  authentication: Parameters<typeof createHostAuthority>[1],
  authority: HostAuthority,
  credentialedA2a: boolean,
) {
  if (browser) return { authenticateRequest: authority.authenticateCredential };
  if (!configured && !credentialedA2a) {
    return {
      unauthenticatedAccess: 'allow' as const,
      authenticateRequest: async (request: Request) =>
        request.headers.has('authorization') || request.headers.has('x-api-key')
          ? authority.authenticateCredential(request)
          : unauthenticatedLocalAuthContext(localBureauScopes),
    };
  }
  if (configured) return { authentication: authentication! };
  return {
    unauthenticatedAccess: 'allow' as const,
    ...(authentication === undefined ? {} : { authentication }),
  };
}

/** The operations the host adds to the Bureau's: the connections', and an embedder's reviewed ones. */
function contributedOperations(
  connections: NonNullable<BureauHandlerOptions['operations']>,
  reviewed: HostOptions['reviewedOperations'],
): Pick<BureauHandlerOptions, 'operations' | 'reviewEffects'> {
  if (reviewed === undefined) return { operations: connections };
  return {
    operations: [...connections, ...reviewed.operations],
    reviewEffects: reviewed.reviewEffects,
  };
}

async function attachReviewedWorker(
  held: Held,
  reviewed: HostOptions['reviewedOperations'],
  bureau: Bureau<AgentDefinitions>,
): Promise<void> {
  if (reviewed !== undefined) held.reviewedWorker = await reviewed.attach(bureau);
}

/**
 * Where the `/bureau` prefix comes off a request before the Bureau handler sees it, or `undefined`
 * for a path that does not literally start with the prefix, which it never cuts a fixed number of
 * characters off. It refuses nothing else: an identifier a client percent-encodes into a path (a
 * thread id `team/standup` is `team%2Fstandup`) is the Bureau's to decode, for the local owner as
 * before. A request through the public origin with an ambiguous path never gets here: the guard of
 * `/bureau/*` refuses it first (`request-guard.ts`).
 */
function withoutBureauPrefix(request: Request): Request | undefined {
  const raw = rawPathOf(request);
  if (raw !== BUREAU_PATH_PREFIX && !raw.startsWith(`${BUREAU_PATH_PREFIX}/`)) return undefined;
  const url = new URL(request.url);
  url.pathname = raw.slice(BUREAU_PATH_PREFIX.length) || '/';
  return new Request(url, request);
}

function missingBuild(): Response {
  return new Response(
    'Interborough has not been built. Run `bun run --filter=@lostgradient/interborough build`.',
    { status: 503 },
  );
}

function reportBoundListener(
  environment: BungalowEnvironment,
  log: (message: string) => void,
  port: number,
): void {
  if (environment['INTERBOROUGH_STARTUP_PROFILE'] === '1') {
    log(`STARTUP ${JSON.stringify({ stage: 'bound-listener', port })}`);
  }
}

async function openHostDocuments(
  open: HostOptions['openDocumentCandidate'],
  held: Held,
  buildDirectory: string,
  addresses: HostAddresses,
) {
  const published = publishedBrowserBuildDirectory(buildDirectory);
  const openAt =
    open ??
    (published === undefined
      ? undefined
      : (publicOrigin: string) => openPublishedNativeDocuments(published, publicOrigin));
  const application = openAt && (await openAtAddresses(openAt, addresses));
  if (application !== undefined) held.documentCandidate = application;
  return {
    listen: async (port: number) => application?.listen(port),
    browserBuild: published ?? buildDirectory,
    ordinaryDocument: (request: Request) => application?.fetch(request) ?? missingBuild(),
    candidateAssets:
      application === undefined ? undefined : (request: Request) => application.fetch(request),
    unclaimed(request: Request): Response | Promise<Response> {
      if (application !== undefined && isDocumentRequest(request))
        return application.fetch(request);
      return new Response('Not found', { status: 404 });
    },
  };
}

/**
 * The handler of `POST /host/restart` for a host that restarts through `restart`: answer `202`,
 * then run `restart` once. The callback stops the host, which closes its connections, so it runs in
 * a later turn of the event loop rather than before the answer is written. A second request while
 * one is in flight changes nothing. A failure is reported and clears the request, so the person
 * can ask again; the entry's callback exits the process itself.
 */
/**
 * The runtime services, display clock and run-id source the host passes its Bureau, each only when
 * it was given one.
 */
function runtimeBureauOptions(
  options: Pick<HostOptions, 'runtime' | 'displayClock' | 'generateWorkflowId'>,
): Pick<BureauOptions, 'runtime' | 'displayClock' | 'generateWorkflowId'> {
  return {
    ...(options.runtime === undefined ? {} : { runtime: options.runtime }),
    ...(options.displayClock === undefined ? {} : { displayClock: options.displayClock }),
    ...(options.generateWorkflowId === undefined
      ? {}
      : { generateWorkflowId: options.generateWorkflowId }),
  };
}

/**
 * How the skill manager watches its directories (COR-2100): the host's own choice for the agent and
 * workflow files, its warning sink and its runtime, each only when the host was given one.
 */
function skillWatchOptions(
  options: Pick<HostOptions, 'directoryWatch' | 'warn' | 'runtime'>,
): Pick<SkillManagerOptions, 'watch' | 'warn' | 'runtime'> {
  return {
    ...(options.directoryWatch === undefined ? {} : { watch: options.directoryWatch }),
    ...(options.warn === undefined ? {} : { warn: options.warn }),
    ...(options.runtime === undefined ? {} : { runtime: options.runtime }),
  };
}

function restartHandler(restart: () => void | Promise<void>): () => Response {
  let requested = false;
  return () => {
    if (!requested) {
      requested = true;
      setImmediate(() => {
        void Promise.resolve()
          .then(restart)
          .catch((error: unknown) => {
            requested = false;
            console.error('The restart failed.', error);
          });
      });
    }
    return Response.json({ restarting: true }, { status: 202 });
  };
}

/** A request guard: the refusal to send, or `undefined` to let the request through. */
/** Where the engine's private listener is, once it is up. */
type EngineUpstream = { readonly url: string; readonly key: string };

/** Project the host-only sharing availability beside the verified principal. */
async function hostPrincipalResponse(
  request: Request,
  authority: HostAuthority,
  memorySharingAvailable: HostWorkspaceAuthentication['memorySharingAvailable'],
): Promise<Response> {
  const context = await authority.authenticate(request);
  if (context instanceof Response) return context;
  const principal = context.principal;
  const membership = principal?.workspace;
  if (principal === undefined || membership === undefined)
    return new Response('Workspace membership required', { status: 403 });
  let memorySharing = false;
  try {
    memorySharing = (await memorySharingAvailable?.(membership)) === true;
  } catch {
    // A directory that cannot prove an eligible recipient must not invite a refused share.
  }
  return Response.json({
    method: principal.method,
    subject: principal.subject ?? null,
    scopes: [...principal.scopes],
    workspace: { ...membership, memorySharing },
  });
}

/** The directory's private availability projection, if this host configured one. */
function memorySharingAvailableOf(
  options: HostOptions,
): HostWorkspaceAuthentication['memorySharingAvailable'] {
  return options.workspaceAuthentication?.memorySharingAvailable;
}

function snapshotHostOptions(options: HostOptions): HostOptions {
  const shared = options.sharedBrowserSignIn;
  if (shared === undefined) return options;
  return {
    ...options,
    sharedBrowserSignIn: {
      ...shared,
      oauth: {
        ...shared.oauth,
        scopes: [...shared.oauth.scopes],
        startingScopes: [...shared.oauth.startingScopes],
        scopeDescriptions: { ...shared.oauth.scopeDescriptions },
        operationScopes: { ...shared.oauth.operationScopes },
      },
      ...(shared.keyManagement === undefined ? {} : { keyManagement: { ...shared.keyManagement } }),
    },
  };
}

function decorateOwnedStorage(
  storage: Storage,
  decorator: HostOptions['decorateStorageForTesting'],
): Storage {
  return decorator?.(storage) ?? storage;
}

/** A test or embedding may supply its own complete package-plugin list. */
function codexPluginForHost(
  options: HostOptions,
  plugin: BureauPluginEntry,
): readonly BureauPluginEntry[] {
  return options.plugins === undefined ? [plugin] : [];
}

/** Start the host. The caller owns it and must `close()` it. */
export async function startHost(options: HostOptions = {}): Promise<Host> {
  options = snapshotHostOptions(options);
  const incarnationId = randomUUID();
  // The clock the host's own times are read from: its runtime's, so they agree with its Bureau's.
  const clock = options.runtime?.clock ?? { now: () => Date.now() };
  // When this start began. `host.started` is stamped with it, not with the moment the listener is
  // up: the engine notices the occurrences a schedule missed while the host was off as the Bureau
  // comes up, and which of the two was stamped first was a race (COR-2920). A start is the cause of
  // what it finds, so its record is never newer than a `schedule.missed` it led to.
  const startBeganAt = clock.now();
  // The demo plugin's agents are named `demo:<name>`, and Bureau skips a plugin whose contribution
  // takes a name a host option already holds. That is a mistake in whoever named the extra agent,
  // so it stops the host before anything opens, rather than silently dropping the plugin.
  for (const name of DEMO_AGENT_NAMES) {
    const id = `demo:${name}`;
    const extra = { ...options.extraAgents?.agents, ...options.extraAgents?.withBureauTools };
    if (Object.hasOwn(extra, id)) {
      throw new Error(
        `The extra agent "${id}" has the name of an agent the demo plugin contributes, which would clash with it. Give it another name.`,
      );
    }
  }
  const environment = { ...(options.environment ?? processEnvironment()) };
  // The caller's lock list is read before the first await, so a later change to it cannot reach the Bureau.
  const callerLocks = { ...options.settings?.locked };
  // The A2A allowlist is read the same way: after the first await it would be the caller's live array.
  const a2aAgents = options.a2aAgents === undefined ? undefined : [...options.a2aAgents];
  // The plugin lists are read the same way, so the Bureau and the routes see the plugins this host was started with.
  const packagePlugins = [
    ...(options.plugins ?? workspacePlugins(options.displayClock)),
    ...(options.reviewedOperations === undefined ? [] : [options.reviewedOperations.releasePlugin]),
  ];
  const developmentPlugins = [...(options.developmentPlugins ?? [])];
  const log = options.log ?? ((message: string) => console.info(message));
  // The public origin (COR-1904, COR-2169) is read from the caller's environment before it can
  // change, and a malformed one, or the name it had before it was renamed, stops the host before
  // anything opens.
  const a2aPublicOrigin = resolvePublicOrigin(environment);
  // Hosted mode (COR-2273) is checked next, and reads the actors file, before anything opens.
  const hosted = hostedIngressForHost(options, environment, a2aPublicOrigin);
  // The tables are copied before the first await, like the other caller-owned options, so a later
  // change to the caller's objects cannot reach a lookup. The claimed Postgres storage below still
  // comes from the built-in Postgres factory, as the callback always did.
  const databaseKinds: DatabaseKinds = { ...(options.databaseKinds ?? DEFAULT_DATABASE_KINDS) };
  const contentKinds: ContentKinds = { ...(options.contentKinds ?? DEFAULT_CONTENT_KINDS) };
  const openHome = options.openHome ?? openBungalow;
  const decorateStorageForTesting = options.decorateStorageForTesting;
  let claimedRemoteStorage: Storage | undefined;
  let bungalow: Bungalow;
  try {
    bungalow = await openHome({
      name: APPLICATION_NAME,
      environment,
      ...(options.secretProvider === undefined ? {} : { secretProvider: options.secretProvider }),
      ...(options.writableConfiguration === undefined
        ? {}
        : { writableConfiguration: options.writableConfiguration }),
      ...(options.workspaceId === undefined ? {} : { workspaceId: options.workspaceId }),
      databaseWorkspaceClaim: async (database, prefix, workspaceId) => {
        // Required deployment secrets must be present before opening its database. The
        // normal secret readers below still validate their values before starting engines.
        for (const variable of [
          'INTERBOROUGH_SECRET_APPROVAL_SECRET',
          'INTERBOROUGH_SECRET_ANSWER_ENCRYPTION_KEY',
          'INTERBOROUGH_SECRET_DELEGATION_SECRET',
        ]) {
          if (environment[variable] === undefined || environment[variable] === '') {
            throw new Error(`${variable} is not set. Remote mode needs it on every host.`);
          }
        }
        const storage = claimedRemoteStorage ?? createHostStorage(database, clock.now);
        claimedRemoteStorage = storage;
        await claimWorkspaceBinding(storage, prefix, workspaceId);
      },
    });
  } catch (error) {
    if (claimedRemoteStorage !== undefined) await disposeHostStorage(claimedRemoteStorage);
    throw error;
  }
  const held: Held = {
    bungalow,
    ...(claimedRemoteStorage === undefined ? {} : { storage: claimedRemoteStorage }),
  };
  try {
    // No engine, plugin or listener may start before the workspace is bound and secrets validate.
    validateWorkspaceConfiguration(options, bungalow.workspaceId, hosted !== undefined);
    await hosted?.requireKnownActors();
    const database = redactDatabase(bungalow.database, databaseKinds);
    const stateDescription = describeDatabaseState(bungalow.database, databaseKinds);
    const workspaceSecrets = createWorkspaceSecrets(bungalow, {
      // Saving the OpenAI key is how a person chooses it for Codex.
      published: (key) => (key === 'openai-api-key' ? held.codex?.keyChanged() : undefined),
    });
    await workspaceSecrets.reconcile();
    const approval = await approvalSecret(bungalow);
    const delegation = await delegationSecret(bungalow);
    // The key secret answers are sealed with (COR-1920), read or created the same way and as early.
    const answerKeys = await answerEncryptionKeys(bungalow);
    // The ChatGPT plan (COR-3127, COR-3248): the credential is the host's, sealed with the answer
    // key in the home's secrets, and the `chatgpt` provider reads it through this, so no plugin sees
    // a token. The connection's identifier is the registry's, the same on every start.
    const credentials = createHomeCredentials({
      bungalow,
      keys: answerKeys,
      ownerId: ANONYMOUS_LOCAL_OWNER,
      audience: bungalow.deploymentId,
    });
    const chatgptStore = credentials.signInStore;
    const localCredentialStorage = canStoreLocalCredential(bungalow, databaseKinds);
    // Derived, so it is the same on every start whether or not the registry names it yet.
    const planConnection = {
      ...PLAN_CONNECTION_SOURCE,
      id: credentials.registry.idOf(PLAN_CONNECTION_SOURCE),
    };
    // One eligibility record for the home, which the plan's policy and Codex's both read.
    const eligibilityState = createCredentialEligibilityStore(chatgptStore, {
      renamed: { [CHATGPT_CONNECTION_ID]: planConnection.id },
    });
    const confirmedEnvironment = environmentOfHost(
      hosted,
      bungalow.capabilities,
      localCredentialStorage,
    );
    // Who may list, manage and use a connection (COR-3235): the plan's dispatch and the routes ask it.
    const connectionGate = createHostConnections({
      credentials,
      workspaceId: bungalow.workspaceId,
      shared: options.workspaceAuthentication !== undefined,
      directory: () =>
        hostWorkspaceWithA2a(bungalow.workspaceId, options.workspaceAuthentication?.workspace),
      runOwner: async (runId) => {
        const task = await held.bureau?.tasks.get(runId);
        return task?.owner;
      },
      contributorsOf: async (runId) =>
        (await held.bureau?.contributorsOf(runId)) ?? { known: false },
      contributorsOfContext: async (runId) =>
        (await held.bureau?.contributorsOfContext(runId)) ?? { known: false },
      recordRunRefusal: (runId, refusal) => held.bureau?.recordRunRefusal(runId, refusal),
      plan: () => chatgptPlan,
    });
    const chatgptPlan: ChatgptPlan = createChatgptPlan({
      ...connectionGate.planOptions,
      available: localCredentialStorage,
      store: chatgptStore,
      removeSupersededRecords: () => credentials.removeSupersededRecords(),
      scope: { owner: ANONYMOUS_LOCAL_OWNER, installation: bungalow.deploymentId },
      connectionId: planConnection.id,
      describeConnection: (revision) => credentials.registry.describe(planConnection, revision),
      // The eligibility policy (COR-3221): the environment and the credential location are the
      // host's own, and the durable record lives beside the credential it governs.
      eligibility: (binding, use) =>
        chatgptEligibility(
          {
            environment: confirmedEnvironment,
            localCredentialStorage,
            principal: ANONYMOUS_LOCAL_OWNER,
            workspace: bungalow.deploymentId,
            deployment: bungalow.deploymentId,
            state: eligibilityState,
            ...chatgptFailureRecords(use),
          },
          binding,
          planConnection.id,
        ),
      // Who started a call is the host's own record of the run, read by the id the generate
      // context carries; a call with no run is a direct one.
      workload: workloadOfRun(async (runId) => held.bureau?.tasks.get(runId)),
      ...options.chatgptPlan,
    });
    held.chatgptPlan = chatgptPlan;
    /**
     * The home's connections (COR-3248), as the registry names them now. A key stays where it is:
     * the connection's reference names the secret, and nothing is copied. A registry that cannot be
     * written is tried again at the next change, and the identifiers are derived either way.
     */
    const connectionsOfHome = async (): Promise<readonly RegisteredConnection[]> => {
      const { connections, failed } = await credentials.reconcileConnections(
        providers.current().providers,
      );
      for (const name of failed)
        (options.warn ?? ((message) => console.warn(message)))(
          `The connection of "${name}" could not be recorded; it is tried again.`,
        );
      return connections;
    };
    const codexUnavailable = codexRefusal(options);
    const codex = createCodexHost({
      home: localDatabaseHome(bungalow.database, databaseKinds),
      loadedFolders: createLoadedFolders({
        bungalow,
        contentKinds,
        contentNames: [
          AGENT_DIRECTORY_NAME,
          WORKFLOW_DIRECTORY_NAME,
          VALIDATOR_DIRECTORY_NAME,
          GUARDRAIL_DIRECTORY_NAME,
          PLUGIN_FOLDER_NAME,
        ],
        developmentPlugins,
      }),
      unavailable: codexUnavailable,
      plan: connectionGate.codexPlan(),
      enabled: () =>
        options.plugins === undefined && held.plugins?.settings()['codex']?.enabled !== false,
      readOpenAIKey: () => workspaceSecrets.read('openai-api-key'),
      connections: {
        planId: planConnection.id,
        keyId: credentials.registry.idOf({
          provider: 'openai',
          kind: 'api-key',
          reference: 'openai-api-key',
        }),
        principal: ANONYMOUS_LOCAL_OWNER,
        workspace: bungalow.deploymentId,
        environment: confirmedEnvironment,
        localCredentialStorage,
        state: eligibilityState,
      },
      bureau: () => held.bureau,
    });
    held.codex = codex;
    // Not awaited, so a server that is slow to stop never holds up the start. Closing waits for it,
    // so it is over before another host may open this home.
    held.codexServerStop = codex.stopLeftoverServer((message) =>
      (options.warn ?? console.warn)(message),
    );
    const actualStorage =
      claimedRemoteStorage ?? createHostStorage(bungalow.database, clock.now, databaseKinds);
    held.storage = actualStorage;
    const storage = decorateOwnedStorage(actualStorage, decorateStorageForTesting);
    const managedA2aKeys = createLocalA2aKeys(storage, bungalow.workspaceId, clock.now);
    const a2aExposure = await resolveA2aExposure(
      managedA2aKeys,
      a2aPublicOrigin,
      options.warn ?? ((message) => console.warn(message)),
    );
    // Each tool source's and plugin's last tool listing, kept across restarts (COR-2435), so a
    // source that fails or a plugin that is off still shows the tools it offered.
    const toolListings = createToolListingMemory(storage, clock.now);
    // The catalog holds the models of the providers `configuration.json` names that have a key in
    // the secrets, and nothing else. The Bureau is created with exactly these rows, so no boot step
    // plans against a provider that is not configured. The demo agents still answer from a
    // script.
    const configurationQueue = createConfigurationQueue();
    // The folder plugins load now, once: Bungalow's `plugins/` folder, then the development ones.
    // A folder that cannot load is reported and skipped, never a reason to stop the host.
    const content = bungalow.content(PLUGIN_FOLDER_NAME);
    // Where built panel pages are kept between starts: the home's own directory, or none for a remote one.
    const panelCacheDirectory = panelCacheDirectoryOf(bungalow, contentKinds, log);
    // When the host loaded its plugins: a plugin that did not load needs attention from here (COR-2009).
    const pluginsLoadedAt = clock.now();
    const folderPlugins = await loadFolderPlugins({
      directory: localContentDirectory(content, contentKinds),
      dependencies: environment[PLUGIN_RUNTIME_DIRECTORY_VARIABLE]?.trim() || HOST_DEPENDENCIES,
      developmentPaths: developmentPlugins,
    });
    // The built-in `bureau` plugin (COR-1890) is listed first so the Plugins page shows it and the
    // manager refuses to turn it off. Bureau supplies the plugin itself, so it is not given to it again.
    const plugins = [
      ...(options.omitBuiltInPlugin === true ? [] : [BUREAU_PLUGIN_ENTRY]),
      ...packagePlugins,
      ...codexPluginForHost(options, codex.plugin),
      ...folderPlugins.entries,
    ];
    // The plugins read their choices from the same file, before the Bureau composes them. A secret
    // the provider routes store reaches a plugin that waits on it through the same watchers.
    const isProviderPlugin = (plugin: string): boolean =>
      held.providers?.current().providers.some((provider) => provider.plugin === plugin) === true;
    // What the plugin manager reports of the writes it commits (COR-2098), and the port the Bureau
    // hears it through: a secret stored or removed, a plugin's choices written, a status changed.
    const hostEvents = createHostEvents();
    const pluginManager = await createPluginManager({
      workspaceSecrets,
      events: hostEvents,
      audit: async (entry) => {
        await held.bureau?.internals.auditTrail?.record(entry);
      },
      bungalow,
      plugins,
      unloaded: folderPlugins.failures.map((failure) => ({
        source: 'folder',
        location: failure.location,
        status: 'skipped',
        problems: [
          { code: 'load-failed', message: failure.message },
          ...(failure.developmentPath === undefined
            ? []
            : [{ code: 'development-source', path: failure.developmentPath } as const]),
        ],
      })),
      configurationQueue,
      // A provider plugin's allowlist applies without a restart: the provider manager reloads the catalog.
      appliesConfigurationLive: isProviderPlugin,
      checkDocument: (document) => held.providers?.checkDocument(document),
      applyConfiguration: async () => {
        await held.providers?.reload();
      },
      // So does its key saved on the plugin's own route (Plugins › Add the key, COR-2009): the
      // provider manager reads keys when it loads, so it loads again.
      applySecret: async (plugin) => {
        if (isProviderPlugin(plugin)) await held.providers?.reload();
      },
      listing: async () => {
        const listing = (await held.bureau?.plugins.list()) ?? [];
        const codexPlugin = listing.find(
          (plugin) =>
            plugin.source === codex.plugin.source &&
            plugin.location === codex.plugin.location &&
            plugin.status === 'running',
        );
        if (codexPlugin === undefined || (await codex.ready())) return listing;
        // A host that never runs Codex has no setup to finish, whatever its home last chose.
        const status = codexUnavailable === undefined ? 'needs-setup' : 'disabled';
        return listing.map((plugin) => (plugin === codexPlugin ? { ...plugin, status } : plugin));
      },
      reservedSecretKeys: [APPROVAL_SECRET_KEY, DELEGATION_SECRET_KEY, A2A_API_KEY_SECRET_KEY],
      reservedSecretPrefixes: [ANSWER_ENCRYPTION_KEY, TOOL_SOURCE_SECRET_PREFIX],
      listings: pluginListingsOf(toolListings, codex.plugin, codexUnavailable),
    });
    held.plugins = pluginManager;
    await pluginManager.ensureGeneratedSecrets();
    // The Bureau is built after the providers, so a run's agent is read through `held`.
    const agentOfRun: RunAgentLookup = async (runId) => {
      const bureau = held.bureau;
      if (bureau === undefined) return undefined;
      // A run this process holds answers at once; any other is read from the task registry.
      const live = bureau.tasks.detail(runId)?.agentName;
      if (live !== undefined) return live;
      const recorded = await bureau.tasks.get(runId);
      return recorded?.agentName ?? undefined;
    };
    const providers = createProviderManager({
      workspaceSecrets,
      bungalow,
      hostProviders: () => chatgptPlan.hostProviders(),
      configurationQueue,
      afterConfigurationWrite: () => pluginManager.reload(),
      pluginConfigurations: async () => {
        await pluginManager.reload();
        return new Map(
          pluginManager
            .loadable()
            .map((entry) => [
              entry.descriptor.name,
              pluginManager.configuration(entry.descriptor.name),
            ]),
        );
      },
      warn: options.warn ?? ((message) => console.warn(message)),
      resolveProviderGenerate:
        options.resolveProviderGenerateFor?.(agentOfRun) ??
        options.resolveProviderGenerate ??
        resolveProviderGenerate,
      // A key connected or removed while the host runs, and a completed sign-in, reach the
      // registry at once, and Codex reads again who pays before the agents that name a payer are
      // read (COR-3265). Neither waits for the other to succeed.
      onApplied: async () => {
        const [connections, account] = await Promise.allSettled([
          connectionsOfHome(),
          codex.refreshAccount(),
        ]);
        if (connections.status === 'rejected') throw connections.reason;
        if (account.status === 'rejected') throw account.reason;
      },
      // The Bureau is built after the providers, so the trail is read through `held`.
      audit: async (entry) => {
        await held.bureau?.internals.auditTrail?.record(entry);
      },
    });
    held.providers = providers;
    // A change to the sign-in (completed, signed out, no longer usable) reaches the catalog.
    chatgptPlan.attach(async () => {
      // A sign-in brings Codex's models back first, so the agents the reload reads again find
      // them, also where the host started while the earlier sign-in was rejected. A sign-out
      // asks nothing: Codex accepts no connection until it has finished.
      const { signedIn } = await chatgptPlan.status();
      if (signedIn) await codex.restoreModels().catch(() => undefined);
      return providers.reload();
    });
    // An older record a newer one superseded is removed, finishing a removal that was interrupted.
    // It never keeps the host from starting: the next start and the next sign-out try again.
    await credentials.removeSupersededRecords().catch(() => {
      (options.warn ?? ((message) => console.warn(message)))(
        'An older ChatGPT sign-in record could not be removed; it is tried again.',
      );
    });
    // When signed in, the plan's models are listed before the catalog is first built; signed out,
    // this makes no request. A failed list is not a reason to stop the host.
    await chatgptPlan.refresh();
    await codex.restoreModels();
    const generateFor = (selection: ModelSelection): GenerateFunction =>
      providers.generateFor(selection);
    // The saved tool sources load before the Bureau is built, because an agent file names a tool
    // from the catalog the Bureau starts with. A source that fails is that source's own standing
    // and never stops the host. The origin is known only once the listener is up; until then
    // it fills the redirect URL of a source that already holds tokens, which starts no sign-in.
    let hostOrigin: string | undefined;
    const startPort = options.port ?? resolvePort(environment);
    const directory = directoryOption(options, hosted);
    const toolSources = createToolSourceManager({
      workspaceSecrets,
      ...directory,
      bungalow,
      keys: answerKeys,
      configurationQueue,
      audit: async (entry) => {
        await held.bureau?.internals.auditTrail?.record(entry);
      },
      // The Bureau is built after the sources, so the agent files are read through `held`.
      agentToolUse: async () =>
        held.bureau === undefined ? [] : agentToolUseOf(held.bureau.agents)(),
      namedTools: async () => (held.bureau === undefined ? [] : toolsNamedBy(held.bureau.agents)()),
      // A hosted administrator's browser can come back to the public origin alone.
      origin: () => hosted?.publicOrigin.origin ?? hostOrigin ?? `http://${LOOPBACK}:${startPort}`,
      warn: options.warn ?? ((message) => console.warn(message)),
      listings: toolListings,
      ...(options.toolSourceProbeTimeoutMilliseconds === undefined
        ? {}
        : { probeTimeoutMilliseconds: options.toolSourceProbeTimeoutMilliseconds }),
    });
    held.toolSources = toolSources;
    await toolSources.start();
    const configuration = await bungalow.readConfiguration();
    const configuredPeers = readA2APeersConfiguration(
      configuration.text,
      bungalow.configurationLocation,
    );
    const peerSecrets = new Map<string, string | undefined>();
    for (const peer of configuredPeers) {
      if (peer.bearerSecret !== undefined && !peerSecrets.has(peer.bearerSecret)) {
        peerSecrets.set(
          peer.bearerSecret,
          await workspaceSecrets.read(peer.bearerSecret, configuration),
        );
      }
    }
    const recoverableStartedApprovals = new Map<
      string,
      NonNullable<BureauOptions['recoverableStartedApprovals']> extends ReadonlyMap<
        string,
        infer Approval
      >
        ? Approval
        : never
    >();
    let peerCalls: PeerCallJournal | undefined;
    const peerCallHandoff: PeerCallJournal = {
      read: (key) => {
        if (peerCalls === undefined) throw new Error('The Bureau peer journal is not ready.');
        return peerCalls.read(key);
      },
      write: (key, entry) => {
        if (peerCalls === undefined) throw new Error('The Bureau peer journal is not ready.');
        return peerCalls.write(key, entry);
      },
    };
    const peerTools = createA2APeerTools({
      peers: configuredPeers,
      readSecret: (key) => peerSecrets.get(key),
      ...(options.a2aPeerFetch === undefined ? {} : { fetch: options.a2aPeerFetch }),
      ...(options.a2aPeerRecoveryUpdate === undefined
        ? {}
        : { onRecoveryUpdate: options.a2aPeerRecoveryUpdate }),
      egressPolicy: options.a2aPeerEgressPolicy ?? createEgressPolicy(),
      peerCalls: peerCallHandoff,
      recoverableStartedApprovals,
      warn: options.warn ?? ((message) => console.warn(message)),
    });
    const agentContent = bungalow.content(AGENT_DIRECTORY_NAME);
    const workflowContent = bungalow.content(WORKFLOW_DIRECTORY_NAME);
    const validatorContent = bungalow.content(VALIDATOR_DIRECTORY_NAME);
    const guardrailContent = bungalow.content(GUARDRAIL_DIRECTORY_NAME);
    // Hosts that share a database must agree on who owns a run, so a remote host holds ownership
    // to Bureau's lease default and the Settings page cannot store `none`: two hosts would then
    // both run every task. The other restart-applied settings that overlap depends on are held too
    // (COR-1797): `maintenance: 'manual'` starts no scheduler, so a run parked by the old release
    // would never finish on the new one, and `durable: false` or a claim TTL at or below the renew
    // interval would stop or lose the leases. The code defaults apply. A caller's own locks stay.
    const settings: SettingsOptions | undefined = bungalow.capabilities.sharedBetweenInstances
      ? {
          ...options.settings,
          locked: { ...callerLocks, ...REMOTE_LOCKED_SETTINGS },
        }
      : options.settings;
    // Bureau recovers durable runs before it returns, and the skill manager waits for the Bureau, so
    // a run recovered at boot reads this catalog, or it would lose the skills it held.
    const firstSkills = await discoverFirstSkills({
      bungalow,
      pluginSources: () =>
        pluginManager.loadable().flatMap((entry) => {
          const shipped = entry.descriptor.content;
          const source =
            shipped === undefined
              ? undefined
              : createPluginSkillSource(entry.descriptor.name, shipped);
          return source === undefined ? [] : [source];
        }),
    });
    // Who hears a skill change: the Bureau subscribes at construction, and the manager, created after
    // the Bureau, reports into the set (the `agentSkillCatalog` arrangement, in the other direction).
    const skillChangeListeners = new Set<(change: SkillCatalogChange) => void>();
    const peerToolNames = new Set(Object.keys(peerTools));
    const sourceTools = toolSources.tools();
    const directoryOptions: LocalDirectoryOptions =
      options.directoryWatch === undefined ? {} : { watch: options.directoryWatch };
    for (const name of Object.keys(sourceTools)) {
      if (peerToolNames.has(name)) {
        (options.warn ?? ((message) => console.warn(message)))(
          `Configured A2A peer tool "${name}" replaces an existing tool with the same name.`,
        );
      }
    }
    const sharedWeb = options.sharedBrowserSignIn !== undefined;
    const memorySharingAvailable = memorySharingAvailableOf(options);
    const baseWorkspace = hostWorkspaceWithA2a(bungalow.workspaceId, directory.workspace);
    const workspace = sharedConnectorDirectory(baseWorkspace, sharedWeb);
    const sharedBrowser = sharedBrowserForHost(
      options,
      workspace,
      storage,
      a2aExposure.publicOrigin,
    );
    const { authentication, authority } = await createListenerAuthority({
      options,
      workspace,
      hosted,
      sharedBrowser,
      a2a: a2aExposure.authentication,
      managedA2aKeys,
    });
    const workerModelSteps = modelStepsOf(options);
    held.workerModelSteps = workerModelSteps;
    // Before the Bureau, which reads the agent files as it starts (COR-3670).
    const workers = createHostWorkerEnrollment({
      storage,
      directory: baseWorkspace,
      now: clock.now,
      auditTrail: () => held.bureau?.internals.auditTrail,
      pairingOrigin: () => (hosted === undefined ? hostOrigin : undefined),
      registry: () => held.server?.registry,
      processLease: () => held.bureau?.internals.processLease,
      onChange() {
        workerModelSteps.changed();
        void workerAgents.refresh();
      },
    });
    held.workers = workers.presence;
    const workerAgents = createHostWorkerAgents({
      shared: options.workspaceAuthentication !== undefined,
      active: workers.active,
      generateOn: workerModelSteps.generateOn,
      judgeAgain: async () => {
        await held.bureau?.agents.refresh();
      },
      hiddenModels: connectionGate.hiddenModels,
      hiddenModelsOfOwner: connectionGate.hiddenModelsOfOwner,
    });
    held.workerAgents = workerAgents;
    await workerAgents.refresh();
    const approvals = createHostApprovals({
      bureau: () => held.bureau,
      workspace,
      a2aAgents,
      hasUsableA2aKey: () => managedA2aKeys.hasUsable(),
      notifiedOwner: notifiedOwnerOf(options),
      warn: options.warn,
    });
    const bureau = await createBureau({
      // A local Bungalow holds the kernel home lock from before this host
      // starts until after Bureau shuts down. A crashed holder loses it, so a
      // successor may safely clear only transient saved-agent write admissions
      // before it accepts any writer. Remote homes deliberately share writers.
      ...(bungalow.capabilities.sharedBetweenInstances
        ? {}
        : { savedAgentRenameRecovery: { exclusiveSourceAndScheduleOwner: true as const } }),
      peerCallsReady: (journal) => {
        peerCalls = journal;
      },
      recoverableStartedApprovals,
      codexFileAgent: codex.resolveFileAgent,
      overlapsOwnFolder: (folder) => codex.ownFolders.overlaps(folder),
      workerFileAgents: workerAgents.workerFileAgents,
      unsupportedTools: codex.unsupportedTools,
      savedToolApprovals: () => toolSources.savedToolApprovals(),
      workspace,
      id: bungalow.workspaceId,
      chatSemanticEventExporter: options.chatSemanticEventExporter,
      ...runtimeBureauOptions(options),
      modelWorkflow: workerModelSteps.modelWorkflow,
      agents: { ...options.extraAgents?.agents, ...options.reviewedOperations?.agents },
      ...(options.reviewedOperations === undefined
        ? {}
        : { reviewPolicy: options.reviewedOperations.reviewPolicy }),
      ...(options.extraAgents?.withBureauTools === undefined
        ? {}
        : { agentsWithBureauTools: { ...options.extraAgents.withBureauTools } }),
      ...(options.extraAgents?.validators === undefined
        ? {}
        : { validators: options.extraAgents.validators }),
      // The default of the `decisions.model` setting is the plugin's Jev model, while that plugin
      // is loaded and enabled; the other choice is Bureau's own `catalog`, the language-model fallback.
      ...defaultDecisionOptions(pluginManager.loadable(), pluginManager.settings()),
      // A file's `model` is a row of this catalog, so it runs with the key in the secrets.
      // The catalog is built once the plugins have been set up, from the providers they contribute.
      models: {
        catalog: async (contributions) => {
          const adopted = await providers.adopt(contributedProviders(contributions));
          await connectionsOfHome();
          return adopted;
        },
        // A stored allowlist the provider's rows do not match skips its plugin and starts the host.
        checkProviders: (check) => providers.checkProviders(check),
        generate: (row) => generateFor({ provider: row.provider, model: row.model }),
        // A row that declares decision kinds answers them natively with its provider's `decide`.
        decide: (row) => providers.decideFor({ provider: row.provider, model: row.model }),
      },
      storage,
      // The plugins this host loads, the owner's choices for them, and the secrets they declare
      // (COR-1880). Memory is built once their setup has run, with what they contribute to it.
      plugins: pluginManager.loadable().filter((entry) => entry.source !== 'built-in'),
      pluginConfiguration: pluginManager.settings(),
      pluginSecrets: pluginManager.secrets,
      hostEvents: hostEvents.port,
      answerEncryption: answerKeys,
      // The audit trail is kept 90 days (COR-1810); a person changes it on the Settings page, and
      // the stored value then replaces this default.
      // Expired records go once a night, at 3:00 AM in the host's zone, not on every maintenance
      // pass (COR-2009): the host's nightly clean-up removes them.
      expiredRecords: 'on-request',
      retention: {
        audit: { olderThan: AUDIT_RETENTION_MILLISECONDS },
        logs: { olderThan: WORKFLOW_LOG_RETENTION_MILLISECONDS },
        notifications: { olderThan: NOTIFICATION_RETENTION_MILLISECONDS },
        hookDeliveries: { olderThan: HOOK_DELIVERY_RETENTION_MILLISECONDS },
      },
      // The `ctx.log` lines of a workflow are kept with its run (COR-1811), so the run page can show
      // them: the newest 500 per run, for seven days, both changeable on the Settings page.
      logs: { maximumLinesPerRun: WORKFLOW_LOG_MAXIMUM_LINES_PER_RUN },
      // Governed memory (COR-1546): an agent remembers across every chat its owner has with it, and
      // the Memory page lists, searches, forgets, and corrects what it remembers.
      memory: (contributions) => createHostMemory(storage, contributions, options.runtime),
      // Managed assets (COR-1547): the handler serves uploads and an asset's content, and a chat
      // attachment is one, so the Bureau keeps them in the same database as everything else.
      assets: { storage: createDurableAssetStorage(storage) },
      // Agent files: Markdown files in Bungalow's `agents/` directory are agents (COR-1524). A
      // file's `model` is a row of the `models` catalog.
      agentSource: createAgentSource(
        bungalow,
        agentContent,
        {
          ...options.extraTools,
          ...sourceTools,
          ...peerTools,
        },
        directoryOptions,
        contentKinds,
      ),
      agentSkillCatalog: () => held.skills?.standing().catalog ?? firstSkills,
      // The skill changes the manager reports once it is created (COR-2100): the Bureau publishes
      // each as `definitions.changed` with `catalog: 'skills'`.
      skillChanges: {
        onChange(listener) {
          skillChangeListeners.add(listener);
          return () => {
            skillChangeListeners.delete(listener);
          };
        },
      },
      // The agent files a running plugin ships (COR-1897): its `content/agents`, read-only, beneath the owner's.
      pluginAgentSource: (plugin, shipped) =>
        createPluginAgentSource(plugin, shipped, directoryOptions),
      // The approvals a file agent's tools raise are signed with the host's approval secret, so a
      // restart still resolves a pending one.
      agentApprovalSecret: approval,
      // Who answers the approvals of a run an API key began, and for how long (COR-3664).
      approvalAuthority: approvals.authority,
      children: {
        delegation: {
          secret: delegation,
          rootAuthority: { levels: 2, budget: { concurrentChildren: 4, totalDescendants: 16 } },
        },
      },
      // Workflow files: JSON files in Bungalow's `workflows/` directory are agent-authored
      // workflows (COR-1527), registered with the Bureau's engine and run on their schedules.
      workflowSource: createWorkflowSource(
        bungalow,
        workflowContent,
        directoryOptions,
        contentKinds,
      ),
      // The workflow files a running plugin ships (COR-1977): its `content/workflows`, read-only, beneath the owner's.
      pluginWorkflowSource: (plugin, shipped) =>
        createPluginWorkflowSource(plugin, shipped, directoryOptions),
      // Validator files: JSON files in Bungalow's `validators/` directory say when a goal is done
      // (COR-2119), watched as the agent and workflow files are.
      validatorSource: createValidatorSource(
        bungalow,
        validatorContent,
        directoryOptions,
        contentKinds,
      ),
      // Guardrail files: JSON files in Bungalow's `guardrails/` directory are guardrails an agent
      // file lists by name (COR-2120), watched as the agent files are.
      guardrailSource: createGuardrailSource(
        bungalow,
        guardrailContent,
        directoryOptions,
        contentKinds,
      ),
      ...(settings === undefined ? {} : { settings }),
      // User-defined hooks (COR-1939): signed webhooks, started workflows and notifications over the
      // Bureau's events, with what a remote home needs of them (COR-1978).
      hooks: hookOptionsFor(bungalow.capabilities),
      // Scorers plugins contribute (COR-2202): passing the option is what registers them, so they
      // are listed at once. No run is scored by any of them until the `scorers.sampleRate` setting,
      // which defaults to 0, is raised: at 0 every scorer is off, whatever rate it asks for itself.
      // There is no Settings control for it yet.
      scorers: { list: [], sampleRate: 0 },
      ...(options.hookFetch === undefined
        ? {}
        : { webhooks: { targets: [], fetch: options.hookFetch } }),
      ...(options.alerts === undefined ? {} : { alerts: options.alerts }),
      ...(options.storageSizeReportIntervalMilliseconds === undefined
        ? {}
        : { storageSizeReportIntervalMs: options.storageSizeReportIntervalMilliseconds }),
      hiddenModelsOfOwner: workerAgents.hiddenModelsOfOwner,
      // One person's home has no one else's words to keep out of a recall.
      isWorkspaceShared: () => options.workspaceAuthentication !== undefined,
      // Needs attention (COR-2009): no model provider connected is the host's to see, and so is a
      // plugin the host skipped before the Bureau composed the rest.
      attention: async (hides) => [
        ...(await providerAttention({
          rows: () => providers.current().rows.filter((row) => hides?.(row) !== true),
          auditTrail: () => held.bureau?.internals.auditTrail,
        })),
        ...pluginAttention(await pluginManager.snapshot(), pluginsLoadedAt),
      ],
    });
    held.bureau = bureau;
    held.stopWatchingApprovals = approvals.watch();
    await attachReviewedWorker(held, options.reviewedOperations, bureau);
    // The records past their retention window go once a night (COR-2009): the Bureau leaves them
    // to this clean-up (`expiredRecords: 'on-request'`), and Data and retention reports it.
    const nightlyCleanUp = startNightlyCleanUp({
      storage,
      removeExpiredRecords: async () => {
        await workspaceSecrets.reconcile();
        return bureau.removeExpiredRecords();
      },
      now: clock.now,
      ...options.nightlyCleanUp,
      warn: options.warn ?? ((message) => console.warn(message)),
    });
    held.nightlyCleanUp = nightlyCleanUp;
    // A tool source connected from now on is loaded at once, and its tools join the Bureau's
    // catalog without a restart (COR-2009).
    toolSources.goLive((tools) => bureau.agents.addTools(tools));
    // What each running plugin contributes is kept as its last listing, so it still shows once
    // the plugin is turned off (COR-2435).
    await rememberPluginListings(
      toolListings,
      await bureau.plugins.list(),
      bureau.agents.tools(),
      options.warn ?? ((message) => console.warn(message)),
    );
    // One line per plugin with its status and problem codes, once Bureau has composed them.
    for (const line of pluginStartupLines(await pluginManager.snapshot())) {
      log(line);
    }
    // The skills the configuration names are discovered now and handed to the handler below. A
    // trust change is audited by the Bureau's trail, so the manager waits for the Bureau.
    const skills = await createSkillManager({
      bungalow,
      configurationQueue,
      // The skill directories are watched like the agent files are, and a change is reported to the Bureau.
      ...skillWatchOptions(options),
      onChange: (change) => {
        for (const listener of skillChangeListeners) listener(change);
      },
      // The skills a running plugin ships (COR-1977): its `content/skills`, read each time the catalog is discovered.
      pluginSources: async () => {
        const listed = await bureau.plugins.list();
        const loadable = pluginManager.loadable();
        // Two plugins may share a name, one running and one skipped with `name-clash`, so a running
        // listing is matched to its entry by where it came from, as the plugin snapshot does.
        return listed.flatMap((listing) => {
          const entry = loadable.find(
            (candidate) =>
              candidate.source === listing.source && candidate.location === listing.location,
          );
          const shipped = entry?.descriptor.content;
          const source =
            listing.status === 'running' && shipped !== undefined
              ? createPluginSkillSource(listing.descriptor.name, shipped)
              : undefined;
          return source === undefined ? [] : [source];
        });
      },
      // Strict, so a failed write rejects and the trust route answers `partial` (COR-1926).
      audit: async (entry) => {
        await bureau.internals.auditTrail?.record({ ...entry, strict: true });
      },
    });
    held.skills = skills;
    // From here a change to the configuration or a key reaches the Bureau's catalog, and a file
    // agent is validated against it again.
    providers.attach(async (rows) => {
      const catalog = bureau.models.replace(rows);
      // `replace` starts a rescan of the agent files without waiting for it. A file agent keeps
      // the generate it was built with, so a run that starts after this resolves must find the
      // agents already rebuilt with the keys just read.
      await bureau.agents.refresh();
      return catalog.revision;
    });

    // The console serves the engine that owns the Bureau's runs. A second engine over the same
    // storage holds no lease on them, so its cancel would not be fenced by their owner and its
    // live feed would not see them.
    let engine = bureau.durableEngine();
    if (engine === undefined) throw new Error('The Bureau composed no durable engine.');
    if (options.createConsoleEngine !== undefined) {
      engine = await options.createConsoleEngine(storage);
      held.replacementEngine = engine;
    }

    // The handler is built once the listener has a port, because the Agent Card of an agent that
    // opts into A2A names the URL it is served at (COR-1819). Until then `/bureau/*` answers 503,
    // which only a client that guessed the port could see.
    const mcpMounts = await panelMounts(
      bureau.plugins.panels(),
      storage,
      hostPanelMountOptions({
        environment,
        cacheDirectory: panelCacheDirectory,
        log,
        ...(options.panelBuild === undefined ? {} : { overrides: options.panelBuild }),
      }),
    );
    // A prebuilt page the host could not use is built at start instead, and a person sees why.
    reportPanelFallbacks(mcpMounts.fallbacks, log);
    // A plugin's app that does not build is left out and listed as a problem on the plugin; it
    // never stops the host from starting.
    for (const failure of mcpMounts.failures) {
      bureau.plugins.reportPanelFailure(failure.plugin, failure.app, failure.message);
      log(`Plugin ${failure.plugin}: its panel ${failure.app} did not build: ${failure.message}`);
    }
    // A page whose bytes differ from what an earlier start served under its URI is still served,
    // and listed as a problem on the plugin (COR-2210).
    reportPanelChanges(bureau.plugins, mcpMounts.changes, log);
    let bureauHandler: BureauHandler | undefined;
    const bureauSockets: BureauHandler['websocket'] = {
      open: (socket) => bureauHandler?.websocket.open(socket),
      message: (socket, message) => bureauHandler?.websocket.message(socket, message),
      close: (socket) => bureauHandler?.websocket.close(socket),
    };
    let engineUpstream: ((upstream: EngineUpstream) => void) | undefined;
    const upstream = new Promise<EngineUpstream>((resolve) => {
      engineUpstream = resolve;
    });
    // The methods Bureau answers on `/jsonrpc` beside Weft's (COR-2269), known once both catalogs are.
    let bureauMethods: ((methods: ReadonlySet<string>) => void) | undefined;
    const composedBureauMethods = new Promise<ReadonlySet<string>>((resolve) => {
      bureauMethods = resolve;
    });
    // Every route, the relay, and every WebSocket upgrade go through one guard (`request-guard.ts`).
    let listening: Bun.Server<HostSocketData> | undefined;
    // `/bureau/*` and the trigger route alone also answer the public origin, each with a guard of
    // its own surface: the A2A and asset paths (COR-1904), and `/triggers/<workflow>` (COR-2169).
    const { refuse, refuseBureau, refuseTrigger, refuseMachine } = hostRequestGuards(
      () => listening?.port ?? 0,
      a2aExposure.publicOrigin,
      sharedBrowser,
      options.sharedBrowserSignIn?.origin,
      hosted,
    );
    // Who a request to Interborough's own operations acts as: the local person, holding every scope
    // of Interborough's API, unless the host was started with another (`scope-gate.ts`).
    const apiPrincipal = options.apiPrincipal ?? (() => localApiPrincipal(ANONYMOUS_LOCAL_OWNER));
    // Changing a provider or a plugin is changing settings, which needs `settings:write`.
    const refuseSettingsWrites = refuseWritesWithoutScope(refuse, 'settings:write', apiPrincipal);
    await options.browserReady;
    const buildDirectory = options.buildDirectory ?? DEFAULT_BUILD_DIRECTORY;
    const devReload = options.development === true ? createDevReload() : undefined;
    if (devReload !== undefined) held.devReload = devReload;
    // Each Velveteen application answers at one origin, so the host opens one per address.
    const addresses = hostAddresses(hosted, sharedBrowser, options.sharedBrowserSignIn?.origin);
    const documents = await openHostDocuments(
      options.openDocumentCandidate,
      held,
      buildDirectory,
      addresses,
    );
    // Handed over by the supervisor when it started (`launch-command.ts`), for the page to show
    // after a restart that does not come back.
    const launchCommand = resolveLaunchCommand(environment);
    const restart =
      options.onRestartRequested === undefined
        ? undefined
        : restartHandler(options.onRestartRequested);
    const privateServer = await startPrivateSettingsServer(
      options.sharedBrowserSignIn,
      authority,
      () => listening?.port ?? 0,
      held,
      documents.browserBuild,
      addresses,
    );
    const manageLocalKeys = localKeySettingsHandler({
      authority,
      keys: managedA2aKeys,
      workspaceId: bungalow.workspaceId,
      now: clock.now,
    });
    const publicRoutes = {
      ...workers.routes,
      ...sharedBrowserRoutes(
        sharedBrowser,
        privateServer,
        documents.ordinaryDocument,
        documents.candidateAssets,
      ),
      '/host/api-keys/access': {
        GET: keySettingsAccessHandler(
          authority,
          (request) => sharedBrowser?.matches(request) === true,
        ),
      },
      '/host/api-keys/jsonrpc': {
        POST: async (request: Request) => {
          const response = await (sharedBrowser?.matches(request)
            ? sharedBrowser.manageKeys(request, authority.authenticate)
            : manageLocalKeys(request));
          // The key it revoked may have been the last that works.
          void approvals.close();
          return response;
        },
      },
      '/host/connected-apps/access': {
        GET: (request: Request) =>
          sharedBrowser?.matches(request)
            ? sharedBrowser.connectionAccess(request, authority.authenticate)
            : settingsAccessResponse(undefined, undefined),
      },
      '/host/connected-apps/jsonrpc': {
        POST: (request: Request) =>
          sharedBrowser?.matches(request)
            ? sharedBrowser.manageConnections(request, authority.authenticate)
            : new Response('Forbidden', { status: 403 }),
      },
      '/api/v1/principal': {
        GET: (request: Request) =>
          hostPrincipalResponse(request, authority, memorySharingAvailable),
      },
      // The development reload stream. A production host registers no route, so the path is a 404.
      ...(devReload === undefined
        ? {}
        : {
            [DEV_RELOAD_ROUTE]: {
              GET: (request: Request) => refuse(request) ?? devReload.connect(),
            },
          }),
      // The guard answers first, for an upgrade as for any request. An upgrade goes to Bureau's
      // handler with the prefix removed, as a request does; a refused one falls through to the
      // handler, which answers it as the plain request it then is.
      [`${BUREAU_PATH_PREFIX}/*`]: async (
        request: Request,
        listener: Bun.Server<HostSocketData>,
      ) => {
        const refusal = refuseBureau(request);
        if (refusal !== undefined) return refusal;
        const a2aRefusal = await a2aExposure.authorize(request);
        if (a2aRefusal !== undefined) return a2aRefusal;
        if (bureauHandler === undefined) {
          return new Response('The Bureau is not serving yet.', { status: 503 });
        }
        if (
          sharedBrowser?.matches(request) &&
          rawPathOf(request) === '/bureau/mcp' &&
          (request.headers.has('authorization') || !request.headers.has('cookie'))
        ) {
          return sharedBrowser.protectedMcp(request, async (protectedRequest) => {
            const inner = withoutBureauPrefix(protectedRequest);
            return inner === undefined
              ? new Response('Forbidden', { status: 403 })
              : bureauHandler!(inner);
          });
        }
        const bureauRequest = withoutBureauPrefix(request);
        if (bureauRequest === undefined) {
          return new Response('Forbidden: this path is not accepted.', { status: 403 });
        }
        // The scopes of Interborough's API, on the operations its pages call (`scope-gate.ts`).
        const forbidden = await bureauScopeRefusal(bureauRequest, apiPrincipal(request));
        if (forbidden !== undefined) return forbidden;
        if (
          isWebSocketUpgrade(request) &&
          (await bureauHandler.upgrade(bureauRequest, bureauUpgradeServer(listener, request)))
        ) {
          return undefined;
        }
        return bureauHandler(bureauRequest);
      },
      // A trigger delivery (COR-2169): `POST /triggers/<workflow-id>`, from an external sender with
      // no session. The route policy admits it as `trigger-receive`, checked by the public-origin
      // guard alone; the trigger's own `receive` authenticates the sender (`trigger-routes.ts`).
      ...triggerRoutes({ bureau, warn: options.warn, runtime: options.runtime }),
      // Whether the host can restart, and the command it was launched with (COR-2009), and the
      // restart request itself. The guard answers first, so a page on another origin cannot
      // restart the host. A host no supervisor started has no `POST`, so that path is a 404.
      [HOST_RESTART_ROUTE]: {
        GET: (request: Request) =>
          refuse(request) ??
          Response.json({
            available: restart !== undefined,
            launch: launchCommand ?? null,
          } satisfies HostRestartStanding),
        ...(restart === undefined
          ? {}
          : { POST: (request: Request) => refuse(request) ?? restart() }),
      },
      [HOST_STATUS_ROUTE]: {
        GET: (request: Request) =>
          refuse(request) ??
          Response.json({
            deploymentId: bungalow.deploymentId,
            incarnationId,
            diagnostics: {
              bureau: bureau.internals.diagnostics(),
              weft: {
                lease: engine.getLeaseHealth(),
                workers: server.registry.getWorkerSummaries(clock.now()),
                connections: server.connections(),
              },
              build: buildDiagnostics(buildDirectory),
              providers: providerDiagnostics(providers.current()),
              pendingSecretOperations: workspaceSecrets.pending(),
              pendingSecretOperationCount: workspaceSecrets.pending().length,
            },
          } satisfies HostStatus),
      },
      // A reload also lists the plan's models again, before the catalog is rebuilt.
      ...providerRoutes(
        {
          ...providers,
          // The plan's provider and rows, only for who may use the plan (COR-3235).
          snapshot: (request: Request) =>
            providers
              .snapshot()
              .then((snapshot) => connectionGate.providersSeenBy(request, snapshot, authority)),
          reload: async () => {
            // In a workspace with members the plan is one of them's: another's reload reads none
            // of it. Its list is read again at a sign-in and at a start.
            if (options.workspaceAuthentication === undefined) await chatgptPlan.refresh();
            return providers.reload();
          },
        },
        refuseSettingsWrites,
        authority,
        log,
      ),
      ...connectionGate.routes({
        authority,
        signOut: () => codex.disconnectPlan(() => chatgptPlan.signOut()),
        disconnectProvider: (provider, context) => providers.disconnect(provider, context),
        refuse,
        refuseWrites: refuseSettingsWrites,
        log,
      }),
      ...codexRoutes(codex, refuseSettingsWrites, log),
      ...pluginRoutes(pluginManager, refuseSettingsWrites, authority, log),
      // The nightly clean-up's standing, and "Clean up now" (COR-2009).
      ...cleanUpRoutes(nightlyCleanUp, refuse),
      // A plugin's panel on the run page: its page, and the Bureau tools it declared (COR-1894).
      ...panelRoutes(
        mcpMounts.apps,
        refuse,
        async (request) =>
          (await bureauScopeRefusal(request, apiPrincipal(request))) ??
          (await bureauHandler?.(request)) ??
          new Response('The Bureau is not serving yet.', { status: 503 }),
        createPanelReviewEligibility({
          read: (id) => bureau.reviews.get(id),
          principal: async (request) => {
            const context = await authority.authenticate(request);
            return context instanceof Response ? undefined : context.principal;
          },
          isTrustedHuman: (principal, request) =>
            principal.method === 'browser-session' &&
            !request.headers.has('authorization') &&
            !request.headers.has('x-api-key'),
          isProtected: (review) => bureau.internals.reviewPolicy?.matches(review) ?? false,
          verified: async (review) =>
            review.kind === 'tool-approval' &&
            (await bureau.internals.reviewedProvenance(review)) === 'verified',
          mayDecide: (review, principal) =>
            bureau.internals.reviewPolicy?.mayDecide(review, principal) ?? false,
        }),
        sharedPanelBrowserCredentials(authority.authenticate, sharedBrowser),
        hosted?.signInHeaders,
      ),
      ...skillRoutes(skills, refuse, authority, log),
      ...toolSourceRoutes(
        toolSources,
        refuse,
        {
          mutation: (request, input) => authority.mutation(request, input),
        },
        log,
      ),
      // Interborough's own API over the Bureau (COR-2019), checked against the session's scopes.
      // Interborough is single-user for now, so every request is the local person, who holds
      // every scope. Weft's engine operations under `/api/v1` are relayed below, as before.
      ...apiRoutes(
        {
          bureau,
          timeline: (runId) => engine.getTimeline(runId),
          principal: apiPrincipal,
          log,
          // A message sent through the API takes the admission Chat's own send takes.
          // These routes take no API key: every caller is the local person.
          startTurn: (input) => startIdleTurn(bureau, { ...input, startedBy: undefined }),
        },
        refuse,
      ),
      [API_DESCRIPTION_ROUTE]: {
        GET: (request: Request) =>
          refuse(request) ??
          Response.json(
            // The API answers only the host's own address, not an A2A public origin.
            apiDescription(hostOrigin ?? `http://${LOOPBACK}:${startPort}`),
          ),
      },
      // The key prefixes the Bureau writes, which the storage explorer refuses to edit.
      [HOST_STORAGE_ROUTE]: {
        GET: async (request: Request) =>
          refuse(request) ?? Response.json(await hostStorageReport(storage)),
      },
      // How many keys storage holds under a prefix, and how large it is, for the storage page's
      // footer and its "Storage details".
      [HOST_STORAGE_SUMMARY_ROUTE]: {
        GET: async (request: Request) =>
          refuse(request) ??
          Response.json(
            await hostStorageSummary(
              storage,
              new URL(request.url).searchParams.get('prefix') ?? '',
            ),
          ),
      },
      [HOST_PATHS_ROUTE]: {
        GET: async (request: Request) =>
          refuse(request) ??
          Response.json(
            hostPathsReport(
              bungalow,
              { agents: agentContent, workflows: workflowContent },
              providers
                .current()
                .providers.flatMap(({ name, secretKey }) =>
                  secretKey === undefined ? [] : [{ name, secretKey }],
                ),
              // The directory of the agents shared over A2A, and the trigger route (COR-2171), at
              // the address a caller reaches: the public origin when one is set (COR-1904,
              // COR-2169), else this host's own.
              reachableAddresses(
                (hosted?.publicOrigin ?? a2aExposure.publicOrigin)?.origin ??
                  hostOrigin ??
                  `http://${LOOPBACK}:${startPort}`,
              ),
              { database: databaseKinds, content: contentKinds },
            ),
          ),
      },
    };
    inventoryHostRoutes(publicRoutes);
    // Hosted mode puts identity and membership in front of every route and every unmatched path.
    const admit = hosted === undefined ? undefined : hostedAdmission(hosted, authority);
    const guardedRoutes = authorizeHostRoutes(
      publicRoutes,
      authority,
      refuse,
      refuseTrigger,
      refuseMachine,
    );
    // A2A push delivery is a restart-applied setting: the values read here are the ones this
    // process booted with (COR-1819).
    const { values: bootedSettings } = await bureau.settings.get();
    // `a2a.enabled` is a restart-applied setting too: off, no A2A mount is built, so no remote
    // call is answered and there is no push delivery to run (COR-2019).
    const a2aEnabled = bootedSettings['a2a.enabled'] !== false;
    // An agent, a key or the setting may have changed while the host was stopped, so the calls
    // nobody may answer are canceled before a person can reach one.
    await approvals.close();
    // Nothing is awaited from here until Bureau’s handler and the engine’s server both exist, so
    // no request is served before them: `/bureau/*` never answers that it is not serving, and
    // `/host/status` never reads a server that is not there (COR-3529). Await what a start needs
    // above this line.
    const publicServer = Bun.serve<HostSocketData>({
      hostname: LOOPBACK,
      port: options.port ?? resolvePort(environment),
      // Bun closes a connection that sends nothing for 10 seconds by default. The pages hold
      // streams that are quiet for longer: the engine's event feed pings every 15 seconds, and a
      // chat run waiting on a person's answer sends nothing at all. A stream cut that way ends
      // without its terminating chunk, and Chromium logs `ERR_INCOMPLETE_CHUNKED_ENCODING` for each
      // one (COR-1643). The listener binds loopback, but a reverse proxy forwards a public origin's
      // paths to it. The one route a stranger may call with no credential, `POST
      // /triggers/<workflow>`, therefore has a total deadline on reading its body
      // (`trigger-routes.ts`, 30 seconds): at the deadline its handler, its buffered bytes and its
      // timer are released and it answers 408. The host does not close the socket, which this
      // timeout being off leaves open, as on every route; the A2A paths the public origin also
      // reaches need the A2A key before they hold anything.
      idleTimeout: 0,
      // A route admitted as `trigger-receive` is checked by the guard that also admits the public
      // origin's `Host`; every other route, and every path no route names, by the loopback one.
      routes: admit === undefined ? guardedRoutes : gateRoutes(guardedRoutes, admit),
      async fetch(request, listener) {
        const refusal = admit === undefined ? refuse(request) : await admit(request);
        if (refusal !== undefined) return refusal;
        if (!isEngineRequestPath(new URL(request.url).pathname)) {
          // The document bootstrap must use the guarded browser origin when TLS ends at the proxy.
          const documentRequest = sharedBrowser?.matches(request)
            ? sharedBrowser.publicRequest(request)
            : request;
          return documents.unclaimed(documentRequest);
        }
        const { url, key } = await upstream;
        // A paired Worker's own socket (COR-3273): its key is its authority, as on the pairing
        // paths, so it needs no deployment operator and answers this host's own address alone.
        if (isWebSocketUpgrade(request) && refuseMachine(request) === undefined) {
          const connecting = workers.connect(request, listener, url);
          if (connecting !== undefined) return connecting;
        }
        // `/jsonrpc` answers a Bureau method or `rpc.discover` itself (COR-2269), each catalog behind
        // its own gate: Weft's operations need the deployment operator, as the relay's do, and
        // Bureau's need only what `/bureau/jsonrpc` asks.
        if (request.method === 'POST' && new URL(request.url).pathname === COMPOSED_JSON_RPC_PATH) {
          const composed = await serveComposedJsonRpc(request, {
            bureauMethods: await composedBureauMethods,
            authorizeEngine: (engineRequest) =>
              authority.authorize(engineRequest, 'deployment-operator'),
            relay: (engineRequest) => relayRequest(engineRequest, url, key),
            // The scopes of Interborough's API, as `/bureau/jsonrpc` checks them (`scope-gate.ts`).
            refuseBureau: (bureauRequest) =>
              bureauScopeRefusal(bureauRequest, apiPrincipal(request)),
            bureau: async (bureauRequest) =>
              bureauHandler === undefined
                ? new Response('The Bureau is not serving yet.', { status: 503 })
                : bureauHandler(bureauRequest),
          });
          if (composed !== undefined) return composed;
        }
        const denied = await authority.authorize(request, 'deployment-operator');
        if (denied !== undefined) return denied;
        if (isWebSocketUpgrade(request)) {
          const data = webSocketRelayData(request, url, key, workers.presence.ordinaryWatch());
          if (data !== undefined && listener.upgrade(request, { data })) return undefined;
          return new Response('WebSocket upgrade failed', { status: 500 });
        }
        // A storage key deleted through the relay is recorded once the engine says it is gone.
        const deletion = await storageDeletionOf(request);
        const relayed = await relayRequest(request, url, key);
        if (deletion !== undefined && (await storageDeletionApplied(deletion, relayed))) {
          const actor = await authority.authenticate(request);
          const principal =
            actor instanceof Response
              ? ANONYMOUS_LOCAL_OWNER
              : (actor.principal?.subject ?? ANONYMOUS_LOCAL_OWNER);
          for (const deleted of deletion.keys) {
            await held.bureau?.internals.auditTrail
              ?.record({
                runId: storageResourceOf(deleted),
                type: 'storage.key.deleted',
                principal,
                detail: null,
              })
              .catch(() => undefined);
          }
        }
        return relayed;
      },
      websocket: hostWebSocketHandlers(bureauSockets),
    });
    held.publicServer = publicServer;
    listening = publicServer;
    const publicPort = publicServer.port;
    if (publicPort === undefined) throw new Error('The public listener has no port.');
    reportBoundListener(environment, log, publicPort);
    const publicOrigin = `http://${LOOPBACK}:${publicPort}`;
    hostOrigin = publicOrigin;
    const pushDelivery = a2aEnabled
      ? startHostPushDelivery(
          storage,
          bungalow.deploymentId,
          bootedSettings,
          options.warn ?? ((message) => console.warn(message)),
        )
      : undefined;
    if (pushDelivery !== undefined) held.pushDelivery = pushDelivery;
    bureauHandler = createBureauHandler(bureau, {
      workspace,
      hiddenModels: workerAgents.hiddenModels,
      // Another person's Worker says nothing about who may read the plan's use.
      readsPlanBilling: async (principal) =>
        (await connectionGate.hiddenModels(principal)) === undefined,
      readsRunRefusals: connectionGate.readsRunRefusals,
      describeRunWorker: createRunWorkerView({
        pairedBy: workers.pairedBy,
        waitOf: workerModelSteps.waitOf,
      }),
      ...contributedOperations(
        [...connectionGate.operations(), ...workers.operations, ...workerAgents.operations],
        options.reviewedOperations,
      ),
      // The local caller, unless the request carries a credential. With an A2A key configured
      // (COR-1904), a credential is checked against it, and A2A's JSON-RPC routes require one.
      ...bureauAuthenticationOptions(
        hosted ?? sharedBrowser,
        options.workspaceAuthentication,
        authentication,
        authority,
        a2aExposure.credentialed,
      ),
      // Chat runs over AG-UI: the mount starts, attaches to, and resumes a run, and takes the
      // `RunAgentInput` Chat's transport sends.
      agUi: {},
      // An MCP host (Claude Desktop or Claude Code) observes and steers this Bureau's work at
      // `/bureau/mcp` (COR-839). It is Bureau's own endpoint, not the engine's `/mcp`: Bureau owns
      // what a local caller does as `anonymous:local`, which the engine's relayed principal is not.
      // Its run inspector is an MCP App (COR-910): the page is built here, in this application, and
      // handed to the adapter as an injected `ui://` resource linked to `bureau.tasks.inspect`.
      mcp: {
        ...mcpMounts,
        ...(sharedBrowser === undefined
          ? {}
          : {
              scopeChallenge: sharedBrowser.scopeChallenge,
              operationFilter: sharedBrowser.operationFilter,
            }),
      },
      // A2A (COR-1819): an agent that opts in is served at `<origin>/bureau/a2a/<name>`, which is
      // where the `/bureau/*` route above sends it once the prefix is removed. Without an A2A key
      // the listener is loopback-only behind the request guard and every call acts as the owner,
      // so A2A is no more reachable than the rest of the host. With a public origin (COR-1904) the
      // cards name it, because that is the address a remote caller reaches.
      ...(a2aEnabled
        ? {
            publicUrl: `${(hosted?.publicOrigin ?? a2aExposure.publicOrigin)?.origin ?? publicOrigin}${BUREAU_PATH_PREFIX}`,
            ...(a2aAgents === undefined ? {} : { a2aAgents }),
          }
        : {}),
      // `bureau.skills.list` reads the host's standing on every request, so a trust change shows
      // on the next call.
      skills: { standing: () => skills.standing() },
      ...(pushDelivery === undefined ? {} : { pushNotifications: pushDelivery.pushNotifications }),
    });

    const key = randomBytes(32).toString('hex');
    const engineServerOptions = { ...options.engineServer };
    // HostOptions exposes timing options only; this listener serves the built-in registry.
    const engineInventory = inventoryEngineRelay();
    const server = serve({
      host: bunServerHost,
      engine,
      // The engine runs on the runtime's clock, so the event frames and the fleet feed's
      // `emittedAtMs` read it too: a sample world's Workflow activity then shows its story's times,
      // not the real time of the boot (COR-3308).
      clock: clock.now,
      hostname: LOOPBACK,
      port: 0,
      auth: createLocalAuthentication(key, workers.presence.principalOf),
      // Who may use a paired Worker's queue or its identifier (COR-3273).
      authorizeTaskQueue,
      workerAdmissionPolicy: workers.access.workerAdmissionPolicy,
      // Access removed at any host on this storage ends a Worker's claims and answers (COR-3679).
      // A step of a run that is over is given to nobody (COR-3669).
      taskCommitGuard: workerModelSteps.guarding(workers.access.taskCommitGuard),
      // Signs the worker start-override previews an operator spends on a terminal run's restart.
      // Derived from this process's key, so a restart of the host invalidates every outstanding
      // token, which is the safe direction, and nothing secret is written to disk.
      workerStartOverrideSigningSecret: deriveStartOverrideSigningSecret(key),
      // Discovery documents name absolute URLs, and they must name the origin a browser used, not
      // the private listener the relay forwards to.
      publicOrigin,
      trustedHosts: allowedHosts(publicPort),
      ...engineServerOptions,
    });
    held.server = server;
    await server.ready;
    // Another host over the same storage tells this one nothing, so its Workers are read again here.
    bureau.internals.processLease.onRenewed(() => void workerAgents.refresh());
    attachWorkerModelSteps(workerModelSteps, bureau, options.runtime, {
      storage,
      signingKey: sha256HexSync(`interborough:worker-model-step:${delegation}`),
      cancelTask: (operationId, reason) => server.cancelTask(operationId, reason),
      cancelQueuedTask: (operationId, condition) => server.cancelQueuedTask(operationId, condition),
      pairingOf: workers.pairingOf,
      offersOf: workers.presence.offersOf,
      standingOf: workers.presence.standingOf,
      peopleOf: connectionGate.peopleOf,
      waitChanged: (runId) => hostEvents.publish('run.wait-changed', { runId }),
    });
    engineUpstream?.({ url: server.url, key });
    // Both catalogs are known here. A name they both define stops the host from starting.
    bureauMethods?.(
      composeOperationNames(
        server.operationNames,
        bureauHandler.resourceInventory
          .filter((entry) => entry.kind === 'operation' && entry.transports.includes('jsonRpcHttp'))
          .map((entry) => entry.key),
      ),
    );
    const routeInventory = Object.freeze([
      ...inventoryHostRoutes(publicRoutes, bureauHandler.resourceInventory),
      engineInventory,
    ]);
    // The loopback applications open only now, when the Bureau and the engine answer: opening one
    // is slow, and any earlier it left `/bureau/*` refusing writes while the listener was already
    // up (COR-3529). A page request that arrives first waits for its application.
    await openLoopbackApplications(publicPort, documents, privateServer);
    // COR-2009 — the audit log's "Server started", recorded once the documents are open. The missed
    // schedule occurrences this start finds are recorded by the Bureau as `schedule.missed`.
    await bureau.internals.auditTrail?.record({
      runId: 'host',
      type: 'host.started',
      principal: HOST_ACTOR,
      timestampMs: startBeganAt,
      detail: options.version === undefined ? {} : { version: options.version },
    });
    // Recorded as the last step that can fail: a start that throws anywhere earlier leaves the
    // record alone, so the next start still reports the change (COR-2210).
    await commitPanelDigests(storage, mcpMounts.pendingDigests);
    // The address this host bound, for a CLI that cannot guess it (COR-2540). Written last, with
    // nothing left that can fail, and only into a local home, which this process holds the lock of.
    await recordInstance(
      held,
      databaseKinds,
      publicOrigin,
      options.warn ?? ((message) => console.warn(message)),
    );
    return {
      routeInventory,
      url: new URL(`http://${LOOPBACK}:${publicPort}/`),
      bureau,
      engine,
      server,
      deploymentId: bungalow.deploymentId,
      workspaceId: bungalow.workspaceId,
      runtimeInstanceId: randomUUID(),
      database,
      stateDescription,
      generateFor,
      connectionForChoice: async (choice) => connectionForChoice(await connectionsOfHome(), choice),
      configurationQueue,
      toolSources: {
        probe: (request, mutation) => toolSources.probe(request, mutation),
        test: (id, mutation) => toolSources.test(id, mutation),
        connect: (request, mutation) => toolSources.connect(request, mutation),
        configureTools: (request, mutation) => toolSources.configureTools(request, mutation),
        remove: (request, mutation) => toolSources.remove(request, mutation),
        affectedAgents: (id) => toolSources.affectedAgents(id),
        snapshot: () => toolSources.snapshot(),
        authorize: (id, mutation) => toolSources.authorize(id, mutation),
        completeAuthorization: (id, callbackUrl, mutation) =>
          toolSources.completeAuthorization(id, callbackUrl, mutation),
      },
      skills: {
        setTrust: (request, mutation) => skills.setTrust(request, mutation),
        refresh: () => skills.refresh(),
        standing: () => skills.standing(),
      },
      plugins: {
        snapshot: () => pluginManager.snapshot(),
        update: (name, request, mutation) => pluginManager.update(name, request, mutation),
        saveSecret: (name, secretKey, value, mutation) =>
          pluginManager.saveSecret(name, secretKey, value, mutation),
      },
      cleanUp: {
        standing: () => nightlyCleanUp.standing(),
        cleanUpNow: () => nightlyCleanUp.cleanUpNow(),
      },
      providers: {
        connect: (connection, mutation) => providers.connect(connection, mutation),
        disconnect: (provider, mutation) => providers.disconnect(provider, mutation),
        editCatalog: (edits, base, mutation) => providers.editCatalog(edits, base, mutation),
        reload: () => providers.reload(),
        snapshot: () => providers.snapshot(),
      },
      diagnostics: () => ({
        bureau: bureau.internals.diagnostics(),
        weft: {
          lease: engine.getLeaseHealth(),
          workers: server.registry.getWorkerSummaries(clock.now()),
          connections: server.connections(),
        },
        build: buildDiagnostics(buildDirectory),
        providers: providerDiagnostics(providers.current()),
        pendingSecretOperations: workspaceSecrets.pending(),
        pendingSecretOperationCount: workspaceSecrets.pending().length,
      }),
      notifyRebuilt: () => devReload?.notify(),
      refreshBrowserDocuments: async () => {
        await held.documentCandidate?.refresh?.();
      },
      close: () => (held.closing ??= teardown(held)),
    };
  } catch (error) {
    return failHostStartup(held, error);
  }
}

/** The steps for paired Workers: the caller's, or this host's own. */
function modelStepsOf(options: Pick<HostOptions, 'workerModelSteps'>): WorkerModelSteps {
  return options.workerModelSteps ?? createWorkerModelSteps();
}

/**
 * Lets the steps for paired Workers begin (COR-3669). A Worker may be at a peer on the same storage,
 * which tells this host nothing, so each renewal of the Bureau's lease is a moment to look again.
 */
function attachWorkerModelSteps(
  steps: WorkerModelSteps,
  bureau: Bureau<AgentDefinitions>,
  runtime: RuntimeServices | undefined,
  host: Omit<
    Parameters<WorkerModelSteps['attach']>[0],
    'engine' | 'timers' | 'ownerOf' | 'chatIsGone' | 'startedByKey' | 'recordWorker'
  >,
): void {
  const engine = bureau.durableEngine();
  if (engine === undefined) return;
  bureau.internals.processLease.onRenewed(steps.changed);
  steps.attach({
    ...host,
    engine,
    timers: (runtime ?? createDefaultRuntimeServices()).timers,
    ownerOf: async (runId) => {
      const task = await bureau.tasks.get(runId);
      return task?.owner;
    },
    startedByKey: async (runId) => (await bureau.internals.runStarter(runId)) === 'api-key',
    recordWorker: (runId, worker) => bureau.recordRunWorker(runId, worker),
    chatIsGone: async (runId) => {
      const { sessionStore, taskRegistry } = bureau.internals;
      const task = await taskRegistry.record(runId);
      // A run outside a chat names no incarnation, and a chat made again under the ID has its own.
      if (task === undefined || task.incarnation === '') return false;
      const chat = await sessionStore?.load(task.contextId);
      return chat?.incarnation !== task.incarnation;
    },
  });
}

async function failHostStartup(held: Held, error: unknown): Promise<never> {
  try {
    await teardown(held);
  } catch (cleanupError) {
    throw new AggregateError(
      [error, cleanupError],
      'The host failed to start and did not shut down cleanly.',
      { cause: cleanupError },
    );
  }
  throw error;
}

/** The signing secret for worker start-override previews, derived from the per-process key. */
export function deriveStartOverrideSigningSecret(key: string): string {
  return sha256HexSync(`interborough:worker-start-override:${key}`);
}

/**
 * Leave the record of this host's address and process in its local home (`instance-record.ts`), and
 * note it in `held` so teardown removes it. A remote host has no home directory of its own, so it
 * records nothing. A record that cannot be written is a warning, not a failure: the host runs, and
 * only a CLI that looked for it by the record would not find it.
 */
async function recordInstance(
  held: Held,
  databaseKinds: DatabaseKinds,
  origin: string,
  warn: (message: string) => void,
): Promise<void> {
  const home = localDatabaseHome(held.bungalow.database, databaseKinds);
  if (home === undefined) return;
  try {
    await writeInstanceRecord(home, { url: origin, pid: process.pid });
    held.instanceRecord = { home, pid: process.pid };
  } catch (error) {
    warn(
      `The host could not record its address in ${instanceRecordPath(home)}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** What the host holds while it starts and runs, so a failure at any step can release the rest. */
type Held = {
  readonly bungalow: Bungalow;
  /** Where this host recorded its address, until teardown removes it. */
  instanceRecord?: { readonly home: string; readonly pid: number };
  storage?: Storage;
  privateServer?: { dispose(): Promise<void> };
  documentCandidate?: DocumentCandidate;
  bureau?: Bureau<AgentDefinitions>;
  reviewedWorker?: { dispose(): Promise<void> };
  providers?: ProviderManager;
  chatgptPlan?: ChatgptPlan;
  codex?: ReturnType<typeof createCodexHost>;
  /** Settles once a Codex server left from before this home had members was dealt with (COR-3660). */
  codexServerStop?: Promise<void>;
  plugins?: PluginManager;
  skills?: SkillManager;
  toolSources?: ToolSourceManager;
  replacementEngine?: RegistryAgnosticEngine;
  server?: WeftServer;
  pushDelivery?: HostPushDelivery;
  nightlyCleanUp?: NightlyCleanUp;
  /** Stops canceling calls nobody may answer, and resolves once none is being canceled. */
  stopWatchingApprovals?: () => Promise<void>;
  publicServer?: Bun.Server<HostSocketData>;
  /** The sockets of paired Workers. */
  workers?: WorkerPresence;
  workerAgents?: ReturnType<typeof createHostWorkerAgents>;
  workerModelSteps?: WorkerModelSteps;
  devReload?: DevReload;
  closing?: Promise<void>;
};

/** A teardown failure reports whether every resource that can use the home closed. */
class HostTeardownError extends AggregateError {
  constructor(
    errors: unknown[],
    readonly resourcesClosed: boolean,
  ) {
    super(errors, 'The Interborough host did not shut down cleanly.');
  }
}

/** Release everything the host holds, in the reverse of the order it took it, whatever failed. */
async function teardown(held: Held): Promise<void> {
  const failures: unknown[] = [];
  const step = async (release: (() => unknown) | undefined): Promise<void> => {
    try {
      await release?.();
    } catch (error) {
      failures.push(error);
    }
  };
  // Before anything ends a run or a socket, which from here on is not a reason to cancel a step.
  held.workerModelSteps?.stop();
  // First, while the home lock is still held, so nothing reads the address of a host that is going away.
  const { instanceRecord } = held;
  await step(
    instanceRecord && (() => removeInstanceRecord(instanceRecord.home, instanceRecord.pid)),
  );
  const recordFailures = failures.length;
  // No change to the providers may start once the host is going away.
  await step(held.providers && (() => held.providers?.close()));
  await step(held.chatgptPlan && (() => held.chatgptPlan?.close()));
  await step(held.plugins && (() => held.plugins?.close()));
  await step(held.skills && (() => held.skills?.close()));
  // End the reload streams first, so no page is left reading a host that is going away.
  await step(held.devReload && (() => held.devReload?.close()));
  await step(held.privateServer && (() => held.privateServer?.dispose()));
  await step(held.publicServer && (() => held.publicServer?.stop(true)));
  await step(held.workerAgents && (() => held.workerAgents?.close()));
  // Records when each paired Worker was last seen, while storage is still open.
  await step(held.workers && (() => held.workers?.close()));
  await step(held.documentCandidate && (() => held.documentCandidate?.dispose()));
  await step(held.server && (() => held.server?.stop()));
  await step(held.pushDelivery && (() => held.pushDelivery?.stop()));
  await step(held.nightlyCleanUp && (() => held.nightlyCleanUp?.close()));
  await step(held.stopWatchingApprovals);
  await step(held.reviewedWorker && (() => held.reviewedWorker?.dispose()));
  await step(held.bureau && (() => held.bureau?.shutdown({ policy: 'detach' })));
  // After the Bureau has detached, so a daemon turn it left running keeps running.
  await step(held.codex && (() => held.codex?.close()));
  await step(() => held.codexServerStop);
  // After the Bureau: a run still in flight may be calling a source's tool.
  await step(held.toolSources && (() => held.toolSources?.close()));
  await step(held.replacementEngine && (() => held.replacementEngine?.[Symbol.asyncDispose]()));
  const { storage } = held;
  await step(storage && (() => disposeHostStorage(storage)));
  await step(() => held.bungalow.close());
  if (failures.length > 0) {
    throw new HostTeardownError(failures, failures.length === recordFailures);
  }
}
