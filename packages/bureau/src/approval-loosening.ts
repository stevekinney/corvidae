/**
 * Who may loosen approvals: a signed-in person. Any other caller may change everything else, and may
 * make approvals stricter.
 *
 * {@link loosensApprovals} is the one decision. It compares what each tool asks for, in effect, on
 * the state a write replaces and on the state it leaves: the agent's own entry, else the level the
 * tool is enforced at. Each write asks it where it holds the state it is based on, and writes nothing
 * when the answer is that approvals loosen ({@link ApprovalLooseningError}).
 *
 * @module approval-loosening
 */
import type { OperationFault, Principal } from '@lostgradient/backchannel';
import { PERMISSION_MODES, type PermissionMode } from '@lostgradient/operative';
import { resolveCapabilityTier, type Tool, type ToolConfiguration } from 'armorer';

import type { AgentFileDefinition } from './agent-file';
import {
  enforcedDefaultApproval,
  TOOL_APPROVAL_MODES,
  type ToolApprovalMode,
} from './tool-approval';

/** What a caller who may not loosen approvals is told. */
export const APPROVAL_LOOSENING_MESSAGE = "Only a signed-in person can loosen an agent's approvals";

/** A write that would loosen approvals, asked for by a caller who is not a signed-in person. */
export class ApprovalLooseningError extends Error {
  constructor() {
    super(APPROVAL_LOOSENING_MESSAGE);
    this.name = 'ApprovalLooseningError';
  }
}

/** Which changes to approvals a write may make: `any`, or only `stricter` ones. */
export type ApprovalChanges = 'any' | 'stricter';

/** The changes to approvals a caller may make: `any` for a signed-in person, else `stricter`. */
export function approvalChangesOf(principal: {
  readonly method: Principal['method'];
}): ApprovalChanges {
  return principal.method === 'browser-session' || principal.method === 'unauthenticated-local'
    ? 'any'
    : 'stricter';
}

/**
 * `Members` whose `Methods` must say which changes to approvals the caller may make, in the last
 * argument each takes. A door that acts for a caller reaches those methods through it, so a call
 * that leaves `approvalChanges` out fails the type check.
 */
export type SaysApprovalChanges<Members, Methods extends keyof Members> = Omit<Members, Methods> & {
  readonly [Name in Methods]: Members[Name] extends (...given: infer Given) => infer Answer
    ? Required<Given> extends [...infer Before, infer Last]
      ? (
          ...given: [
            ...Before,
            Omit<Last, 'approvalChanges'> & { readonly approvalChanges: ApprovalChanges },
          ]
        ) => Answer
      : never
    : never;
};

/** One tool as {@link EffectiveApprovals} holds it. */
export interface ToolStanding {
  /** The level stated for the tool, or `undefined` when its enforced default applies. */
  readonly entry: ToolApprovalMode | undefined;
  /** Whether the tool can be called. One that cannot, such as a tool turned off, may keep an entry. */
  readonly offered: boolean;
}

/** What asks a person, on one side of a change. A field left out says nothing about its subject. */
export interface EffectiveApprovals {
  /** Each tool by name. A tool that only the side after a change leaves out is removed. */
  readonly tools?: ReadonlyMap<string, ToolStanding>;
  /** What a Codex agent asks about. */
  readonly codex?: CodexApprovals | undefined;
  /** A chat's permission mode. */
  readonly mode?: PermissionMode | undefined;
  /** Names a rule that cannot be read as levels. Two sides that differ in it cannot be compared. */
  readonly unread?: string | undefined;
}

type CodexApprovals = NonNullable<NonNullable<AgentFileDefinition['codex']>['approvals']>;

/** What a Codex agent asks about when its file does not say. */
const DEFAULT_CODEX_APPROVALS: CodexApprovals = 'commands-and-file-changes';

/** Each kind of level, from loose to strict. */
const TOOL_LEVELS: readonly string[] = TOOL_APPROVAL_MODES;
const CODEX_LEVELS: readonly string[] = ['commands-only', DEFAULT_CODEX_APPROVALS];
const CHAT_LEVELS: readonly string[] = [
  'allow-all',
  'on-changes',
  'always',
  'read-only',
] satisfies readonly (typeof PERMISSION_MODES)[number][];

/** Whether `after` is lower than `before`. A changed level the scale does not hold counts as lower. */
function isLower(scale: readonly string[], before: string, after: string): boolean {
  if (before === after) return false;
  const [from, to] = [scale.indexOf(before), scale.indexOf(after)];
  return from === -1 || to === -1 || to < from;
}

/** The strictest of `levels`. */
function strictest(first: ToolApprovalMode, ...levels: ToolApprovalMode[]): ToolApprovalMode {
  return levels.reduce((held, level) => (isLower(TOOL_LEVELS, held, level) ? held : level), first);
}

/** How {@link loosensApprovals} reads the tools it compares. */
export interface ApprovalComparison {
  /** The level a tool without an entry is enforced at, or `undefined` when it cannot be read. */
  readonly defaultOf: (tool: string) => ToolApprovalMode | undefined;
  /** One name for a tool that can be listed under several. Defaults to the name itself. */
  readonly identityOf?: (tool: string) => string;
}

/**
 * Whether one tool asks for less after a change. A default that cannot be read is taken as the
 * strictest one a tool can have before the change, and as the loosest after it.
 */
