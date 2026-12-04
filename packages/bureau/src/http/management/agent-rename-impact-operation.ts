/**
 * The authorized preflight for a saved-agent identifier change. It reports
 * the durable references Bureau will rewrite, without guessing in the editor.
 */

import { defineOperation } from '@lostgradient/backchannel';
import { z } from 'zod';

import { authorizeWorkspaceOperation } from '../workspace-authorization.ts';
import {
  type BureauAgentDefinitionsOperationHost,
  requireWritableAgent,
} from './agent-definitions-operations.ts';
import {
  resourceNotFound,
  unaryTransports as transports,
  unknownKeyPolicy,
} from './management-schemas.ts';

export type BureauAgentRenameImpactOperationHost = BureauAgentDefinitionsOperationHost & {
  readonly agentReferences: {
    readonly supportsSavedAgentRename: boolean;
    find(agentName: string): Promise<{
      readonly schedules: readonly { readonly id: string; readonly name: string | null }[];
      readonly workflows: readonly { readonly id: string; readonly title: string | null }[];
      readonly hooks: readonly { readonly id: string; readonly name: string | null }[];
    }>;
  };
};

const identifier = z.string().min(1).max(64);
const inputSchema = z.object({
  id: identifier.describe('The saved agent identifier to inspect.'),
  to: identifier.describe('The proposed replacement identifier.'),
});
const referencesSchema = z.object({
  schedules: z.array(z.object({ id: z.string(), name: z.string().nullable() })),
  workflows: z.array(z.object({ id: z.string(), title: z.string().nullable() })),
  hooks: z.array(z.object({ id: z.string(), name: z.string().nullable() })),
});
const outputSchema = z.object({
  rewrites: referencesSchema,
  blocked: z.array(z.object({ code: z.string(), message: z.string() })),
});

/** An authorized read of the effects and immediate blockers of changing a saved identifier. */
export const agentRenameImpactOperation = defineOperation<
  typeof inputSchema,
  typeof outputSchema,
  BureauAgentRenameImpactOperationHost
>({
  name: 'bureau.agents.definitions.renameimpact',
  authorize: authorizeWorkspaceOperation('bureau.agents.definitions.renameimpact'),
  mcpExposable: false,
  summary: 'Preview a saved agent identifier change',
  description:
    'Returns the schedules, workflows and hooks Bureau will rewrite when saved agent `id` changes to `to`, plus any immediate blockers. It changes nothing. Requires the same bureau.agents:write access as changing the identifier; a code-defined or missing source agent is NotFound.',
  destructive: false,
  tags: ['Agents'],
  inputSchema,
  outputSchema,
  producibleFaults: ['InvalidParams', 'NotFound'],
  access: { kind: 'authenticated' },
  discoverable: true,
  transports,
  unknownKeyPolicy,
  invoke: async ({ input, host, principal }) => {
    const definitions = requireWritableAgent(host, principal, input.id);
    if ((await definitions.agents.detail(input.id)) === undefined) {
      throw resourceNotFound('agent', input.id);
    }
    if (!host.agentReferences.supportsSavedAgentRename) {
      return {
        rewrites: { schedules: [], workflows: [], hooks: [] },
        blocked: [
          {
            code: 'rename-unavailable',
            message: 'This host cannot change saved agent IDs. It needs exclusive local storage.',
          },
        ],
      };
    }
    const references = await host.agentReferences.find(input.id);
    const targetExists = definitions.agents.list().some((agent) => agent.id === input.to);
    return {
      rewrites: {
        schedules: references.schedules.map((schedule) => ({ ...schedule })),
        workflows: references.workflows.map((workflow) => ({ ...workflow })),
        hooks: references.hooks.map((hook) => ({ ...hook })),
      },
      blocked: targetExists
        ? [
            {
              code: 'identifier-taken',
              message: `The identifier "${input.to}" is already in use.`,
            },
          ]
        : [],
    };
  },
});
