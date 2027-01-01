import {
  authorizeWorkspaceClass,
  authorizeWorkspaceOperation,
} from '../workspace-authorization.ts';

/**
 * `bureau.agents.definitions.*` and `bureau.agents.catalog`: the agent definitions of a Bureau
 * (COR-1526), written, read, and deleted through the same Markdown files a
 * person edits by hand (COR-1524), and the models and tools those files may name.
 *
 * `bureau.agents.try` (COR-1911) takes a definition that is not saved and starts a throwaway context
 * with it; it needs `bureau.agents:write`, as `create` does, and writes no file.
 *
 * `bureau.agents.versions.list` and `bureau.agents.versions.restore` (COR-1815) keep the saved
 * versions of an agent apart from its runs: `list` is read like `revisions`, and `restore` is
 * written like `update`. A `savedBy` on a version is the caller's owner string, so a save through
 * these operations is distinguishable from an edit made to the file by hand, which has none.
 *
 * Every agent belongs to the deployment's owner of record, and there is no owner field in a file.
 * A caller reaches the definitions it owns without any scope; `bureau.agents:read` grants `get`,
 * `list`, `revisions`, and `catalog` to any caller, and `bureau.agents:write` grants `create`,
 * `update`, and `delete`, and neither implies the other. A caller that may
 * not see definitions is answered as if there were none: an empty page, or `NotFound`. `create`
 * and `catalog` have no resource to hide, so a caller who may not use them is refused with
 * `Forbidden`.
 *
 * Operations address an agent by its identifier, which is its filename without `.md`, or the key
 * of a code-defined agent, never by its display name. A code-defined agent can be read and listed
 * but not written: an `update` or `delete` of one is answered `NotFound`.
 *
 * A write fails with a typed `Conflict` (`data.reason` is `agent-file-exists`, or
 * `shadows-code-agent` for the key of a code-defined agent) when the identifier is taken, with
 * `StaleRevision` (`data.expectedRevision` is the hash the caller sent and `data.currentRevision`
 * the hash of what is on disk) when the file changed since the caller read it, and with
 * `Unprocessable` (`data.reason` is the problem code) when the result would not load; each writes
 * nothing. Every write that changed a file is appended to the audit trail, filed under
 * `agent:<identifier>` and attributed to the caller.
 *
 * @module agent-definitions-operations
 */

import { defineOperation, type OperationFault, type Principal } from '@lostgradient/backchannel';
import {
  projectDescriptor,
  type AgentSkillDescriptor,
  type BackendDescriptor,
} from '@lostgradient/operative';
import { z } from 'zod';

import { DROPPED_CODE_AGENT_BEHAVIORS, type AgentDefinitions } from '../../agent-catalog.ts';
import { type HiddenModel, type ModelVisibilityHost, rowsSeenBy } from '../../agent-models.ts';
import {
  type AgentCodeDefinition,
  type AgentFileDetail,
  type AgentListing,
  resolveModelDescriptor,
} from '../../agent-file-catalog.ts';
import {
  AGENT_IDENTIFIER_MAX_LENGTH,
  agentAllowedSkillsSchema,
  agentChildAgentsSchema,
  agentCompactionSchema,
  agentContributionIdsSchema,
  agentCostLimitSchema,
  agentDefaultEffortSchema,
  codexAgentFileSchema,
  AgentFileConflictError,
  AgentFileError,
  agentFileFromSchema,
  agentGuardrailSelectionsSchema,
  agentReferencesSchema,
  agentRetrySchema,
  agentSkillDescriptorSchema,
  agentStepLimitSchema,
  agentToolApprovalSchema,
  agentToolLimitSchema,
  checkModelsList,
  storedAgentGuardrailSelectionsSchema,
  type AgentCostLimit,
  type AgentFileDefinition,
  type AgentFileDefinitionInput,
} from '../../agent-file.ts';
import { agentFileWorkerSchema, checkWorkerShape } from '../../agent-file-worker.ts';
import type { AgentFileCreateOptions } from '../../agent-file-writer.ts';
import { agentReferenceDigestSchema } from '../../agent-reference-documents.ts';
import {
  approvalChangesOf,
  type SaysApprovalChanges,
  throwApprovalLoosening,
} from '../../approval-loosening.ts';
import { auditTrailAgentOwnerId } from '../../audit-trail.ts';
import type { BureauAgents } from '../../bureau-types/tasks.ts';
import { TOOL_APPROVAL_MODES } from '../../tool-approval.ts';
import { mayAccessAgents } from '../agent-access.ts';
import { bureauFaultOf } from '../bureau-fault-policy.ts';
import type { BureauScope } from '../bureau-scopes.ts';
import { ownerOfPrincipal, type BureauOwnershipHost } from '../owner-predicate.ts';
import { type SaysHowRunsBegin, starterOf } from '../../run-starter.ts';
import {
  agentOverridesOutputSchema,
  auditOverrideWrite,
  overrideVersionView,
} from './agent-overrides-wire.ts';
import { summarizeVersion } from './agent-version-summary.ts';
import type { BureauDryRunHost } from './dry-run-references.ts';
import { dryRunField, dryRunResult, orDryRun } from './dry-run.ts';
import {
  DEFAULT_PAGE_LIMIT,
  pageFields,
  resourceNotFound,
  unaryTransports as transports,
  unknownKeyPolicy,
} from './management-schemas.ts';

/** One entry of the audit trail, as the operations write it. */
export interface AgentDefinitionAuditEntry {
  readonly runId: string;
  readonly type:
    'agent.created' | 'agent.updated' | 'agent.deleted' | 'agent.disabled' | 'agent.enabled';
  readonly detail: AgentDefinitionAuditDetail;
  /** The caller's owner string; absent for a caller the deployment cannot attribute. */
  readonly principal?: string;
}

/**
 * What an agent write's audit entry says about it. Beyond the file hashes, it names the saved
 * version the write made (COR-2009), so the audit log can say "Tool runner · version 3 → 4" and
 * what changed without carrying any of the definition's text: the instructions' before and after
 * are read from `bureau.agents.versions.list`, never from the trail.
 */
export interface AgentDefinitionAuditDetail {
  /** The agent's identifier. */
  readonly id: string;
  /** The SHA-256 of the file the write left; absent when a disable or an enable wrote no file. */
  readonly hash?: string;
  /** The hash the write replaced, for an update. */
  readonly previousHash?: string;
  /** The agent's identifier again, under the key every audit record names an agent with. */
  readonly agentName?: string;
  /** The saved version (definition revision) the write made; absent when none was stored. */
  readonly revision?: number;
  /** The saved version it replaced; absent for a first version or when none is stored. */
  readonly previousRevision?: number;
  /** The definition's keys that changed, in the definition's order, joined by commas: `instructions,tools`. */
  readonly changedKeys?: string;
  /** The tool identifiers the write added to `tools`, joined by commas; absent when none. */
  readonly toolsAdded?: string;
  /** The tool identifiers the write removed from `tools`, joined by commas; absent when none. */
  readonly toolsRemoved?: string;
}

/** What the agent definition operations read from the handler's `host`. */
export type BureauAgentDefinitionsOperationHost = BureauOwnershipHost &
  ModelVisibilityHost & {
    readonly agentDefinitions: {
      readonly agents: SaysApprovalChanges<
        SaysHowRunsBegin<
          Pick<
            BureauAgents<AgentDefinitions>,
            | 'list'
            | 'detail'
            | 'tools'
            | 'revisions'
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
          >,
          'try'
        >,
        'create' | 'update' | 'rename' | 'duplicate' | 'try'
      > & {
        readonly versions: SaysApprovalChanges<
          BureauAgents<AgentDefinitions>['versions'],
          'restore'
        >;
        readonly overrides: SaysApprovalChanges<
          BureauAgents<AgentDefinitions>['overrides'],
          'save' | 'restore'
        >;
      };
      /** Whether an agent that can run answers over A2A (`a2a-opt-in.ts`). */
      readonly optsIntoA2A: (listing: AgentListing) => boolean;
      /** The rows of the deployment's model catalog, as the catalog holds them. */
      readonly models: () => readonly BackendDescriptor[];
      /** Appends to the durable audit trail; resolves without writing when the Bureau keeps none. */
      readonly audit: (entry: AgentDefinitionAuditEntry) => Promise<void>;
    };
  };

/** The same cap the file format has, so no identifier a request can name is one no file can have. */
const agentIdentifier = z
  .string()
  .min(1)
  .max(AGENT_IDENTIFIER_MAX_LENGTH)
  .describe('The identifier of the agent.');
const hash = z
  .string()
  .min(1)
  .describe(
    'The `hash` of the agent file the caller read; a file that has changed since is a `StaleRevision` fault and nothing is written.',
  );

const problemSchema = z.object({
  code: z.string(),
  message: z.string(),
  issues: z.array(z.object({ path: z.string(), message: z.string() })).nullable(),
});

const agentListingSchema = z.object({
  id: z.string(),
  source: z.enum(['code', 'file']),
  runtime: z.literal('codex').optional(),
  /** `unavailable` is a code agent of a disabled plugin, listed read-only (COR-2009): it can be read and duplicated, never run. `disabled` is an agent a person disabled with `bureau.agents.disable` (COR-2429): it can be read, and runs nothing until `bureau.agents.enable`. */
  state: z.enum(['ready', 'invalid', 'unavailable', 'disabled']),
  name: z.string(),
  description: z.string().nullable(),
  a2a: z.boolean(),
  owner: z.string(),
  hash: z.string().nullable(),
  definitionRevision: z.number().int().positive().nullable(),
  problem: problemSchema.nullable(),
  /** The plugin whose read-only layer ships the agent (`plugin:name`), or whose disabled code ships it (COR-2009); `null` for an owner's file or any other code agent (COR-1873). */
  plugin: z.string().nullable(),
  /** Why an `unavailable` agent cannot run, such as `Plugin Demo is disabled`; `null` in every other state (COR-2009). */
  unavailable: z.object({ code: z.enum(['plugin-disabled']), message: z.string() }).nullable(),
  /** `hidden` keeps a disabled plugin agent out of Chat's agent picker (COR-2233). */
  visibility: z.enum(['hidden']).optional(),
});

