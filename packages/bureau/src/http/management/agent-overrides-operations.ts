import { authorizeWorkspaceOperation } from '../workspace-authorization.ts';

/**
 * `bureau.agents.overrides.get` and `bureau.agents.overrides.update` (COR-2009, COR-2228): what a
 * person changed on a code agent the catalog runs, a built-in agent the host defines or the agent
 * of a running plugin (`plugin:name`). Such an agent has no file, so its
 * Access and Settings tabs save overrides over what it states about itself, and every save is a
 * numbered version that `bureau.agents.versions.list` lists and `bureau.agents.versions.restore`
 * restores, as for a file agent. Access follows the agent definition operations: reading needs
 * `bureau.agents:read` and saving `bureau.agents:write`, unless the caller owns the deployment's
 * agents; anyone else is answered `NotFound`.
 *
 * @module agent-overrides-operations
 */

import { defineOperation } from '@lostgradient/backchannel';
import { z } from 'zod';

import { AGENT_IDENTIFIER_MAX_LENGTH } from '../../agent-file.ts';
import { rowsSeenBy } from '../../agent-models.ts';
import { approvalChangesOf } from '../../approval-loosening.ts';
import { checkModels } from '../../code-agent-overrides.ts';
import { ownerOfPrincipal } from '../owner-predicate.ts';
import {
  type BureauAgentDefinitionsOperationHost,
  faultOf,
  requireAccess,
} from './agent-definitions-operations.ts';
import {
  agentOverridesInputSchema,
  agentOverridesOutputSchema,
  auditOverrideWrite,
  overridesOf,
  overridesView,
} from './agent-overrides-wire.ts';
import {
  resourceNotFound,
  unaryTransports as transports,
  unknownKeyPolicy,
} from './management-schemas.ts';

const agentIdentifier = z
  .string()
  .min(1)
  .max(AGENT_IDENTIFIER_MAX_LENGTH)
  .describe(
    'The identifier of the code agent: a built-in agent, or a running plugin’s (`plugin:name`).',
  );

const getInput = z.object({ id: agentIdentifier });
const getOutput = z.object({
  id: z.string(),
  /** The hash of the overrides in force, which a save names as its `expectedHash`. */
  hash: z.string(),
  /** The newest version, or `null` for an agent nobody changed. */
  version: z.number().int().positive().nullable(),
  overrides: agentOverridesOutputSchema,
  /**
   * The tools the agent states itself, by name, before any override: what it may use when
   * `overrides.tools` is `null`, and the set the Access tab shows a removed tool from so it can be
   * added back. The agent detail's `codeDefinition.tools` is the effective list instead.
   */
  ownTools: z.array(z.string()),
});

export const agentOverridesGetOperation = defineOperation<
  typeof getInput,
  typeof getOutput,
  BureauAgentDefinitionsOperationHost
>({
  name: 'bureau.agents.overrides.get',
  authorize: authorizeWorkspaceOperation('bureau.agents.overrides.get'),
  mcpExposable: false,
  summary: 'Read the saved overrides of a code agent',
  description:
    'Returns what a person changed on the code agent `id` (a built-in agent the host defines, or the agent of a running plugin, `plugin:name`): its `overrides`, each key `null` when it is not overridden and the agent’s own value applies (`instructions`, the `tools` it may use, `approvals`, `guardrails`, `escalations` (the plugin guardrails that run only once the session is tainted, each `plugin:name`), `interceptors` (the plugin interceptors it runs, each `plugin:name`), `limits` (its `steps`, `cost` in US dollars and `tools`, each left out when it is not overridden), `model`, `models`, `effort`), the `version` they were saved as (`null` for an agent nobody changed, which has no versions), its `ownTools` (the tools the agent states itself, by name, before any override, which `codeDefinition.tools` on `bureau.agents.definitions.get` does not show once `tools` is overridden, so a removed tool can be added back), and their `hash`, which `bureau.agents.overrides.update` and `bureau.agents.versions.restore` take as `expectedHash`. An identifier that is no code agent the catalog runs (an agent file, a disabled plugin’s agent, or no agent) is `NotFound`. Requires `bureau.agents:read` unless the caller owns the deployment’s agents; anyone else is answered `NotFound`.',
  destructive: false,
  tags: ['Agents'],
  inputSchema: getInput,
  outputSchema: getOutput,
  producibleFaults: ['InvalidParams', 'NotFound'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const definitions = requireAccess(host, principal, 'bureau.agents:read', input.id);
    const state = await definitions.agents.overrides.get(input.id);
    if (state === undefined) throw resourceNotFound('agent', input.id);
    return {
      id: input.id,
      hash: state.hash,
      version: state.version,
      overrides: overridesView(state.overrides),
      ownTools: [...definitions.agents.overrides.ownTools(input.id)],
    };
  },
});

