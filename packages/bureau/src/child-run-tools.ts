/** Built-in tools for dispatching and inspecting durable child runs. */

import { createTool, type Tool, type ToolContext } from 'armorer';
import { z } from 'zod';

import type { BureauChildren } from './child-topology';
import type { AgentInput } from '@lostgradient/operative';
import type { AgentFileDetail } from './agent-file-catalog';
import type { AssetService } from './assets/types';
import { managedAssetPart } from './asset-tools';
import { AssetNotFoundError } from './assets/errors';
import type { WorkspaceOwnerAuthority } from './http/workspace-principal';

const referenceInput = z.object({ childRunId: z.string().min(1) });

export interface ChildRunToolHost {
  readonly children: () => BureauChildren | undefined;
  readonly assets: () => AssetService | undefined;
  readonly ownerOfRun: (runId: string) => Promise<string | undefined>;
  readonly agentDetail: (id: string) => Promise<AgentFileDetail | undefined>;
  readonly runAgent: (runId: string) => Promise<string | undefined>;
  readonly workspaceAuthority?: (owner: string) => WorkspaceOwnerAuthority | undefined;
}

function runIdOf(context: ToolContext | undefined): string | undefined {
  const parent = context?.executionContext?.['parentRunId'];
  if (typeof parent === 'string' && parent !== '') return parent;
  return typeof context?.runId === 'string' && context.runId !== '' ? context.runId : undefined;
}

function principalOf(context: ToolContext | undefined): string | undefined {
  const principal = context?.requestContext?.authority.principalId;
  return typeof principal === 'string' && principal !== '' ? principal : undefined;
}

async function caller(
  host: ChildRunToolHost,
  context: ToolContext | undefined,
): Promise<
  { children: BureauChildren; parentRunId: string; principal?: string | undefined } | undefined
> {
  const children = host.children();
  const parentRunId = runIdOf(context);
  if (children === undefined || parentRunId === undefined) return undefined;
  return {
    children,
    parentRunId,
    ...(principalOf(context) === undefined ? {} : { principal: principalOf(context) }),
  };
}

/**
 * The five child-run tools' names, descriptions, metadata and inputs, which every engine's child-run
 * tools share (COR-3187), so a model meets the same tools on Weft and on Temporal.
 */
export const CHILD_RUN_TOOL_SHAPES = {
  dispatch: {
    name: 'child-runs-dispatch',
    version: '1.0.0',
    description: 'Dispatch one allowed agent as a durable child run.',
    metadata: {
      mutates: true,
      title: 'Dispatch child run',
      shortDescription: 'Start an allowed child run.',
    },
    input: z.object({
      agent: z.string().min(1),
      input: z.unknown(),
      assets: z.array(z.string().min(1)).optional(),
      parentCancellation: z.enum(['cascade', 'detach']).optional(),
    }),
  },
  list: {
    name: 'child-runs-list',
    version: '1.0.0',
    description: 'List the durable child runs owned by this run.',
    metadata: {
      readOnly: true,
      title: 'List child runs',
      shortDescription: 'List owned child runs.',
    },
    input: z.object({}),
  },
  get: {
    name: 'child-runs-get',
    version: '1.0.0',
    description: 'Inspect one durable child run.',
    metadata: { readOnly: true, title: 'Get child run', shortDescription: 'Inspect a child run.' },
    input: referenceInput,
  },
  wait: {
    name: 'child-runs-wait',
    version: '1.0.0',
    description: 'Wait durably for one child run to settle.',
    metadata: {
      readOnly: true,
      durableChildWait: true,
      title: 'Wait for child run',
      shortDescription: 'Wait for a child to settle.',
    },
    input: referenceInput,
  },
  cancel: {
    name: 'child-runs-cancel',
    version: '1.0.0',
    description: 'Cancel one running child run.',
    metadata: { mutates: true, title: 'Cancel child run', shortDescription: 'Cancel a child run.' },
    input: referenceInput,
  },
} as const;

/** What a dispatch outside the calling agent's `children` allowlist answers. */
export function dispatchRefusal(agent: string) {
  return {
    status: 'refused' as const,
    reason: `The calling agent is not allowed to dispatch "${agent}".`,
  };
}

/**
 * A dispatch's input with the managed assets it names added as parts, each resolved as the
 * parent's owner, or what the dispatch answers instead: `not-found` without an asset service or an
 * owner, and a refusal for an asset the owner cannot read or a conversation input.
 */
export async function withDispatchAssets(
  input: AgentInput,
  assets: readonly string[] | undefined,
  host: {
    readonly service: AssetService | undefined;
    readonly owner: () => Promise<string | undefined>;
    readonly workspaceAuthority?: (owner: string) => WorkspaceOwnerAuthority | undefined;
  },
): Promise<
  | { readonly input: AgentInput }
  | { readonly status: 'not-found' }
  | { readonly status: 'refused'; readonly reason: string }
