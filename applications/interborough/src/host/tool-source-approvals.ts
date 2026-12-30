/**
 * Whether a change to a saved tool source loosens approvals: what its tools ask for in effect, on
 * the source as it is saved and as the change leaves it, handed to Bureau's one decision.
 *
 * @module tool-source-approvals
 */
import {
  type EffectiveApprovals,
  loosensApprovals,
  type ToolApprovalMode,
  type ToolStanding,
} from '@lostgradient/bureau';
import type { ToolSourceDescription } from 'armorer/tool-sources';

import type { NamedTool } from './tool-source-agents.ts';
import {
  type ConfiguredToolSettings,
  type ConfiguredToolSource,
  qualifiedToolName,
} from './tool-sources-configuration.ts';

/** The level each tool of a source has by default, by the server's name for the tool. */
export type ToolSourceDefaults = ReadonlyMap<string, ToolApprovalMode>;

/**
 * The part of a description that decides which tools a source has and what they do, with where it
 * goes. How it signs in, and which operations of one specification it offers, decide neither.
 */
function toolsDefinedBy(source: ToolSourceDescription): string {
  if (source.kind === 'openapi') {
    const { kind, specification, baseUrl = null, namePrefix = null } = source;
    return inKeyOrder([kind, specification, baseUrl, namePrefix]);
  }
  const { kind, transport } = source;
  return inKeyOrder([kind, transport.type === 'http' ? transport.url : transport]);
}

/** `value` as JSON with each object's keys sorted, so their order makes no difference. */
function inKeyOrder(value: unknown): string {
  return JSON.stringify(value, (_key, held: unknown) =>
    typeof held === 'object' && held !== null && !Array.isArray(held)
      ? Object.fromEntries(Object.entries(held).sort(([left], [right]) => (left < right ? -1 : 1)))
      : held,
  );
}

/** Every tool either side has a setting for, as `settings` holds it. */
function standings(
  settings: ReadonlyMap<string, ConfiguredToolSettings>,
  names: ReadonlySet<string>,
): ReadonlyMap<string, ToolStanding> {
  return new Map(
    [...names].map((name) => {
      const held = settings.get(name);
      return [name, { entry: held?.approval, offered: held?.enabled !== false }];
    }),
  );
}

/**
 * Whether saving `after` where `before` is saved, or nothing is, makes a tool ask for less. A source
 * that comes to stand for other tools cannot be compared.
 */
export function savingLoosens(
  before: ConfiguredToolSource | undefined,
  after: ConfiguredToolSource,
  defaults: ToolSourceDefaults,
): boolean {
  const names = new Set([...(before?.tools.keys() ?? []), ...after.tools.keys()]);
  const held: EffectiveApprovals =
    before === undefined
      ? {}
      : { tools: standings(before.tools, names), unread: toolsDefinedBy(before.source) };
  const next: EffectiveApprovals = {
    tools: standings(after.tools, names),
    unread: before === undefined ? undefined : toolsDefinedBy(after.source),
  };
  return loosensApprovals(held, next, { defaultOf: (tool) => defaults.get(tool) });
}

/**
 * Whether a tool in `named` could ask for less once `source` is saved and stands for other tools than
 * the agent that names it knew: any that does not always ask, or is blocked, by the agent's own
 * level or by the one the source saves.
 */
export function namedToolsLoosen(
  source: ConfiguredToolSource,
  named: readonly NamedTool[],
): boolean {
  const saved = new Map(
    [...source.tools].flatMap(([tool, { approval }]) => {
      const qualified = qualifiedToolName(source.source.id, tool);
      return 'name' in qualified ? [[qualified.name, approval] as const] : [];
    }),
  );
  return named.some(({ tool, level }) => {
    const asked = level ?? saved.get(tool.split('@')[0] ?? tool);
    return asked !== 'always' && asked !== 'blocked';
  });
}

/**
 * Whether removing `source` drops a level stricter than its tool's default, which the source would
 * have when it is added again. Removing the tools themselves loosens nothing.
 */
export function removalLoosens(
  source: ConfiguredToolSource,
  defaults: ToolSourceDefaults,
): boolean {
  const names = new Set(source.tools.keys());
  return loosensApprovals(
    { tools: standings(source.tools, names) },
    { tools: standings(new Map(), names) },
    { defaultOf: (tool) => defaults.get(tool) },
  );
}