const definitionOutputSchema = z.object({
  name: z.string(),
  description: z.string().nullable(),
  model: z.string(),
  codex: codexAgentFileSchema.optional(),
  /** The paired Worker a `worker/<connection>/<model>` agent runs on, and its payer (COR-3670); absent for every other agent. */
  worker: agentFileWorkerSchema.optional(),
  /** The models a session of the agent may be switched to (COR-1559); `null` when the file lists none. */
  models: z.array(z.string()).nullable(),
  /** The reasoning effort a chat of the agent starts at (COR-1961); `null` when the file sets none and no effort is sent. */
  effort: agentDefaultEffortSchema.nullable(),
  tools: z.array(z.string()),
  card: z.array(agentSkillDescriptorSchema),
  /** The executable skills a run may activate, by name (COR-1975); `null` when the file lists none and the agent has no skills. */
  skills: agentAllowedSkillsSchema.nullable(),
  children: agentChildAgentsSchema.nullable(),
  a2a: z.boolean(),
  /**
   * What a run may take, a run and a chat may spend, and a run's tools may use (COR-2138): `steps`,
   * the most steps one run may take (`null` when the file sets none and Operative's default
   * applies); `cost`, in US dollars (`null` when the file sets no spend limit); `tools`, what one
   * run's tools may use (`null` when the file sets no limit).
   */
  limits: z.object({
    steps: z.number().int().nullable(),
    cost: agentCostLimitSchema.nullable(),
    tools: agentToolLimitSchema.nullable(),
  }),
  /** How a run retries a failed generate call; `null` when the file sets none and it does not. */
  retry: agentRetrySchema.nullable(),
  /** Whether and when a run compacts its conversation; `null` when the file sets none and it does not. */
  compaction: agentCompactionSchema.nullable(),
  /** The reference documents, as paths beside the file; `null` when the file lists none. */
  references: agentReferencesSchema.nullable(),
  /**
   * The plugin guardrails the file lists, each `plugin:name` or `{ id, configuration }` (COR-2118);
   * `null` when it lists none, and only Operative's default applies.
   */
  guardrails: storedAgentGuardrailSelectionsSchema.nullable(),
  /** The plugin interceptors (`plugin:name`) the file lists; `null` when it lists none. */
  interceptors: agentContributionIdsSchema.nullable(),
  /** The plugin guardrails (`plugin:name`) the file runs only once the session is tainted; `null` when it lists none. */
  escalations: agentContributionIdsSchema.nullable(),
  /** When each tool asks a person first; `null` when the file sets none and every tool asks on changes. */
  approvals: agentToolApprovalSchema.nullable(),
  /** Where a copy came from (COR-2234): the agent Duplicate copied and its version then (a file agent's `hash`, a code agent's version); `null` for a file that is not a copy. */
  from: agentFileFromSchema.nullable(),
  instructions: z.string(),
});

/** What a code-defined agent states about itself (COR-1818); read-only, since no file backs it. */
const codeDefinitionSchema = z.object({
  name: z.string(),
  description: z.string().nullable(),
  /** The model its next step would use, `<provider>/<model>`; `null` for a scripted or routed agent. */
  model: z.string().nullable(),
  /** The models a session may be switched to, `<provider>/<model>`; empty for a fixed, routed or opaque agent. */
  models: z.array(z.string()),
  tools: z.array(z.string()),
  /** The executable skills the agent can activate, by name; not `card`. */
  skills: z.array(z.string()),
  card: z.array(agentSkillDescriptorSchema),
  instructions: z.string().nullable(),
});

const agentDetailSchema = agentListingSchema.extend({
  definition: definitionOutputSchema.nullable(),
  /** A code-defined agent's own statement of itself; `null` for a file agent. */
  codeDefinition: codeDefinitionSchema.nullable(),
  /**
   * What a copy of this agent would lose, stated before any write (COR-2232): for a plugin's code
   * agent, the same list `duplicate` answers as `dropped`; empty for a file agent and a built-in agent.
   */
  dropped: z.array(z.enum(DROPPED_CODE_AGENT_BEHAVIORS)),
  /**
   * For a copy, the version of the agent it was copied from as that agent is now (COR-2234): a
   * code agent's own `version` else its plugin's, or a file agent's `hash`, which `definition.from.version`
   * is compared with. `null` when the file is not a copy, or its source is not loaded.
   */
  fromNow: z.string().nullable(),
  text: z.string().nullable(),
  /**
   * The size in bytes of each reference document a file agent read, in the order its `references`
   * lists them (COR-2020); `null` for a code agent, a file with no references, and a file whose
   * documents could not all be read.
   */
  referenceSizes: z
    .array(z.object({ path: z.string(), size: z.number().int().nonnegative() }))
    .nullable(),
  /**
   * The same documents as they were read (COR-3670): the state a save sends back as
   * `expectedReferences`, and the text for a caller who may save the agent.
   */
  referenceDocuments: z
    .array(
      z.object({
        path: z.string(),
        /** The SHA-256 of the document's bytes, as lowercase hex. */
        digest: z.string(),
        /** The document isn't as the caller last saved the agent with it. */
        changed: z.boolean(),
        /** `null` for a caller who may not write agents. */
        text: z.string().nullable(),
      }),
    )
    .nullable(),
  /**
   * What to read before a save (COR-3736): the agent's text was changed outside the operations since
   * it was last saved. `null` when it wasn't, for a caller who may not write agents, and for a code
   * agent.
   */
  textChange: z
    .object({
      /** The definition as it is, to compare with `lastSaved.text`; the file's text without one. */
      text: z.string(),
      /** The newest version a person saved; `null` when nobody has. */
      lastSaved: z
        .object({
          revision: z.number().int().positive(),
          savedAt: z.string(),
          /** `null` when the change is in something no operation writes. */
          text: z.string().nullable(),
        })
        .nullable(),
    })
    .nullable(),
});

/**
 * What a caller supplies to `create` or `update`. An update keeps `effort`, `skills`, `a2a`,
 * `limits`, `retry`, `compaction`, `references`, `guardrails`, `escalations`, `interceptors` and `approvals` when it
 * leaves them out (and each of `limits`' `steps`, `cost` and `tools` that it leaves out of `limits`), so
 * an editor that rewrites a definition cannot change an agent's skills, turn its A2A opt-in off, or
 * drop its step limit, retry, compaction, references, guardrails, interceptors, spend limit, tool
 * limit or tool approvals, by omitting them; `null` removes any of them but `a2a`.
 */
const definitionInputSchema = z
  .strictObject({
    name: z.string().optional(),
    description: z.string().nullable().optional(),
    model: z.string().min(1),
    codex: codexAgentFileSchema.nullish(),
    /**
     * The paired Worker the agent runs on (COR-3670): its `installation`, and the `billing` the
     * agent is saved with, `api-key` or `plan`. Required with a `model` written
     * `worker/<connection>/<model>` and refused with any other, so an update that changes `model`
     * to another provider's leaves it out.
     */
    worker: agentFileWorkerSchema.nullish(),
    /**
     * The models a session may be switched to (COR-1559), checked as a file's frontmatter is: each
     * entry `<provider>/<name>`, unique, the list not empty and including `model`. Omitting it (or
     * sending `null`, as `description` may) leaves the definition with no list: on `update` that
     * removes the file's list, exactly as omitting `tools` removes its tools. `get` answers `null`
     * for a file that lists none, as it does for a `description` it lacks.
     */
    models: z.array(z.string()).nullable().optional(),
    /**
     * The reasoning effort a chat of the agent starts at, which the default `model` must support
     * (`effort-not-supported` otherwise). Omitted, a create sets none and an update keeps the
     * file's; `null` removes the file's.
     */
    effort: agentDefaultEffortSchema.nullable().optional(),
    tools: z.array(z.string().min(1)).optional(),
    card: z.array(agentSkillDescriptorSchema).optional(),
    /**
     * The executable skills a run may activate, by name. A name the file does not list already must
     * be a skill the deployment can grant: one from a source it does not trust, or one its catalog
     * lacks, is refused as `skill-not-grantable`. An empty list grants none. Omitted, a create lists
     * none and an update keeps the file's; `null` removes the file's.
     */
    skills: agentAllowedSkillsSchema.nullable().optional(),
    children: agentChildAgentsSchema.nullable().optional(),
    /** Whether the agent opts into A2A. Omitted, a create is `false` and an update keeps the file's value. */
    a2a: z.boolean().optional(),
    /**
     * What a run, a chat and a run's tools may use (COR-2138). `steps` is the most steps one run may
     * take, 1 to 1000. `cost` is what the agent may spend, in US dollars: `run` (a positive number),
     * `chat` (the most a chat may spend across its runs: once its earlier runs have spent it, the
     * next run ends `budget-exceeded` before it starts) and `warn` (up to ten fractions of `run`, each
     * between 0 and 1, at which the run's activity shows a warning); the agent's model must have a
     * price in US dollars in the model catalog. `tools` is what one run's tools may use: `calls` (a
     * whole number of tool calls) and `seconds` (how long, from the start of the run, its tools may
     * be called); at least one. The first call after a limit is reached ends the run, finish reason
     * `budget-exceeded`. Omitted, a create sets no limits and an update keeps the file's; `null`
     * removes the file's. Inside `limits`, a key left out keeps the file's value on an update, and
     * `null` removes it, so Operative's default steps apply again, or the run has no spend or tool
     * limit.
     */
    limits: z
      .strictObject({
        steps: agentStepLimitSchema.nullable().optional(),
        cost: agentCostLimitSchema.nullable().optional(),
        tools: agentToolLimitSchema.nullable().optional(),
      })
      .nullable()
      .optional(),
    /**
     * How a run retries a failed generate call. Omitted, a create sets none and an update keeps the
     * file's value; `null` removes the file's, so the run does not retry.
     */
    retry: agentRetrySchema.nullable().optional(),
    /**
     * Whether and when a run compacts its conversation, which needs a configured summarizer model.
     * Omitted, a create sets none and an update keeps the file's value; `null` removes the file's.
     */
    compaction: agentCompactionSchema.nullable().optional(),
    /**
     * Documents, as paths relative to the agent file's directory, whose text joins the agent's
     * instructions. Omitted, a create lists none and an update keeps the file's list; `null`, or an
     * empty list, removes it.
     */
    references: agentReferencesSchema.nullable().optional(),
    /**
     * The plugin guardrails the agent runs besides Operative's default preset, which every agent
     * runs: each `plugin:name` (no version) or `{ id, configuration }` (COR-2118), and each id once.
     * Omitted, a create lists none and an update keeps the file's list; `null`, or an empty list,
     * removes it. An id no plugin contributes is refused as `reference-unresolved`, and a
     * configuration the guardrail's schema refuses as `invalid-guardrail-configuration`.
     */
    guardrails: agentGuardrailSelectionsSchema.nullable().optional(),
    /**
     * The plugin interceptors (`plugin:name`, no version) the agent runs. Omitted, a create lists none
     * and an update keeps the file's list; `null`, or an empty list, removes it. An id no plugin
     * contributes is refused as `reference-unresolved`.
     */
    interceptors: agentContributionIdsSchema.nullable().optional(),
    /**
     * The plugin guardrails (`plugin:name`, ids only) that run only once the session is tainted
     * (COR-2109). Omitted, a create lists none and an update keeps the file's list; `null`, or an
     * empty list, removes it. An id no plugin contributes is refused as `reference-unresolved`.
     */
    escalations: agentContributionIdsSchema.nullable().optional(),
    /**
     * When each tool asks a person before it runs: a tool name from `tools` mapped to `never`,
     * `on-changes`, `always` or `blocked`. A tool left out asks on changes. Omitted, a create sets
     * none and an update keeps the file's; `null` or an empty map removes the file's.
     */
    approvals: agentToolApprovalSchema.nullable().optional(),
    /**
     * Where a copy came from (COR-2234), accepted so a definition a read answered can go back as an
     * update, and ignored: only Duplicate writes `from`, and a write keeps the file's.
     */
    from: agentFileFromSchema.nullable().optional(),
    instructions: z.string(),
  })
  .superRefine((definition, context) => {
    checkModelsList(definition, context);
    checkWorkerShape(definition, context);
  })
  .describe(
    'The agent’s definition: `name`, `description`, `model`, `worker` (the `installation` of the paired Worker a `model` written `worker/<connection>/<model>` runs on, and its `billing`, `api-key` or `plan`), `models` (the models a session may be switched to), `effort` (the reasoning effort a chat of the agent starts at: `low`, `medium`, `high`, `xhigh` or `max`, which `model` must support), `tools`, `card`, `skills` (the executable skills a run may activate), `a2a` (whether the agent opts into A2A), `limits` (`steps`, the most steps a run takes, 1 to 1000; `cost`, what the agent may spend in US dollars: `run`, `chat` and `warn` fractions of `run`; `tools`: `calls` and `seconds`), `retry` (`attempts` 1 to 10, `delayMilliseconds` 0 to 60000, `jitter`), `compaction` (`enabled`, `thresholdPercent` 50 to 95), `references` (paths of documents beside the file, whose text joins the instructions), `guardrails`, `escalations` and `interceptors` (ids of plugin guardrails, of guardrails that run only once the session is tainted, and of run interceptors, each `plugin:name`), `approvals` (a tool from `tools` mapped to `never`, `on-changes`, `always` or `blocked`) and `instructions`.',
  );