> {
  let childInput = input;
  if (assets === undefined || assets.length === 0) return { input: childInput };
  const service = host.service;
  if (service === undefined) return { status: 'not-found' as const };
  const owner = await host.owner();
  if (owner === undefined) return { status: 'not-found' as const };
  const workspaceAuthority = host.workspaceAuthority?.(owner);
  const parts = [];
  for (const assetId of assets) {
    let descriptor;
    try {
      const resolved = await service.resolve(
        { assetId },
        {
          // The tool-execution principal may be synthesized per run; the persisted owner is
          // the authorization identity for managed assets.
          id: owner,
          ...(workspaceAuthority === undefined ? {} : { workspaceAuthority }),
        },
      );
      descriptor = resolved.descriptor;
    } catch (error) {
      if (error instanceof AssetNotFoundError)
        return { status: 'refused' as const, reason: 'An asset reference is unavailable.' };
      throw error;
    }
    parts.push(managedAssetPart(descriptor));
  }
  if (typeof childInput === 'string') {
    childInput = [{ type: 'text', text: childInput }, ...parts];
  } else if (Array.isArray(childInput)) {
    childInput = [...childInput, ...parts];
  } else {
    return {
      status: 'refused' as const,
      reason: 'assets cannot be added to a conversation input.',
    };
  }
  return { input: childInput };
}

/** Creates the five built-in durable child-run tools. */
export function createChildRunTools(host: ChildRunToolHost): readonly Tool[] {
  const dispatch = createTool({
    ...CHILD_RUN_TOOL_SHAPES.dispatch,
    execute: async (input, context) => {
      const calling = await caller(host, context);
      if (calling === undefined) return { status: 'not-found' as const };
      const agent = await host.runAgent(calling.parentRunId);
      const detail = agent === undefined ? undefined : await host.agentDetail(agent);
      if (
        detail?.source !== 'file' ||
        detail.definition?.children?.includes(input.agent) !== true
      ) {
        return dispatchRefusal(input.agent);
      }
      const prepared = await withDispatchAssets(input.input as AgentInput, input.assets, {
        service: host.assets(),
        owner: () => host.ownerOfRun(calling.parentRunId),
        ...(host.workspaceAuthority === undefined
          ? {}
          : { workspaceAuthority: host.workspaceAuthority }),
      });
      if (!('input' in prepared)) return prepared;
      const childInput = prepared.input;
      const outcome = await calling.children.dispatch({
        parentRunId: calling.parentRunId,
        agentName: input.agent,
        input: childInput,
        ...(input.parentCancellation === undefined
          ? {}
          : { parentCancellation: input.parentCancellation }),
        ...(context?.meta?.callId === undefined ? {} : { toolCallId: context.meta.callId }),
        ...(calling.principal === undefined ? {} : { principal: calling.principal }),
      });
      return outcome;
    },
  });

  const list = createTool({
    ...CHILD_RUN_TOOL_SHAPES.list,
    execute: async (_input, context) => {
      const calling = await caller(host, context);
      if (calling === undefined) return { status: 'not-found' as const };
      return {
        status: 'ok' as const,
        children: await calling.children.list(calling.parentRunId, calling),
      };
    },
  });

  const get = createTool({
    ...CHILD_RUN_TOOL_SHAPES.get,
    execute: async (input, context) => {
      const calling = await caller(host, context);
      if (calling === undefined) return { status: 'not-found' as const };
      const child = await calling.children.get({
        ...input,
        parentRunId: calling.parentRunId,
        ...(calling.principal === undefined ? {} : { principal: calling.principal }),
      });
      return child === undefined
        ? { status: 'not-found' as const }
        : { status: 'ok' as const, child };
    },
  });

  const wait = createTool({
    ...CHILD_RUN_TOOL_SHAPES.wait,
    execute: async (input, context) => {
      const calling = await caller(host, context);
      if (calling === undefined) return { status: 'not-found' as const };
      const child = await calling.children.get({
        ...input,
        parentRunId: calling.parentRunId,
        ...(calling.principal === undefined ? {} : { principal: calling.principal }),
      });
      if (child === undefined) return { status: 'not-found' as const };
      if (child.status !== 'running') {
        const settled = await calling.children.wait(
          {
            ...input,
            parentRunId: calling.parentRunId,
            ...(calling.principal === undefined ? {} : { principal: calling.principal }),
          },
          { signal: AbortSignal.abort() },
        );
        return settled.outcome === 'not-found'
          ? { status: 'not-found' as const }
          : { status: settled.outcome, child: settled.child };
      }
      const toolCallId = context?.meta?.callId;
      const durableChildWait = context?.executionContext?.['durableChildWait'];
      if (typeof durableChildWait !== 'function' || toolCallId === undefined) {
        return {
          status: 'refused' as const,
          reason: 'Durable child wait is unavailable for this tool call.',
        };
      }
      const parked = durableChildWait({
        childRunId: input.childRunId,
        toolCallId,
      });
      if (parked.parked) return { status: 'pending' as const };
      return {
        status: 'refused' as const,
        reason: parked.reason ?? 'Durable child wait was refused.',
      };
    },
  });

  const cancel = createTool({
    ...CHILD_RUN_TOOL_SHAPES.cancel,
    execute: async (input, context) => {
      const calling = await caller(host, context);
      if (calling === undefined) return { status: 'not-found' as const };
      const outcome = await calling.children.cancel({
        ...input,
        parentRunId: calling.parentRunId,
        ...(calling.principal === undefined ? {} : { principal: calling.principal }),
      });
      return outcome.outcome === 'not-found'
        ? { status: 'not-found' as const }
        : { status: outcome.outcome, child: outcome.child };
    },
  });

  return [dispatch, list, get, wait, cancel];
}