function toolLoosens(
  name: string,
  after: ToolStanding,
  before: ReadonlyMap<string, ToolStanding>,
  { defaultOf, identityOf = (tool) => tool }: ApprovalComparison,
): boolean {
  const held = before.get(name);
  if (held?.offered === after.offered && held.entry === after.entry) return false;
  const standard = defaultOf(name);
  const to = after.entry ?? standard ?? 'never';
  if (held?.offered === true) {
    if (held.entry === after.entry) return false;
    return isLower(TOOL_LEVELS, held.entry ?? standard ?? 'always', to);
  }
  // An added tool starts at its default, or at a stricter entry the same tool already has.
  const identity = identityOf(name);
  const entries = [...before].flatMap(([tool, { entry }]) =>
    entry !== undefined && identityOf(tool) === identity ? [entry] : [],
  );
  if (after.entry === undefined && entries.length === 0) return false;
  return isLower(TOOL_LEVELS, strictest(standard ?? 'always', ...entries), to);
}

/**
 * Whether approvals ask for less `after` a change than `before` it. Removing a tool does not loosen
 * them. An added tool, and a new agent, are compared with the defaults. A changed value that cannot
 * be compared loosens; an unchanged one does not.
 */
export function loosensApprovals(
  before: EffectiveApprovals,
  after: EffectiveApprovals,
  comparison: ApprovalComparison = { defaultOf: () => undefined },
): boolean {
  if (before.unread !== after.unread) return true;
  if (
    after.codex !== undefined &&
    isLower(CODEX_LEVELS, before.codex ?? DEFAULT_CODEX_APPROVALS, after.codex)
  ) {
    return true;
  }
  if (after.mode !== undefined && isLower(CHAT_LEVELS, before.mode ?? 'on-changes', after.mode)) {
    return true;
  }
  const held = before.tools ?? new Map<string, ToolStanding>();
  return [...(after.tools ?? [])].some(([name, standing]) =>
    toolLoosens(name, standing, held, comparison),
  );
}

/** Throws {@link ApprovalLooseningError} when `changes` allows only stricter approvals and these loosen. */
export function assertApprovalChange(
  changes: ApprovalChanges | undefined,
  compare: () => boolean,
): void {
  if (changes === 'stricter' && compare()) throw new ApprovalLooseningError();
}

/** What a tool declares about itself that its default level is read from. */
export type ToolDeclaration = Pick<ToolConfiguration, 'metadata' | 'tags'>;

/** The level a tool that declares `declaration` is enforced at when an agent states none for it. */
export function declaredDefaultLevel(declaration: ToolDeclaration): ToolApprovalMode {
  const { metadata, tags } = declaration;
  return enforcedDefaultApproval(metadata, resolveCapabilityTier(metadata, tags));
}

/** The level the tool `name` of `tools` is enforced at, or `undefined` when `tools` does not hold it. */
export function defaultLevelOf(
  tools: Readonly<Record<string, Tool>>,
  name: string,
): ToolApprovalMode | undefined {
  const tool = Object.hasOwn(tools, name) ? tools[name] : undefined;
  return tool === undefined ? undefined : declaredDefaultLevel(tool);
}

/** `name` without a pinned `@version`. */
export function unversionedTool(name: string): string {
  const at = name.indexOf('@');
  return at === -1 ? name : name.slice(0, at);
}

/** The tools `names` lists with what `approvals` states for each, and any entry it has besides. */
export function toolStandings(
  names: readonly string[],
  approvals: Readonly<Record<string, ToolApprovalMode>> | undefined,
): ReadonlyMap<string, ToolStanding> {
  const entries = new Map(Object.entries(approvals ?? {}));
  const listed = new Set(names);
  return new Map(
    [...new Set([...listed, ...entries.keys()])].map((name) => [
      name,
      { entry: entries.get(name), offered: listed.has(name) },
    ]),
  );
}

/** What an agent file's definition asks for. */
export function approvalsOfDefinition(
  definition: Pick<AgentFileDefinition, 'tools' | 'approvals' | 'codex'>,
): EffectiveApprovals {
  return {
    tools: toolStandings(definition.tools, definition.approvals),
    codex:
      definition.codex === undefined
        ? undefined
        : (definition.codex.approvals ?? DEFAULT_CODEX_APPROVALS),
  };
}

/** One tool of a copy, and how its source holds it. */
export interface CopiedTool {
  /** The name the copy lists it by. */
  readonly name: string;
  /** The level the source states for it, or `undefined` when its default applies there. */
  readonly entry: ToolApprovalMode | undefined;
  /** The level the source enforces it at when it states none, or `undefined` when unreadable. */
  readonly sourceDefault: ToolApprovalMode | undefined;
}

/**
 * The entries a copy states so that no tool in it is looser than in its source, or than its own
 * default. A level that cannot be read is taken as the strictest one a default can be.
 */
export function copiedApprovals(
  tools: readonly CopiedTool[],
  defaultOf: ApprovalComparison['defaultOf'],
): Readonly<Record<string, ToolApprovalMode>> {
  return Object.fromEntries(
    tools.flatMap(({ name, entry, sourceDefault }) => {
      const standard = defaultOf(name);
      // A tool nothing here holds, and nothing states a level for, is the same tool in the copy.
      if (entry === undefined && standard === undefined) return [];
      const level = strictest(standard ?? 'always', entry ?? sourceDefault ?? 'always');
      return level === standard ? [] : [[name, level] as const];
    }),
  );
}

/** Throws the fault an operation answers when `error` is a refusal to loosen approvals. */
export function throwApprovalLoosening(error: unknown): void {
  if (!(error instanceof ApprovalLooseningError)) return;
  throw {
    code: 'Forbidden',
    message: error.message,
    data: { reason: error.message },
  } satisfies OperationFault;
}