/**
 * The definition to write, from what the caller sent. Zod types an optional key as possibly
 * `undefined`; the schema never produces one that is present as `undefined`. A `null` list is no
 * list.
 */
function definitionOf(input: z.infer<typeof definitionInputSchema>): AgentFileDefinitionInput {
  const { models, from: _from, ...rest } = input;
  return { ...rest, ...(models == null ? {} : { models }) } as AgentFileDefinitionInput;
}

/**
 * Refuses a definition that names a model the caller may not read, exactly as the catalog refuses
 * one it lacks (COR-3235). The model a file already names (`kept`) is the caller's to keep.
 */
async function refuseHiddenModel(
  host: BureauAgentDefinitionsOperationHost,
  principal: Principal,
  model: string,
  kept?: string,
): Promise<void> {
  const hides = await host.hiddenModels(principal);
  if (hides === undefined || model === kept) return;
  const rows = host.agentDefinitions.models();
  const seen = resolveModelDescriptor(model, rowsSeenBy(hides, rows));
  if ('provider' in seen || !('provider' in resolveModelDescriptor(model, rows))) return;
  throw new AgentFileError(seen.code, seen.message);
}

const writeResultSchema = z.object({
  id: z.string(),
  hash: z.string(),
  warning: z
    .string()
    .optional()
    .describe(
      'What the save leaves for a person to do: one sentence, for a file that holds text from outside Interborough which the save didn’t say was shown. Absent otherwise.',
    ),
});

/** COR-3670 — the state of the documents a save is made over, as a read returned it. */
const expectedReferencesInput = z
  .array(agentReferenceDigestSchema)
  .optional()
  .describe(
    'The reference documents as the caller read them: the `path` and `digest` of each entry of `referenceDocuments`. A document the definition lists that has another digest now, or that is left out here, refuses the write as a `Conflict` with the reason `agent-reference-changed`, whose message names it, and nothing is written. A save records its author for the file and the documents they read, so a save that omits this for a definition with documents records no author.',
  );

/** COR-3736 — the file a save is made over, as its saver was shown it. */
const shownHashInput = hash
  .optional()
  .describe(
    'The `hash` of the file whose text, with its `textChange`, was shown to the signed-in person who saves, which is the file the write replaces. Where a `textChange` is there to read, a save that omits this, that names another file, or that anybody else makes, is made and records no author.',
  );

const referenceDocumentInputSchema = z
  .object({
    path: z.string().min(1),
    text: z.string(),
  })
  .strict()
  .describe('One UTF-8 reference document staged beside the agent file.');

const referenceDocumentsInput = z
  .array(referenceDocumentInputSchema)
  .optional()
  .describe('UTF-8 reference documents to publish only if this definition write succeeds.');

/** COR-2231 — a duplicate also names what the copy loses; empty for a copy of a file agent. */
const duplicateResultSchema = writeResultSchema.extend({
  dropped: z.array(z.enum(DROPPED_CODE_AGENT_BEHAVIORS)),
});

/** The reason a file is not an agent, as a wire object. */
function problemView(problem: NonNullable<AgentListing['problem']>) {
  return {
    code: problem.code,
    message: problem.message,
    issues: problem.issues?.map((issue) => ({ ...issue })) ?? null,
  };
}

/**
 * An agent as the wire shows it. `a2a` is whoever opts the agent in saying so: the `a2a.agents`
 * setting where it names the agent, else the handler's `a2a` allowlist for a code-defined agent, or
 * its own file for a persisted one.
 */
function listingView(host: BureauAgentDefinitionsOperationHost, listing: AgentListing) {
  // An unavailable or disabled agent answers nobody, A2A callers included.
  const a2a =
    listing.state !== 'unavailable' &&
    listing.state !== 'disabled' &&
    host.agentDefinitions.optsIntoA2A(listing);
  return {
    id: listing.id,
    source: listing.source,
    ...(listing.runtime === undefined ? {} : { runtime: listing.runtime }),
    state: listing.state,
    name: listing.name,
    description: listing.description,
    a2a,
    owner: listing.owner,
    hash: listing.definitionHash ?? null,
    definitionRevision: listing.definitionRevision ?? null,
    problem: listing.problem === undefined ? null : problemView(listing.problem),
    plugin: listing.plugin ?? null,
    unavailable: listing.unavailable === undefined ? null : { ...listing.unavailable },
    ...(listing.visibility === 'hidden' ? { visibility: 'hidden' as const } : {}),
  };
}

/** A skill descriptor with its readonly arrays copied, so it is the plain data the wire holds. */
function skillView(skill: AgentSkillDescriptor) {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    tags: [...skill.tags],
    ...(skill.examples === undefined ? {} : { examples: [...skill.examples] }),
    ...(skill.inputModes === undefined ? {} : { inputModes: [...skill.inputModes] }),
    ...(skill.outputModes === undefined ? {} : { outputModes: [...skill.outputModes] }),
  };
}

/** A cost limit with its array copied, so it is the plain data the wire holds. */
function costLimitView(limit: AgentCostLimit | undefined) {
  return limit === undefined
    ? null
    : {
        run: limit.run,
        ...(limit.chat === undefined ? {} : { chat: limit.chat }),
        ...(limit.warn === undefined ? {} : { warn: [...limit.warn] }),
      };
}

function definitionView(definition: AgentFileDefinition) {
  return {
    name: definition.name,
    description: definition.description,
    model: definition.model,
    ...(definition.codex === undefined ? {} : { codex: definition.codex }),
    ...(definition.worker === undefined ? {} : { worker: { ...definition.worker } }),
    models: definition.models === undefined ? null : [...definition.models],
    effort: definition.effort ?? null,
    tools: [...definition.tools],
    card: definition.card.map(skillView),
    skills: definition.skills === undefined ? null : [...definition.skills],
    children: definition.children === undefined ? null : [...definition.children],
    a2a: definition.a2a,
    limits: {
      steps: definition.limits?.steps ?? null,
      cost: costLimitView(definition.limits?.cost),
      tools: definition.limits?.tools === undefined ? null : { ...definition.limits.tools },
    },
    retry: definition.retry === undefined ? null : { ...definition.retry },
    compaction: definition.compaction === undefined ? null : { ...definition.compaction },
    references: definition.references === undefined ? null : [...definition.references],
    guardrails:
      definition.guardrails === undefined ? null : structuredClone([...definition.guardrails]),
    interceptors: definition.interceptors === undefined ? null : [...definition.interceptors],
    escalations: definition.escalations === undefined ? null : [...definition.escalations],
    approvals: definition.approvals === undefined ? null : { ...definition.approvals },
    from: definition.from === undefined ? null : { ...definition.from },
    instructions: definition.instructions,
  };
}

/**
 * A code agent's definition with its arrays copied, so it is the plain data the wire holds. A model
 * withheld from the caller is left out of `models`, unless it is the agent's own.
 */
function codeDefinitionView(definition: AgentCodeDefinition, hides?: HiddenModel) {
  const withheld = (name: string) => {
    const [provider = '', ...model] = name.split('/');
    return name !== definition.model && hides?.({ provider, model: model.join('/') }) === true;
  };
  return {
    name: definition.name,
    description: definition.description,
    model: definition.model,
    models: definition.models.filter((name) => !withheld(name)),
    tools: [...definition.tools],
    skills: [...definition.skills],
    card: definition.skillDescriptors.map(skillView),
    instructions: definition.instructions,
  };
}

function detailView(
  host: BureauAgentDefinitionsOperationHost,
  detail: AgentFileDetail,
  hides: HiddenModel | undefined,
  readsDocuments: boolean,
) {
  return {
    ...listingView(host, detail),
    definition: detail.definition === null ? null : definitionView(detail.definition),
    codeDefinition:
      detail.codeDefinition === undefined ? null : codeDefinitionView(detail.codeDefinition, hides),
    dropped: [...(detail.dropped ?? [])],
    fromNow: detail.fromNow ?? null,
    text: detail.text,
    referenceSizes:
      detail.referenceSizes === undefined
        ? null
        : detail.referenceSizes.map((entry) => ({ path: entry.path, size: entry.size })),
    referenceDocuments:
      detail.referenceDocuments === undefined
        ? null
        : detail.referenceDocuments.map(({ path, digest, changed, content }) => ({
            path,
            digest,
            changed,
            text: readsDocuments ? content : null,
          })),
    textChange:
      detail.textChange === undefined ||
      !readsDocuments ||
      // A file with something wrong in it is put right first.
      (detail.problem !== undefined && detail.problem.code !== 'needs-setup')
        ? null
        : { text: detail.textChange.text, lastSaved: detail.textChange.lastSaved },
  };
}

function mayAccess(
  host: BureauAgentDefinitionsOperationHost,
  principal: Principal,
  operatorScope: BureauScope,
): boolean {
  return mayAccessAgents(host.ownership, principal, operatorScope);
}

/** A caller who may not use `operatorScope` is answered as if the agent were missing. */
export function requireAccess(
  host: BureauAgentDefinitionsOperationHost,
  principal: Principal,
  operatorScope: BureauScope,
  identifier: string,
): BureauAgentDefinitionsOperationHost['agentDefinitions'] {
  if (!mayAccess(host, principal, operatorScope)) throw resourceNotFound('agent', identifier);
  return host.agentDefinitions;
}

/**
 * The agents an operation that changes an existing agent may reach. A caller who may not write
 * is answered as if the agent were missing, and so is every caller for a code-defined key: its
 * definition is code, its A2A opt-in is the allowlist's, and no file is read, written, or
 * removed on its behalf, whether or not a same-named file lies in the directory.
 */
export function requireWritableAgent(
  host: BureauAgentDefinitionsOperationHost,
  principal: Principal,
  identifier: string,
): BureauAgentDefinitionsOperationHost['agentDefinitions'] {
  const definitions = requireAccess(host, principal, 'bureau.agents:write', identifier);
  const codeDefined = definitions.agents
    .list()
    .some((listing) => listing.id === identifier && listing.source === 'code');
  if (codeDefined) throw resourceNotFound('agent', identifier);
  return definitions;
}