const updateInput = z.object({
  id: agentIdentifier,
  expectedHash: z
    .string()
    .min(1)
    .describe(
      'The `hash` of the overrides the caller read; overrides that changed since are a `StaleRevision` fault and nothing is written.',
    ),
  expectedVersion: z
    .number()
    .int()
    .positive()
    .nullable()
    .optional()
    .describe(
      'The `version` of the overrides the caller read, `null` for an agent nobody changed. Another version in force is a `StaleRevision` fault and nothing is written, also when its `hash` is the same: every save in between is refused, on any host. Omitted, only the hash is compared.',
    ),
  overrides: agentOverridesInputSchema.describe(
    'The whole set of overrides to save; a key left out or `null` is not overridden, and the agent’s own value applies.',
  ),
});
const updateOutput = z.object({
  id: z.string(),
  hash: z.string(),
  /** The version now in force; `null` only when nothing was ever saved. */
  version: z.number().int().positive().nullable(),
});

export const agentOverridesUpdateOperation = defineOperation<
  typeof updateInput,
  typeof updateOutput,
  BureauAgentDefinitionsOperationHost
>({
  name: 'bureau.agents.overrides.update',
  authorize: authorizeWorkspaceOperation('bureau.agents.overrides.update'),
  mcpExposable: false,
  summary: 'Save the overrides of a code agent as a new version',
  description:
    'Saves `overrides` as the next version of the code agent `id` (a built-in agent, or the agent of a running plugin, `plugin:name`), if the overrides in force still hash to `expectedHash`, and returns the new `hash` and `version`. The set replaces the one in force: a key left out or `null` is no longer overridden. Overrides equal to those in force write nothing and return the same hash and version. Every save that made a version is appended to the audit trail as `agent.updated`, naming the version made and the one before it. An agent file or a plugin’s content agent takes no overrides and is `Unprocessable` (`agent-file-read-only`), as is the agent of a plugin that is not running (`agent-unavailable`) and a code agent that resolves no run options, so that an override has nothing to change (`agent-not-overridable`); an identifier that is no agent is `NotFound`; overrides that changed since are `StaleRevision` with `currentRevision`, and with `expectedVersion` every save in between is refused, on any host; a tool the deployment does not hold (`unknown-tool`), an Asks entry on a tool the agent may not use (`unknown-approval-tool`), and a model the catalog lacks (`unknown-model`) or the model policy forbids (`model-policy-denied`), a guardrail configuration its schema refuses (`invalid-guardrail-configuration`), and an interceptor or an escalation no plugin contributes (`reference-unresolved`) are `Unprocessable`; a guardrail id listed twice never reaches the save, because the input schema refuses it as `InvalidParams` first (a 400), and an interceptor or an escalation listed twice is `Unprocessable` (`invalid-frontmatter`); each writes nothing. Only a signed-in person can loosen an agent’s approvals: from any other caller, overrides that make a tool ask for less, or that replace approvals with the agent’s own toolbox, are `Forbidden` as a whole and nothing is written, and a tool they take away keeps its entry in `approvals` when that is stricter than the tool’s default. Requires `bureau.agents:write` unless the caller owns the deployment’s agents; anyone else is answered `NotFound`.',
  destructive: true,
  tags: ['Agents'],
  inputSchema: updateInput,
  outputSchema: updateOutput,
  producibleFaults: ['InvalidParams', 'Forbidden', 'NotFound', 'StaleRevision', 'Unprocessable'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const definitions = requireAccess(host, principal, 'bureau.agents:write', input.id);
    try {
      const overrides = overridesOf(input.overrides);
      const hides = await host.hiddenModels(principal);
      // A model the caller may not read is refused as one the catalog lacks.
      if (hides !== undefined) {
        checkModels(overrides, rowsSeenBy(hides, definitions.models()), undefined);
      }
      const result = await definitions.agents.overrides.save(input.id, overrides, {
        expectedHash: input.expectedHash,
        expectedRevision: input.expectedVersion,
        savedBy: ownerOfPrincipal(principal),
        approvalChanges: approvalChangesOf(principal),
      });
      await auditOverrideWrite(host, principal, result, input.expectedHash);
      return result;
    } catch (error) {
      return faultOf(error, input.id, input.expectedHash);
    }
  },
});

/** The built-in agent override operations, in the order the handler serves them. */
export const bureauAgentOverridesOperations = [
  agentOverridesGetOperation,
  agentOverridesUpdateOperation,
] as const;
