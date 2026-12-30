/**
 * Which agent files name the tools of a saved tool source (COR-1931), so the owner sees what a
 * removal will break before it happens and the removal reports it afterwards.
 *
 * An agent file names a tool twice: in `tools`, and in `approvals`, which can hold an entry the
 * `tools` list does not (such a file is already invalid, `unknown-approval-tool`, but it still
 * names the tool and still needs the owner's attention when the tool goes). Both are read, from the
 * parsed definition the Bureau keeps even for an invalid file. A file that does not parse names
 * nothing the catalog can read, so it is left out. Nothing here writes: an agent file is never
 * rewritten for the owner.
 *
 * @module tool-source-agents
 */

import type {
  AgentFileDetail,
  AgentListing,
  AgentOverrides,
  ToolApprovalMode,
} from '@lostgradient/bureau';

/** The tool names one agent file mentions. */
export type AgentToolUse = {
  /** The agent's identifier: the file name without `.md`. */
  readonly id: string;
  /** The display name. */
  readonly name: string;
  /** The names in the file's `tools`. */
  readonly tools: readonly string[];
  /** The names in the file's `approvals`. */
  readonly approvals: readonly string[];
};

/** An agent file that names at least one tool of a source. */
export type AffectedAgent = {
  /** The agent's identifier: the file name without `.md`. */
  readonly id: string;
  /** The display name. */
  readonly name: string;
  /** The source's tools the file lists in `tools`, sorted. */
  readonly tools: readonly string[];
  /** The source's tools the file names in `approvals`, sorted; may include a tool `tools` does not list. */
  readonly approvals: readonly string[];
};

/** What the Bureau's agent catalog offers that this reads. */
export type AgentFileReader = {
  /** Every agent the catalog lists, ready or invalid. */
  list(): readonly AgentListing[];
  /** One agent as it is on disk now, with its parsed definition. */
  detail(id: string): Promise<AgentFileDetail | undefined>;
};

/** Read, for every file agent, the tools its file names. A code agent has no file and is skipped. */
export function agentToolUseOf(catalog: AgentFileReader): () => Promise<readonly AgentToolUse[]> {
  return async () => {
    const found: AgentToolUse[] = [];
    for (const listing of catalog.list()) {
      if (listing.source !== 'file') continue;
      const detail = await catalog.detail(listing.id);
      const definition = detail?.definition;
      if (definition === undefined || definition === null) continue;
      found.push({
        id: listing.id,
        name: listing.name,
        tools: definition.tools,
        approvals: Object.keys(definition.approvals ?? {}),
      });
    }
    return found;
  };
}

/** A tool an agent names, by its file or by its overrides, with the level it states for the tool. */
export type NamedTool = {
  /** The name the agent uses, which can pin a version. */
  readonly tool: string;
  /** The level the agent states, or `undefined` when the tool's default applies. */
  readonly level: ToolApprovalMode | undefined;
};

/** What the Bureau's agent catalog offers that {@link toolsNamedBy} reads. */
export type NamedToolReader = AgentFileReader & {
  readonly overrides: { saved(id: string): Promise<AgentOverrides> };
};

/** Read every tool an agent names: a file agent in its file, a code agent in its overrides. */
export function toolsNamedBy(catalog: NamedToolReader): () => Promise<readonly NamedTool[]> {
  return async () => {
    const named: NamedTool[] = [];
    for (const listing of catalog.list()) {
      const detail = listing.source === 'file' ? await catalog.detail(listing.id) : undefined;
      const stated =
        listing.source === 'file' ? detail?.definition : await catalog.overrides.saved(listing.id);
      if (stated === undefined || stated === null) continue;
      const levels = new Map(Object.entries(stated.approvals ?? {}));
      for (const tool of new Set([...(stated.tools ?? []), ...levels.keys()])) {
        named.push({ tool, level: levels.get(tool) });
      }
    }
    return named;
  };
}

/**
 * The files in `use` that name a tool `isSourceTool` accepts, with the names they use, in the order
 * `use` lists them.
 */
export function affectedAgents(
  use: readonly AgentToolUse[],
  isSourceTool: (name: string) => boolean,
): AffectedAgent[] {
  const affected: AffectedAgent[] = [];
  for (const file of use) {
    const tools = file.tools.filter(isSourceTool).toSorted();
    const approvals = file.approvals.filter(isSourceTool).toSorted();
    if (tools.length === 0 && approvals.length === 0) continue;
    affected.push({ id: file.id, name: file.name, tools, approvals });
  }
  return affected;
}