/** A caller who may not use an operation that addresses no existing agent is refused outright. */
function requireScope(
  host: BureauAgentDefinitionsOperationHost,
  principal: Principal,
  operatorScope: BureauScope,
  action: string,
): BureauAgentDefinitionsOperationHost['agentDefinitions'] {
  if (!mayAccess(host, principal, operatorScope)) {
    throw {
      code: 'Forbidden',
      message: `${action} requires ${operatorScope}`,
      data: { reason: `missing scope ${operatorScope}` },
    } satisfies OperationFault;
  }
  return host.agentDefinitions;
}

/**
 * The fault a failed write of an agent file is answered with, or rethrows `error`.
 *
 * Weft's `Conflict` fault carries a `reason` and nothing else, so the hash a stale write needs to
 * retry travels in `StaleRevision`, the fault Weft defines for exactly that.
 */
export function faultOf(error: unknown, id: string, expectedHash?: string): never {
  throwApprovalLoosening(error);
  if (error instanceof AgentFileConflictError) {
    if (error.code === 'agent-file-changed' && error.currentHash !== undefined) {
      throw {
        code: 'StaleRevision',
        message: error.message,
        data: {
          ...(expectedHash === undefined ? {} : { expectedRevision: expectedHash }),
          currentRevision: error.currentHash,
        },
      } satisfies OperationFault;
    }
    throw {
      code: 'Conflict',
      message: error.message,
      data: { reason: error.code },
    } satisfies OperationFault;
  }
  if (error instanceof AgentFileError) {
    switch (error.code) {
      case 'agent-file-not-found':
        throw resourceNotFound('agent', id);
      case 'agent-version-not-found':
        throw {
          code: 'NotFound',
          message: error.message,
          data: { resource: 'agent-version', identifier: id },
        } satisfies OperationFault;
      case 'invalid-identifier':
        throw {
          code: 'InvalidParams',
          message: error.message,
          data: { issues: [{ path: ['id'], message: error.message, code: 'custom' }] },
        } satisfies OperationFault;
      case 'agent-directory-not-configured':
        throw {
          code: 'UnsupportedCapability',
          message: 'This Bureau has no agent directory, so its agents cannot be written',
          data: { capability: 'agent-directory' },
        } satisfies OperationFault;
      case 'agent-reference-changed':
      case 'shadows-code-agent':
        throw {
          code: 'Conflict',
          message: error.message,
          data: { reason: error.code },
        } satisfies OperationFault;
      default:
        throw {
          code: 'Unprocessable',
          message: error.message,
          data: { reason: error.code },
        } satisfies OperationFault;
    }
  }
  throw error;
}

/** The tools in `next` and not in `previous`, joined by commas, or `undefined` when there are none. */
function addedTools(previous: readonly string[], next: readonly string[]): string | undefined {
  const before = new Set(previous);
  const added = next.filter((tool) => !before.has(tool));
  return added.length === 0 ? undefined : added.join(',');
}

/**
 * The saved version a write left, and the one before it, as audit detail (COR-2009): read after
 * the write from the agent's versions, matched by the file hash the write returned. A version that
 * is not stored (a code agent, a store that failed) adds nothing, and the entry names the hashes
 * alone, as it always did.
 */
async function versionDetailOf(
  host: BureauAgentDefinitionsOperationHost,
  type: AgentDefinitionAuditEntry['type'],
  result: { readonly id: string; readonly hash: string },
): Promise<Partial<AgentDefinitionAuditDetail>> {
  if (type === 'agent.deleted') return { agentName: result.id };
  const versions = await host.agentDefinitions.agents.versions
    .list(result.id)
    .catch(() => [] as const);
  const index = versions.findIndex((version) => version.hash === result.hash);
  if (index === -1) return { agentName: result.id };
  const current = versions[index]!;
  const previous = versions[index + 1];
  const toolsAdded = addedTools(previous?.definition.tools ?? [], current.definition.tools);
  const toolsRemoved =
    previous === undefined
      ? undefined
      : addedTools(current.definition.tools, previous.definition.tools);
  return {
    agentName: result.id,
    revision: current.revision,
    ...(previous === undefined ? {} : { previousRevision: previous.revision }),
    ...(current.changedKeys.length === 0 ? {} : { changedKeys: current.changedKeys.join(',') }),
    ...(toolsAdded === undefined ? {} : { toolsAdded }),
    ...(toolsRemoved === undefined ? {} : { toolsRemoved }),
  };
}

async function audit(
  host: BureauAgentDefinitionsOperationHost,
  principal: Principal,
  type: AgentDefinitionAuditEntry['type'],
  result: { readonly id: string; readonly hash: string },
  previousHash?: string,
): Promise<void> {
  const actor = ownerOfPrincipal(principal);
  await host.agentDefinitions.audit({
    runId: auditTrailAgentOwnerId(result.id),
    type,
    detail: {
      id: result.id,
      hash: result.hash,
      ...(previousHash === undefined ? {} : { previousHash }),
      ...(await versionDetailOf(host, type, result)),
    },
    ...(actor === undefined ? {} : { principal: actor }),
  });
}

const createInput = z.object({
  id: agentIdentifier,
  definition: definitionInputSchema,
  /** Never stored. A source the caller cannot read is answered exactly as one that does not exist. */
  copyOf: agentIdentifier
    .optional()
    .describe(
      'The identifier of the agent this definition is a copy of, which is not stored. A copy of a Codex agent that keeps its `codex.billing` is saved while Codex uses the other payer. A source that is missing, that the caller cannot read, or that names another `billing` changes nothing. Where a paired Worker runs only what the person who paired it saved, a copy of a file agent records its author only when they are the recorded author of the whole file it copies.',
    ),
  copyOfHash: hash
    .optional()
    .describe(
      'The `hash` of the file the copy was made from, as the caller read it. Where the agent named by `copyOf` has another file by the time of the save, the copy is written and records no author, and its text is still to be read. Left out, the copy is taken to be of the file that agent has.',
    ),
  expectedReferences: expectedReferencesInput,
});

/**
 * COR-3265 — the source of a copy as the writer takes it, or nothing for one the caller could not
 * read through `bureau.agents.definitions.get`: the create then answers as for a missing one, so it
 * never says that an agent exists or who pays for it.
 */
function readableSource(
  host: BureauAgentDefinitionsOperationHost,
  principal: Principal,
  copyOf: string | undefined,
): Pick<AgentFileCreateOptions, 'copyOf'> {
  if (copyOf === undefined || !mayAccess(host, principal, 'bureau.agents:read')) return {};
  // A code agent's own definition is what a read answers, never a same-named file beside it.
  const listed = host.agentDefinitions.agents.list().find((listing) => listing.id === copyOf);
  if (listed?.source !== 'file') return {};
  return { copyOf };
}

export const agentDefinitionsCreateOperation = defineOperation<
  typeof createInput,
  typeof writeResultSchema,
  BureauAgentDefinitionsOperationHost
>({
  name: 'bureau.agents.definitions.create',
  authorize: authorizeWorkspaceOperation('bureau.agents.definitions.create'),
  mcpExposable: false,
  summary: 'Create an agent definition',
  description:
    'Writes a new agent file for `id`, the agent’s identifier: a lowercase letter or digit, then lowercase letters, digits, and hyphens, ending in a letter or digit. A caller derives it from the agent’s name; the name is only a label. `definition` is the file’s frontmatter (`name`, `description`, `model` written `<provider>/<model-or-alias>`, `effort`, `tools`, `card`, `a2a`, `limits`, `retry`, `compaction`, `references`, `guardrails`, `escalations`, `interceptors`, `approvals`) and its body (`instructions`). A new agent does not opt into A2A unless `a2a` is `true`. A Codex agent whose `codex` names no `billing` is written with the payer Codex uses now (`plan` or `api-key`); one that names a payer Codex does not use is `Unprocessable` with the reason `needs-setup`, unless it is the payer the agent named by `copyOf` already has. The file is written to a temporary file and renamed into place, and the agent is in the catalog before the call returns. Requires `bureau.agents:write` unless the caller owns the deployment’s agents. A taken identifier, including the key of a code-defined agent, is a `Conflict`; a definition that would not load is `Unprocessable`, and nothing is written. A `model` or `models` entry that the `modelPolicy` deployment or Bureau layer forbids is `Unprocessable` with the reason `model-policy-denied`, its issue naming `model` or `models.<index>`. An `effort` the `model` does not support (a tier outside its portable tiers) is `Unprocessable` with the reason `effort-not-supported`, its issue naming `effort`. A `worker` the caller did not pair is `Unprocessable` with the reason `worker-not-paired`, the same answer as for one that does not exist; one that is connected and does not offer the `model` with that `billing` is `worker-choice-not-offered`; and a setting a Worker cannot honor is `worker-setting-not-supported`, its issue naming the key. Only a signed-in person can loosen an agent’s approvals: from any other caller, a `definition` that asks for less than its tools’ defaults, than the agent named by `copyOf`, or than the last version of an agent that had this `id`, is `Forbidden` and nothing is written.',
  destructive: true,
  tags: ['Agents'],
  inputSchema: createInput,
  outputSchema: writeResultSchema,
  producibleFaults: [
    'InvalidParams',
    'Forbidden',
    'Conflict',
    'Unprocessable',
    'UnsupportedCapability',
  ],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const definitions = requireScope(host, principal, 'bureau.agents:write', 'Creating an agent');
    try {
      await refuseHiddenModel(host, principal, input.definition.model);
      const result = await definitions.agents.create(input.id, definitionOf(input.definition), {
        savedBy: ownerOfPrincipal(principal),
        approvalChanges: approvalChangesOf(principal),
        hides: await host.hiddenModels(principal),
        expectedReferences: input.expectedReferences,
        ...readableSource(host, principal, input.copyOf),
        copyOfHash: input.copyOfHash,
      });
      await audit(host, principal, 'agent.created', result);
      return result;
    } catch (error) {
      return faultOf(error, input.id);
    }
  },
});

const updateInput = z.object({
  id: agentIdentifier,
  expectedHash: hash,
  definition: definitionInputSchema,
  expectedReferences: expectedReferencesInput,
  shownHash: shownHashInput,
});

const addReferenceInput = z.object({
  id: agentIdentifier,
  expectedHash: hash,
  name: z.string().min(1).max(255).describe('The file name of the reference document.'),
  content: z.string().describe('The UTF-8 text of the document, up to 64 KiB.'),
});
const addReferenceResultSchema = writeResultSchema.extend({ path: z.string() });

const renameInput = z.object({
  id: agentIdentifier,
  to: agentIdentifier,
  expectedHash: hash,
  /** The form Save payload, frozen into the durable identifier-change receipt. */
  definition: definitionInputSchema.optional(),
  referenceDocuments: referenceDocumentsInput.optional(),
  expectedReferences: expectedReferencesInput,
  shownHash: shownHashInput,
});
const renameResultSchema = z.object({
  from: z.string(),
  to: z.string(),
  sourceHash: z.string(),
  phase: z.enum(['prepared', 'target-published', 'cutover']),
  warning: writeResultSchema.shape.warning,
});

/** Changes a saved identifier and every supported durable reference to it. */
const agentDefinitionsRenameOperation = defineOperation<
  typeof renameInput,
  typeof renameResultSchema,
  BureauAgentDefinitionsOperationHost
>({
  name: 'bureau.agents.definitions.rename',
  authorize: authorizeWorkspaceOperation('bureau.agents.definitions.rename'),
  mcpExposable: false,
  summary: 'Change a saved agent identifier',
  description:
    'Changes a saved file agent identifier if it still has expectedHash. Supplying definition saves those staged edits and reference documents in the same durable operation. Schedules, workflow agent references and agent-scoped hooks move to the new identifier from the caller perspective; retained schedule chats keep their existing chat. Without a definition the change records its author only when they are the recorded author of the whole file. Code and plugin agents cannot be changed this way. Only a signed-in person can loosen an agent’s approvals: from any other caller, a definition that asks for less than the saved agent is Forbidden, and neither the edits nor the identifier change is made.',
  destructive: true,
  tags: ['Agents'],
  inputSchema: renameInput,
  outputSchema: renameResultSchema,
  producibleFaults: [
    'InvalidParams',
    'Forbidden',
    'NotFound',
    'StaleRevision',
    'Conflict',
    'Unprocessable',
    'UnsupportedCapability',
  ],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const definitions = requireWritableAgent(host, principal, input.id);
    try {
      if (input.definition !== undefined) {
        const current = await definitions.agents.detail(input.id);
        const kept = current?.definition?.model;
        await refuseHiddenModel(host, principal, input.definition.model, kept);
      }
      const actor = ownerOfPrincipal(principal);
      const result = await definitions.agents.rename(input.id, input.to, {
        expectedHash: input.expectedHash,
        approvalChanges: approvalChangesOf(principal),
        hides: await host.hiddenModels(principal),
        ...(actor === undefined ? {} : { actor }),
        ...(input.definition === undefined ? {} : { definition: definitionOf(input.definition) }),
        ...(input.referenceDocuments === undefined
          ? {}
          : { referenceDocuments: input.referenceDocuments }),
        expectedReferences: input.expectedReferences,
        shownHash: input.shownHash,
      });
      const { from, to, sourceHash, phase, warning } = result;
      if (phase !== 'cutover') {
        throw new Error('The saved agent identifier change did not complete.');
      }
      return { from, to, sourceHash, phase, ...(warning === undefined ? {} : { warning }) };
    } catch (error) {
      return faultOf(
        bureauFaultOf(error, {
          forms: { UNSUPPORTED_CAPABILITY: 'unsupported-capability' },
          capability: 'saved-agent-rename',
        }),
        input.id,
        input.expectedHash,
      );
    }
  },
});

/** Adds one new UTF-8 text reference document beside an editable saved agent. */
const agentDefinitionsAddReferenceOperation = defineOperation<
  typeof addReferenceInput,
  typeof addReferenceResultSchema,
  BureauAgentDefinitionsOperationHost
>({
  name: 'bureau.agents.definitions.addreference',
  authorize: authorizeWorkspaceOperation('bureau.agents.definitions.addreference'),
  mcpExposable: false,
  summary: 'Add an agent reference document',
  description:
    'Adds a UTF-8 text document up to 64 KiB beside an editable saved agent and records its reserved path in that agent’s definition. PDF files and a document with a name already used by that agent are refused. The caller sends the hash it read; a changed agent file is answered StaleRevision and is not replaced. The save records its author only when they are the recorded author of the whole file. Requires bureau.agents:write unless the caller owns the deployment’s agents.',
  destructive: true,
  tags: ['Agents'],
  inputSchema: addReferenceInput,
  outputSchema: addReferenceResultSchema,
  producibleFaults: ['InvalidParams', 'NotFound', 'StaleRevision', 'Conflict', 'Unprocessable'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const definitions = requireWritableAgent(host, principal, input.id);
    try {
      const result = await definitions.agents.addReference(input.id, input.name, input.content, {
        expectedHash: input.expectedHash,
        savedBy: ownerOfPrincipal(principal),
        approvalChanges: approvalChangesOf(principal),
      });
      await audit(host, principal, 'agent.updated', result, input.expectedHash);
      return result;
    } catch (error) {
      return faultOf(error, input.id, input.expectedHash);
    }
  },
});

export const agentDefinitionsUpdateOperation = defineOperation<
  typeof updateInput,
  typeof writeResultSchema,
  BureauAgentDefinitionsOperationHost
>({
  name: 'bureau.agents.definitions.update',
  authorize: authorizeWorkspaceOperation('bureau.agents.definitions.update'),
  mcpExposable: false,
  summary: 'Replace an agent definition',
  description:
    'Replaces the agent file for `id` with `definition`, if it still hashes to `expectedHash` (the `hash` a read returned). Frontmatter keys Bureau does not know stay in the file, and an omitted `effort`, `skills`, `a2a`, `limits`, `retry`, `compaction`, `references`, `guardrails`, `escalations`, `interceptors` or `approvals` keeps the file’s value, and a `limits` that omits `steps`, `cost` or `tools` keeps that limit (`null` removes any but `a2a`). An omitted `codex` keeps the file’s, and a `codex` that omits `billing` keeps the file’s payer; a changed `billing` that is not the payer Codex uses now is refused `Unprocessable` with the reason `needs-setup`, while a kept one is saved. An `effort` the `model` does not support, including a kept one after a change of `model`, is refused `Unprocessable` with the reason `effort-not-supported`. A `skills` entry the file does not already list must be a skill the deployment can grant: one from a source it does not trust, or one its catalog lacks, is refused `Unprocessable` with the reason `skill-not-grantable`. A `model` or `models` entry the `modelPolicy` deployment or Bureau layer forbids is refused `Unprocessable` with the reason `model-policy-denied`, though the file already names it: an update that keeps a model the policy has since come to forbid is refused, and one that changes it saves. A changed `model` or `worker` that names a paired Worker is checked as for `create` (`worker-not-paired`, `worker-choice-not-offered`), an added setting a Worker cannot honor is refused with the reason `worker-setting-not-supported`, and a `definition` that keeps both is saved even when that Worker is gone. On a deployment that several people share, the Worker runs the file and its reference documents only as the person who paired it last saved them, and a save by them that changes nothing counts; where the file was changed outside the operations, a save counts only with the `shownHash` of what was shown; an omitted `worker` is no Worker, so a `worker/` model needs it sent. A `definition` that omits `models` removes the file’s list, as omitting `tools` removes its tools. A file that changed since is a `StaleRevision` fault whose `currentRevision` is the hash now on disk, and nothing is written. A definition that changes nothing writes nothing and returns the same hash. A run in progress keeps the definition it started with. Only a signed-in person can loosen an agent’s approvals: from any other caller, a `definition` that makes a tool, or Codex, ask for less than the file does is `Forbidden` as a whole, where a tool the file gives no `approvals` entry asks at its default and an added tool is compared with its default. The same caller sets a tool whose level is stricter than its default to `blocked` instead of removing it; a tool the deployment does not hold cannot be set, so a signed-in person saves the agent without it. Requires `bureau.agents:write` unless the caller owns the deployment’s agents; anyone else is answered `NotFound`, as is an update of a code-defined key, before any file is read.',
  destructive: true,
  tags: ['Agents'],
  inputSchema: updateInput,
  outputSchema: writeResultSchema,
  producibleFaults: [
    'InvalidParams',
    'Forbidden',
    'NotFound',
    'StaleRevision',
    'Conflict',
    'Unprocessable',
    'UnsupportedCapability',
  ],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const definitions = requireWritableAgent(host, principal, input.id);
    try {
      const current = await definitions.agents.detail(input.id);
      await refuseHiddenModel(host, principal, input.definition.model, current?.definition?.model);
      // An omitted `effort`, `skills`, `a2a`, `limits`, `retry`, `compaction`, `references`, `guardrails`, `escalations`, `interceptors` or `approvals` keeps the file's value: the catalog applies that rule itself.
      const result = await definitions.agents.update(input.id, definitionOf(input.definition), {
        expectedHash: input.expectedHash,
        savedBy: ownerOfPrincipal(principal),
        approvalChanges: approvalChangesOf(principal),
        hides: await host.hiddenModels(principal),
        expectedReferences: input.expectedReferences,
        shownHash: input.shownHash,
      });
      if (result.hash !== input.expectedHash) {
        await audit(host, principal, 'agent.updated', result, input.expectedHash);
      }
      return result;
    } catch (error) {
      return faultOf(error, input.id, input.expectedHash);
    }
  },
});

const deleteInput = z.object({ id: agentIdentifier, expectedHash: hash, dryRun: dryRunField });
const deleteAnswer = orDryRun(writeResultSchema.omit({ warning: true }));

export const agentDefinitionsDeleteOperation = defineOperation<
  typeof deleteInput,
  typeof deleteAnswer,
  BureauAgentDefinitionsOperationHost & BureauDryRunHost
>({
  name: 'bureau.agents.definitions.delete',
  authorize: authorizeWorkspaceOperation('bureau.agents.definitions.delete'),
  mcpExposable: false,
  supportsDryRun: true,
  summary: 'Delete an agent definition',
  description:
    'Deletes the agent’s file, if it still hashes to `expectedHash`, which removes the agent. A run keeps the definition it started on: the snapshots of runs that are still retained stay, and `bureau.agents.definitions.revisions` still lists them. A run waiting for an answer can still be resumed after the delete. Deleting a code-defined agent’s key is answered `NotFound` before any file is read, whether or not a same-named file exists. Requires `bureau.agents:write` unless the caller owns the deployment’s agents. With `dryRun: true` nothing is deleted and no audit entry is written: the answer is `{ dryRun: true, target, effects }`, whose `schedules`, `goals` and `open-chats` effects count the schedules, unfinished goals and unarchived chats that name the agent, and an agent that is missing, a code-defined agent’s key or a file at another hash than `expectedHash` answers the fault the real call answers.',
  destructive: true,
  tags: ['Agents'],
  inputSchema: deleteInput,
  outputSchema: deleteAnswer,
  producibleFaults: [
    'InvalidParams',
    'NotFound',
    'StaleRevision',
    'Unprocessable',
    'UnsupportedCapability',
  ],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const definitions = requireWritableAgent(host, principal, input.id);
    try {
      if (input.dryRun === true) {
        // The same checks as the delete, with nothing removed.
        await definitions.agents.delete(input.id, {
          expectedHash: input.expectedHash,
          dryRun: true,
        });
        return dryRunResult(
          { kind: 'agent', id: input.id },
          await host.dryRun.agentEffects(input.id),
        );
      }
      const result = await definitions.agents.delete(input.id, {
        expectedHash: input.expectedHash,
      });
      await audit(host, principal, 'agent.deleted', result, input.expectedHash);
      return result;
    } catch (error) {
      return faultOf(error, input.id, input.expectedHash);
    }
  },
});

const duplicateInput = z.object({
  id: agentIdentifier.describe('The `plugin:name` identifier of the plugin’s agent to copy.'),
});

export const agentDefinitionsDuplicateOperation = defineOperation<
  typeof duplicateInput,
  typeof duplicateResultSchema,
  BureauAgentDefinitionsOperationHost
>({
  name: 'bureau.agents.definitions.duplicate',
  authorize: authorizeWorkspaceOperation('bureau.agents.definitions.duplicate'),
  mcpExposable: false,
  summary: 'Copy a plugin’s agent into the owner’s agents',
  description:
    'Copies the read-only agent `id` (`plugin:name`) that a running plugin ships into the owner’s agents as `name`, an agent file the owner can edit, with every tool it names written without a pinned version so the copy follows whichever version is loaded. A plugin’s code agent, whether its plugin runs or is disabled (state `unavailable`), is copied from what it states about itself: its name, description, instructions, tools (its plugin’s own as `plugin:tool`), skills and model; one that names no model, such as a scripted agent, gets its first switchable model or else the first model of the deployment’s catalog the model policy allows, and with none the copy is `Unprocessable` (`unknown-model`), as is one that names a tool no plugin contributes (`unknown-tool`). A tool of a disabled plugin is kept as `plugin:tool`: the copy is written and listed `invalid` with the problem `needs-setup` until the plugin is enabled. Answers the new agent’s `id` and `hash`, and `dropped`: what a code agent has that a file cannot state, so the copy loses it, each present only when the agent has it (`generate` where it names no model, `stopWhen`, `approvals`, `outputSchema`, `guardrails`), and empty for a copy of a file agent. An `id` that is not a plugin’s agent is `InvalidParams`; a plugin agent that is not loaded is `NotFound`; an owner’s agent that already has the name is a `Conflict` and nothing is written; an agent whose `references` name documents beside the plugin’s files cannot be copied and is `Unprocessable`, as is one whose model the `modelPolicy` deployment or Bureau layer forbids (`model-policy-denied`) or whose model does not support its `effort` (`effort-not-supported`), or that runs on a paired Worker the caller did not pair (`worker-not-paired`) or that does not offer its model (`worker-choice-not-offered`). Only a signed-in person can loosen an agent’s approvals: in any other caller’s copy each tool asks as it does in the source or by default, whichever is stricter, and the copy is `Forbidden` of a code agent whose own toolbox holds its approval rules, or when it asks for less than the last version of an agent that had its name. Requires `bureau.agents:write` unless the caller owns the deployment’s agents.',
  destructive: true,
  tags: ['Agents'],
  inputSchema: duplicateInput,
  outputSchema: duplicateResultSchema,
  producibleFaults: [
    'InvalidParams',
    'Forbidden',
    'NotFound',
    'Conflict',
    'Unprocessable',
    'UnsupportedCapability',
  ],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const definitions = requireScope(
      host,
      principal,
      'bureau.agents:write',
      'Duplicating an agent',
    );
    try {
      const result = await definitions.agents.duplicate(input.id, {
        savedBy: ownerOfPrincipal(principal),
        approvalChanges: approvalChangesOf(principal),
        hides: await host.hiddenModels(principal),
      });
      await audit(host, principal, 'agent.created', result);
      return result;
    } catch (error) {
      return faultOf(error, input.id);
    }
  },
});

const getInput = z.object({ id: agentIdentifier });

export const agentDefinitionsGetOperation = defineOperation<
  typeof getInput,
  typeof agentDetailSchema,
  BureauAgentDefinitionsOperationHost
>({
  name: 'bureau.agents.definitions.get',
  authorize: authorizeWorkspaceOperation('bureau.agents.definitions.get'),
  mcpExposable: false,
  summary: 'Read one agent definition',
  description:
    'Returns one agent: whether it is `ready`, `invalid` (with the `problem` that makes it so), or `unavailable` (a code agent of a disabled plugin, with the `unavailable` reason, such as `Plugin Demo is disabled`, and the `plugin`; it can be read and duplicated, and no run can start on it), whether it opts into A2A (`a2a`: the handler’s `a2a` allowlist for a code-defined agent, its own file for a persisted one; an invalid file never opts in, even when its `a2a` key says so), its `definitionRevision` (`null` for an invalid file), and, for a file, its `hash`, exact `text`, and parsed `definition` (its `from`, COR-2234, is the agent a copy was made from and its version then, a file agent’s `hash` or a code agent’s version, `null` for a file that is not a copy). A file agent with reference documents also has `referenceSizes`, each document’s `path` and its `size` in bytes (its text as UTF-8), in the order its `references` lists them, and `referenceDocuments`, the same documents with the `digest` of each, whether it `changed` since the caller last saved the agent, or they never saved it with that document (always `false` on a deployment where a paired Worker runs what anybody saved), and its `text`, which is `null` for a caller without `bureau.agents:write`; both are `null` for a code agent, a file with no references, and a file whose documents could not all be read. `textChange` is what a person reads before they save a file whose text was changed outside the operations since it was last saved, on a deployment where a paired Worker runs only what the person who paired it saved: `lastSaved` is the newest version a person saved (its `revision`, `savedAt` and definition as `text`, which is `null` when the change is in something no operation writes, such as `examples`), or `null` when nobody has, and `text` is the definition the file holds, written the same way, or the file’s exact text when there is nothing to compare; it is `null` when there is nothing to read, and for a caller without `bureau.agents:write`. An editor writes a change back with `expectedHash` set to `hash`, `expectedReferences` set to the `path` and `digest` of each entry of `referenceDocuments`, and `shownHash` set to `hash` once it has shown the `textChange`. A code-defined agent has `source: "code"`, no hash, no `text`, and no `definition`; its `codeDefinition` is what the agent states about itself, read-only, with a code agent’s saved overrides in force applied (`bureau.agents.overrides.get` reads them apart): its `instructions`, its `model` (`<provider>/<model>`, `null` for a scripted or routed agent) and the `models` a session may switch to, its `tools` and executable `skills` by name, and its `card`. A file agent has `codeDefinition: null`. `dropped` states, before any write, what a copy of the agent would lose, from the same function `bureau.agents.definitions.duplicate` answers its own `dropped` from (`generate` where a code agent names no model, `stopWhen`, `approvals`, `outputSchema`, `guardrails`, each only when the agent has it); it is empty for a file agent and a built-in agent. `fromNow`, for a copy whose file records a source (`definition.from`), is the version that source is at now (a code agent’s own `version` else its plugin’s, or a file agent’s `hash`), which `definition.from.version` is compared with; it is `null` when the file is not a copy or its source is not loaded. Requires `bureau.agents:read` unless the caller owns the deployment’s agents; anyone else is answered `NotFound`.',
  destructive: false,
  tags: ['Agents'],
  inputSchema: getInput,
  outputSchema: agentDetailSchema,
  producibleFaults: ['InvalidParams', 'NotFound', 'UnsupportedCapability'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const definitions = requireAccess(host, principal, 'bureau.agents:read', input.id);
    const detail = await definitions.agents.detail(input.id, ownerOfPrincipal(principal));
    if (detail === undefined) throw resourceNotFound('agent', input.id);
    return detailView(
      host,
      detail,
      await host.hiddenModels(principal),
      mayAccess(host, principal, 'bureau.agents:write'),
    );
  },
});

const listInput = z.object({ ...pageFields });
const listOutput = z.object({
  agents: z.array(agentListingSchema),
  nextOffset: z.number().int().nullable(),
});

export const agentDefinitionsListOperation = defineOperation<
  typeof listInput,
  typeof listOutput,
  BureauAgentDefinitionsOperationHost
>({
  name: 'bureau.agents.definitions.list',
  authorize: authorizeWorkspaceOperation('bureau.agents.definitions.list'),
  mcpExposable: false,
  summary: 'List agent definitions',
  description:
    'Lists every agent: the code-defined ones in definition order, then the code agents of disabled plugins as `unavailable` (each with its `plugin` and the `unavailable` reason, such as `Plugin Demo is disabled`), then the agent files by identifier, `ready` and `invalid` alike. A plugin agent whose `visibility` is `hidden` keeps that marker even while unavailable, so Chat does not offer it. Each file shows its `hash`, `state`, and `definitionRevision`. Pages with `limit` (1 to 100, default 50) and `offset`; `nextOffset` is `null` on the last page. A caller who does not own the deployment’s agents and lacks `bureau.agents:read` gets an empty page.',
  destructive: false,
  tags: ['Agents'],
  inputSchema: listInput,
  outputSchema: listOutput,
  producibleFaults: ['InvalidParams'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    if (!mayAccess(host, principal, 'bureau.agents:read')) {
      return { agents: [], nextOffset: null };
    }
    const limit = input.limit ?? DEFAULT_PAGE_LIMIT;
    const offset = input.offset ?? 0;
    const all = host.agentDefinitions.agents.list();
    return {
      agents: all.slice(offset, offset + limit).map((listing) => listingView(host, listing)),
      nextOffset: all.length > offset + limit ? offset + limit : null,
    };
  },
});

const revisionsOutput = z.object({
  revisions: z.array(
    z.object({
      hash: z.string(),
      firstRunAt: z.string(),
      lastRunAt: z.string(),
      definition: definitionOutputSchema,
    }),
  ),
});

export const agentDefinitionsRevisionsOperation = defineOperation<
  typeof getInput,
  typeof revisionsOutput,
  BureauAgentDefinitionsOperationHost
>({
  name: 'bureau.agents.definitions.revisions',
  authorize: authorizeWorkspaceOperation('bureau.agents.definitions.revisions'),
  mcpExposable: false,
  summary: 'List the revisions of an agent that have run (not the saved versions)',
  description:
    'Lists the snapshots of the agent’s definition that have run, most recently run first, each with the definition it ran. A snapshot is kept while any run that references it is retained, so a deleted agent still lists the revisions of its retained runs, and a revision that was saved but never ran is not listed. A code-defined agent has none. This is the history of the runs; `bureau.agents.versions.list` is the history of the saves, which includes a version that never ran. Requires `bureau.agents:read` unless the caller owns the deployment’s agents; anyone else, and an identifier with neither an agent nor a retained revision, is answered `NotFound`.',
  destructive: false,
  tags: ['Agents'],
  inputSchema: getInput,
  outputSchema: revisionsOutput,
  producibleFaults: ['InvalidParams', 'NotFound', 'UnsupportedCapability'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const definitions = requireAccess(host, principal, 'bureau.agents:read', input.id);
    const revisions = await definitions.agents.revisions(
      input.id,
      authorizeWorkspaceClass('deployment-operator', principal).allowed
        ? undefined
        : async (runId) => {
            const owner = ownerOfPrincipal(principal);
            return owner !== undefined && (await host.ownership.runOwner(runId)) === owner;
          },
    );
    if (revisions.length === 0) {
      const known = definitions.agents.list().some((listing) => listing.id === input.id);
      if (!known) throw resourceNotFound('agent', input.id);
    }
    return {
      revisions: revisions.map((revision) => ({
        hash: revision.hash,
        firstRunAt: revision.firstRunAt,
        lastRunAt: revision.lastRunAt,
        definition: definitionView(revision.definition),
      })),
    };
  },
});

const versionSchema = z.object({
  revision: z.number().int().positive(),
  hash: z.string(),
  savedAt: z.string(),
  /** Who saved it through these operations, or `null` for an edit made to the file directly. */
  savedBy: z.string().nullable(),
  owner: z.string(),
  /** The whole definition a file agent's version holds; `null` for a built-in agent's (COR-2009). */
  definition: definitionOutputSchema.nullable(),
  /** The overrides a built-in agent's version holds (COR-2009); `null` for a file agent's. */
  overrides: agentOverridesOutputSchema.nullable(),
  /**
   * The path and SHA-256 of each reference document as it was read when the version was saved;
   * `null` for an agent with no references. A version never holds a document's text.
   */
  referenceDigests: z.array(z.object({ path: z.string(), digest: z.string() })).nullable(),
  /** The definition keys that differ from the previous version's, such as `["instructions"]`. */
  changedKeys: z.array(z.string()),
  /**
   * COR-2429: what the version changed, in words, read from its content and the version before it:
   * `Created` for a first version, `Saved with no change`, or each changed key's change joined by
   * semicolons, such as `Instructions: added “Refunds over $25 need approval.”; Tools: added
   * issue-refund` or `Model: anthropic/haiku to anthropic/sonnet`. A key whose earlier version is
   * no longer kept says only that it changed.
   */
  summary: z.string(),
});

const versionsListOutput = z.object({ versions: z.array(versionSchema) });

export const agentVersionsListOperation = defineOperation<
  typeof getInput,
  typeof versionsListOutput,
  BureauAgentDefinitionsOperationHost
>({
  name: 'bureau.agents.versions.list',
  authorize: authorizeWorkspaceOperation('bureau.agents.versions.list'),
  mcpExposable: false,
  summary: 'List the saved versions of an agent',
  description:
    'Lists the versions of the agent’s definition, newest first, each with its `revision`, the `hash` it was saved at (the file’s hash, or for an agent with references the identity hash described below, which is not the `expectedHash` a write takes), when it was saved (`savedAt`), who saved it (`savedBy`, or `null` for an edit made to the file directly), the whole `definition`, the `referenceDigests` of the reference documents it read (`null` without references; for an agent that has them `hash` is the identity hash that folds the digests in, and an edit to a document alone gives `changedKeys` `["references"]`), and the `changedKeys` that differ from the version before it (a change to the instructions alone gives `["instructions"]`), with `summary`, what the version changed in words read from its content and the version before it (`Created` for a first version, `Saved with no change`, or each changed key joined by semicolons, such as `Instructions: added “Refunds over $25 need approval.”; Tools: added issue-refund`; a key whose earlier version is no longer kept says only that it changed). Every save and every direct edit is one version, whether or not the agent ran, and a version outlives the runs that used it. Bureau keeps the newest 50 and any older version a retained run still references. A file agent’s version has its `definition` and `overrides: null`. A code agent the catalog runs (a built-in agent the host defines, or the agent of a running plugin) has a version for each save of its overrides (`bureau.agents.overrides.update`, COR-2009, COR-2228), numbered from 1, with `definition: null`, its `overrides` (each key `null` when not overridden), `hash` the hash of those overrides, `referenceDigests: null`, and the override keys that changed in `changedKeys`; one nobody changed has none, and the newest 50 are kept. The agent of a plugin that is not running has none. `bureau.agents.definitions.revisions` is the history of the runs, not of the saves. Requires `bureau.agents:read` unless the caller owns the deployment’s agents; anyone else, and an identifier with neither an agent nor a stored version, is answered `NotFound`; a deleted agent still lists the versions it kept.',
  destructive: false,
  tags: ['Agents'],
  inputSchema: getInput,
  outputSchema: versionsListOutput,
  producibleFaults: ['InvalidParams', 'NotFound', 'UnsupportedCapability'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const definitions = requireAccess(host, principal, 'bureau.agents:read', input.id);
    if (definitions.agents.overrides.isCodeAgent(input.id)) {
      const saved = await definitions.agents.overrides.versions(input.id);
      // Newest first: the version before one is the next entry, while it is still kept.
      return {
        versions: saved.map((record, index) =>
          overrideVersionView(
            record,
            saved[index + 1]?.version === record.version - 1 ? saved[index + 1] : undefined,
          ),
        ),
      };
    }
    const known = definitions.agents.list().some((listing) => listing.id === input.id);
    const versions = await definitions.agents.versions.list(input.id);
    if (versions.length === 0 && !known) throw resourceNotFound('agent', input.id);
    return {
      versions: versions.map((version, index) => {
        const older = versions[index + 1];
        const before = older?.revision === version.revision - 1 ? older : undefined;
        return {
          revision: version.revision,
          hash: version.hash,
          savedAt: version.savedAt,
          savedBy: version.savedBy,
          owner: version.owner,
          definition: definitionView(version.definition),
          overrides: null,
          referenceDigests: version.referenceDigests?.map((digest) => ({ ...digest })) ?? null,
          changedKeys: [...version.changedKeys],
          // COR-2429: what it changed, in words, read from it and the version before it.
          summary: summarizeVersion({
            changedKeys: version.changedKeys,
            current: version.definition,
            previous: before?.definition,
            first: version.revision === 1,
            documents: { current: version.referenceDigests, previous: before?.referenceDigests },
          }),
        };
      }),
    };
  },
});

const restoreInput = z.object({
  id: agentIdentifier,
  revision: z.number().int().positive().describe('The `revision` of the version to restore.'),
  expectedHash: hash,
  expectedReferences: expectedReferencesInput,
  shownHash: shownHashInput,
});
const restoreOutput = writeResultSchema.extend({
  /** The definition revision the file is at now; `null` if the catalog does not list it. */
  revision: z.number().int().positive().nullable(),
});

export const agentVersionsRestoreOperation = defineOperation<
  typeof restoreInput,
  typeof restoreOutput,
  BureauAgentDefinitionsOperationHost
>({
  name: 'bureau.agents.versions.restore',
  authorize: authorizeWorkspaceOperation('bureau.agents.versions.restore'),
  mcpExposable: false,
  summary: 'Restore a saved version of an agent',
  description:
    'Writes the definition of version `revision` back to the agent’s file as a new revision, if the file still hashes to `expectedHash`, and returns the new `hash` and `revision`. The restore is itself a save, so it appends a new version equal in content to the one restored and leaves the older versions as they were. `expectedHash` is the hash of the file’s bytes as `bureau.agents.definitions.get` returns it (`hash`), never the `hash` of a version from `versions.list`, which for an agent with references is an identity hash that also folds in the reference documents; sending it is a `StaleRevision` fault. The definition’s `references` list is restored, but the documents are not: they are whatever those paths name when the file is read again (the version’s `referenceDigests` say what they were), and `examples` are not restored either; the file keeps what it has. A file that moved since is a `StaleRevision` fault whose `currentRevision` is the hash now on disk; a definition that no longer resolves (its model or a tool is gone from the deployment, a reference document is missing or too large (`missing-reference`, `reference-too-large`), a guardrail or interceptor it lists is no longer contributed (`reference-unresolved`), a guardrail’s schema no longer accepts the configuration it gives (`invalid-guardrail-configuration`), it enables compaction with no summarizer, the `modelPolicy` deployment or Bureau layer now forbids its model (`model-policy-denied`), its model does not support its `effort` (`effort-not-supported`), or it names another paired Worker than the file does and the caller did not pair that one (`worker-not-paired`) or it does not offer the model (`worker-choice-not-offered`)) is `Unprocessable`; an unknown version is `NotFound`; each writes nothing. A document in `expectedReferences` that changed since is a `Conflict` with the reason `agent-reference-changed`; one the version lists and `expectedReferences` lacks is accepted, and the restore then records no author. A version whose text was written outside the operations is restored and records no author either. Restoring the definition the file already has writes nothing and returns the same hash. For a code agent the catalog runs (a built-in agent, or the agent of a running plugin, COR-2009, COR-2228) the version’s overrides are saved again as a new version under the checks of `bureau.agents.overrides.update`, `expectedHash` is the hash `bureau.agents.overrides.get` returns, and `revision` in the answer is the new version; the restore is audited as `agent.updated`. Only a signed-in person can loosen an agent’s approvals: from any other caller, a version that asks for less than the agent does is `Forbidden` and nothing is written. Requires `bureau.agents:write` unless the caller owns the deployment’s agents; anyone else is answered `NotFound`.',
  destructive: true,
  tags: ['Agents'],
  inputSchema: restoreInput,
  outputSchema: restoreOutput,
  producibleFaults: [
    'InvalidParams',
    'Forbidden',
    'NotFound',
    'StaleRevision',
    'Conflict',
    'Unprocessable',
    'UnsupportedCapability',
  ],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const readable = requireAccess(host, principal, 'bureau.agents:write', input.id);
    if (readable.agents.overrides.isCodeAgent(input.id)) {
      try {
        const result = await readable.agents.overrides.restore(input.id, input.revision, {
          expectedHash: input.expectedHash,
          savedBy: ownerOfPrincipal(principal),
          approvalChanges: approvalChangesOf(principal),
        });
        await auditOverrideWrite(host, principal, result, input.expectedHash);
        return { id: result.id, hash: result.hash, revision: result.version };
      } catch (error) {
        return faultOf(error, input.id, input.expectedHash);
      }
    }
    const definitions = requireWritableAgent(host, principal, input.id);
    try {
      const result = await definitions.agents.versions.restore(input.id, input.revision, {
        expectedHash: input.expectedHash,
        savedBy: ownerOfPrincipal(principal),
        approvalChanges: approvalChangesOf(principal),
        hides: await host.hiddenModels(principal),
        expectedReferences: input.expectedReferences,
        shownHash: input.shownHash,
      });
      // Read before the audit write is awaited, so a save that settles during it is not reported
      // as this restore's revision.
      const listing = definitions.agents.list().find((candidate) => candidate.id === input.id);
      if (result.hash !== input.expectedHash) {
        await audit(host, principal, 'agent.updated', result, input.expectedHash);
      }
      return { ...result, revision: listing?.definitionRevision ?? null };
    } catch (error) {
      return faultOf(error, input.id, input.expectedHash);
    }
  },
});

const modalitySupportSchema = z.object({
  input: z.boolean(),
  output: z.boolean(),
  sourceForms: z.array(z.string()),
});

/**
 * A model as `projectDescriptor(descriptor, 'general')` leaves it. Every key of the descriptor
 * that the projection keeps is declared, and the schema strips any other, so a key the projection
 * withholds (`pricing`, `endpointAmbiguous`) cannot reach the wire even by a mistake upstream.
 */
const modelSchema = z.object({
  provider: z.string(),
  endpoint: z.string(),
  model: z.string(),
  aliases: z.array(z.object({ alias: z.string(), resolvesTo: z.string() })),
  modelClass: z.string().optional(),
  lifecycle: z.enum(['preview', 'stable', 'deprecated', 'retired']),
  modalities: z.record(z.string(), modalitySupportSchema),
  mimeFamilies: z.array(z.string()),
  mediaLimits: z.array(z.json()),
  mediaCounts: z.array(z.object({ modality: z.string(), maxPerRequest: z.number() })),
  providerFetchesRemoteUrls: z.boolean(),
  toolResultModalities: z.array(z.string()).optional(),
  generatedAssetBehavior: z.array(z.json()).optional(),
  contextWindowTokens: z.number(),
  maxOutputTokens: z.number(),
  streaming: z.boolean(),
  tools: z.boolean(),
  parallelTools: z.boolean(),
  structuredOutput: z.boolean(),
  parameterCompatibility: z.array(z.string()),
  caching: z.boolean(),
  batchInference: z.boolean(),
  explicitThinkingRequest: z.boolean(),
  serverSideTokenCounting: z.boolean(),
  effort: z.object({
    portable: z.array(z.string()),
    nativeMapping: z.string(),
    degradesTo: z.record(z.string(), z.string().optional()),
  }),
  availability: z.enum(['available', 'unavailable', 'unknown']),
  health: z.enum(['healthy', 'degraded', 'unhealthy', 'unknown']),
  source: z.enum(['static', 'provider-reported', 'operator-override']),
  freshness: z.string(),
});

/**
 * The general projection of a catalog row, copied out of its frozen form. `modelSchema` declares
 * every key the projection keeps; a test compares the two.
 */
function modelView(descriptor: BackendDescriptor): z.infer<typeof modelSchema> {
  return structuredClone(projectDescriptor(descriptor, 'general')) as unknown as z.infer<
    typeof modelSchema
  >;
}

const catalogInput = z.object({});
const catalogOutput = z.object({
  models: z.array(modelSchema),
  tools: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      /** The one line a screen shows for the tool, or `null` when it declares none. */
      shortDescription: z.string().nullable(),
      /** The tool's name for a person ("Issue refund"), or `null` when it has none and a screen shows `name`. */
      title: z.string().nullable(),
      /** What the tool takes, as a JSON Schema; `null` when its schema cannot be written as one. */
      inputSchema: z.record(z.string(), z.unknown()).nullable(),
      /** What the tool may technically do; `null` when it declares none, which is never read as read-only. */
      tier: z.enum(['read-only', 'mutating', 'dangerous']).nullable(),
      /** What happens by default when an agent calls the tool: the `on-changes` rule applied to the tier. */
      defaultApproval: z.enum(['allow', 'ask']),
      /** The level the tool is enforced at when an agent's file states none: the one its source picked (a saved source's tools all carry one: Always for a dangerous tool, Never for a read, On changes for the rest), else Never for a tool that only reads and On changes for the rest. `defaultApproval` is what it means for an ordinary call. */
      defaultAsks: z.enum(['never', 'on-changes', 'always']),
      /** `skill` for a tool a skill brings, else `bureau` for a tool Bureau adds itself, `plugin` for one a plugin contributes, `host` for one the host passed in. */
      source: z.enum(['host', 'bureau', 'plugin', 'skill']),
      /** The plugin that contributes the tool (`source` is `plugin`, or `skill` for a plugin's skill), else `null`. */
      plugin: z.string().nullable(),
      /** The skill that brings the tool when `source` is `skill`, else `null`. */
      skill: z.string().nullable(),
      /** The agents that use the tool now: ready agent files that list it, and code agents that name it. */
      users: z.array(z.string()),
      /** What an agent's own file states for the tool in its `approvals`, by agent identifier; a user with no entry follows `defaultApproval`. Code agents never appear. */
      userApprovals: z.record(z.string(), z.enum(TOOL_APPROVAL_MODES)),
    }),
  ),
});

export const agentsCatalogOperation = defineOperation<
  typeof catalogInput,
  typeof catalogOutput,
  BureauAgentDefinitionsOperationHost
>({
  name: 'bureau.agents.catalog',
  authorize: authorizeWorkspaceOperation('bureau.agents.catalog'),
  mcpExposable: false,
  summary: 'List the models and tools an agent may name',
  description:
    'Returns the deployment’s selectable `models`, the rows of its model catalog an agent can choose, unfiltered by policy (a row that only decides is left out) and each reduced to the `general` audience whoever asks (pricing and `endpointAmbiguous` are never returned), and its `tools`, by the name an agent file lists them under, each with its model-facing `description`, a `shortDescription` (one line for a person, or `null` when the tool declares none), its `title` (the tool’s name for a person, such as “Issue refund”, from `metadata.title` or an MCP tool’s own title; `null` when it has none), its `inputSchema` (JSON Schema, or `null`), its capability `tier` (`read-only`, `mutating` or `dangerous`; `null` when it declares none), its `defaultApproval` (`allow` for a read-only tool, `ask` for a tool that changes something, is dangerous or is unclassified: the `on-changes` rule a file agent’s tool follows when its `approvals` says nothing (COR-1913), applied to the tier, or the level a tool source gives the tool as its Default asks, which an agent’s approval hook enforces too; a file’s own `approvals` entry replaces it for that agent), its `defaultAsks` (`never`, `on-changes` or `always`: the level it is enforced at when a file states none, which is the level a tool source picked or its tier gives (a saved source’s tools all carry one: `always` for a dangerous tool, `never` for a read, `on-changes` for the rest), else `never` for a tool that only reads and `on-changes` for the rest), its `source` (`skill` for a tool a skill brings, whose `metadata.skill` names it, with that skill as `skill`; otherwise `bureau` for the settings and workflow tools Bureau adds, `plugin` for a tool a plugin contributes, with that plugin’s name as `plugin`, `host` for tools the host provides) its `users`, the identifiers of the agents that use it now, and its `userApprovals`, what each of those agent files states for the tool in its `approvals` (`never`, `on-changes`, `always` or `blocked`), keyed by agent identifier, with no entry for a user whose file states none, which follows `defaultApproval`, and none for a code agent. A definition’s `model` is written `<provider>/<model-or-alias>` and its `tools` are names from this list. Requires `bureau.agents:read` unless the caller owns the deployment’s agents; anyone else is refused with `Forbidden`.',
  destructive: false,
  tags: ['Agents'],
  inputSchema: catalogInput,
  outputSchema: catalogOutput,
  producibleFaults: ['InvalidParams', 'Forbidden'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ host, principal }) => {
    const definitions = requireScope(
      host,
      principal,
      'bureau.agents:read',
      'Reading the agent catalog',
    );
    const hides = await host.hiddenModels(principal);
    return {
      // The general projection is applied for every caller, so no caller sees a price.
      models: definitions
        .models()
        .filter((row) => hides?.(row) !== true)
        .map(modelView),
      tools: definitions.agents.tools().map((tool) => ({
        ...tool,
        inputSchema: tool.inputSchema === null ? null : structuredClone(tool.inputSchema),
        users: [...tool.users],
        userApprovals: { ...tool.userApprovals },
      })),
    };
  },
});

const tryInput = z.object({
  definition: definitionInputSchema,
  message: z
    .string()
    .min(1)
    .describe('The first message of the throwaway chat, which the tried agent answers.'),
});

const tryOutput = z.object({
  contextId: z.string().describe('The new context, whose origin is `try`.'),
  agentName: z
    .string()
    .describe('The name the tried agent runs under: valid only for `contextId`, in no catalog.'),
  taskId: z.string().describe('The task that answers the first message.'),
});

/**
 * The fault for a definition that was refused or could not be tried, as `create` answers one:
 * `Unprocessable`, whose message names each field at fault (`model`, `tools.1`).
 */
function tryFaultOf(error: unknown): never {
  throwApprovalLoosening(error);
  if (error instanceof AgentFileError) {
    if (error.code === 'agent-directory-not-configured') {
      throw {
        code: 'UnsupportedCapability',
        message: error.message,
        data: { capability: 'agent-directory' },
      } satisfies OperationFault;
    }
    throw {
      code: 'Unprocessable',
      message: error.message,
      data: { reason: error.code },
    } satisfies OperationFault;
  }
  throw bureauFaultOf(error, { forms: { CONFLICT: 'shutting-down' } });
}

export const agentsTryOperation = defineOperation<
  typeof tryInput,
  typeof tryOutput,
  BureauAgentDefinitionsOperationHost
>({
  name: 'bureau.agents.try',
  authorize: authorizeWorkspaceOperation('bureau.agents.try'),
  mcpExposable: false,
  summary: 'Try an unsaved agent definition',
  description:
    'Builds an agent from `definition` with the schema and checks of an agent file, writes nothing, and starts a new throwaway context with it over `message`. The result is the `contextId` (its `origin` is `try`), the `agentName` the agent runs under (it starts with `try:`, is in no catalog and is valid only for that context) and the `taskId` that answers the first message; follow up with a task on that context and agent. A definition that would not load as a file is `Unprocessable`, as for `create`, its message naming each field at fault (`model`, `tools.1`), and nothing exists; a `model` or `models` entry the `modelPolicy` deployment or Bureau layer forbids is refused the same way (`model-policy-denied`), as is an `effort` its `model` does not support (`effort-not-supported`) and a `worker` that `create` would refuse, for the same reasons. A run of the tried agent is held to the policy at every step. A definition that lists `references`, or a tool that writes memory, schedules work or delegates (`memory_store`, `memory_correct`, `memory_forget`, `scheduleSelf`, `scheduleWakeup`, `bureau:workflows-create`, `bureau:workflows-update`, `bureau:workflows-pause`, `bureau:workflows-resume`, `settings-update`, `transfer_to_*`), is refused the same way. A run of the tried agent remembers nothing, is offered neither `scheduleWakeup` nor `decide`, and cannot start a child. The agent lives in memory for the context: `bureau.contexts.delete` removes the context and the agent together, and a restart ends the agent, leaving a context that can be read and deleted. The context is left out of `bureau.contexts.list` unless `origin` is `try`, and its tasks out of `bureau.tasks.list` unless it is filtered by `contextId` or `agentName`. Only a signed-in person can loosen an agent’s approvals: from any other caller, a `definition` that asks for less than its tools’ defaults is `Forbidden` and nothing exists. Requires `bureau.agents:write` unless the caller owns the deployment’s agents; anyone else is refused with `Forbidden`.',
  destructive: true,
  tags: ['Agents'],
  inputSchema: tryInput,
  outputSchema: tryOutput,
  producibleFaults: [
    'InvalidParams',
    'Forbidden',
    'Unprocessable',
    'UnsupportedCapability',
    'Unavailable',
  ],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const definitions = requireScope(
      host,
      principal,
      'bureau.agents:write',
      'Trying an agent definition',
    );
    const owner = ownerOfPrincipal(principal);
    try {
      // A try names the field its problem is in.
      await refuseHiddenModel(host, principal, input.definition.model).catch((error: unknown) => {
        if (!(error instanceof AgentFileError)) throw error;
        throw new AgentFileError(
          error.code,
          `The definition cannot be used: model: ${error.message}`,
        );
      });
      return await definitions.agents.try(definitionOf(input.definition), input.message, {
        ...(owner === undefined ? {} : { principal: owner }),
        startedBy: starterOf(principal),
        approvalChanges: approvalChangesOf(principal),
        hides: await host.hiddenModels(principal),
      });
    } catch (error) {
      return tryFaultOf(error);
    }
  },
});

/** The agent definition operations, in the order the handler serves them. */
export const bureauAgentDefinitionsOperations = [
  agentDefinitionsCreateOperation,
  agentDefinitionsUpdateOperation,
  agentDefinitionsAddReferenceOperation,
  agentDefinitionsRenameOperation,
  agentDefinitionsDeleteOperation,
  agentDefinitionsDuplicateOperation,
  agentDefinitionsGetOperation,
  agentDefinitionsListOperation,
  agentDefinitionsRevisionsOperation,
  agentsCatalogOperation,
  agentVersionsListOperation,
  agentVersionsRestoreOperation,
  agentsTryOperation,
] as const;
