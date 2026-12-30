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

/**
 * A write that would loosen approvals, asked for by a caller who is not a signed-in person. When all
 * it does is remove tools whose level is stricter than their default, the message names them and a
 * step that works. One in `removed` can be set to `blocked`, which takes a tool away and keeps a
 * level for it. One in `absent` is not in the deployment, so no write can name it, and a signed-in
 * person saves the agent without it.
 */
export class ApprovalLooseningError extends Error {
  constructor(removed: readonly string[] = [], absent: readonly string[] = []) {
    const named = (tools: readonly string[]) => tools.map((tool) => `"${tool}"`).join(', ');
    const them = (tools: readonly string[]) => (tools.length === 1 ? 'it' : 'them');
    const steps = [
      ...(removed.length === 0
        ? []
        : [`Set ${named(removed)} to "blocked" instead of removing ${them(removed)}.`]),
      ...(absent.length === 0
        ? []
        : [
            `The deployment has no tool ${named(absent)}, so a signed-in person has to save the agent without ${them(absent)}.`,
          ]),
    ];
    super(
      steps.length === 0
        ? APPROVAL_LOOSENING_MESSAGE
        : `${APPROVAL_LOOSENING_MESSAGE}. ${steps.join(' ')}`,
    );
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

/** The levels tools are enforced at when nothing states one, by name. */
export interface ToolDefaults {
  /** The level a tool without an entry is enforced at, or `undefined` when it cannot be read. */
  readonly defaultOf: (tool: string) => ToolApprovalMode | undefined;
  /**
   * The lower level a tool without an entry can come to be enforced at, for one whose saved level
   * waits for a restart. A tool that relies on its default is compared with it. Defaults to
   * {@link ToolDefaults.defaultOf}.
   */
  readonly lowestOf?: (tool: string) => ToolApprovalMode | undefined;
  /**
   * Whether the deployment holds the tool, so that a write can name it. A tool whose level is saved
   * for the next start is not held until then. Defaults to whether its level can be read.
   */
  readonly holds?: (tool: string) => boolean;
}

/** How {@link loosensApprovals} reads the tools it compares. */
export interface ApprovalComparison extends ToolDefaults {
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
  { defaultOf, lowestOf = defaultOf, identityOf = (tool) => tool }: ApprovalComparison,
): boolean {
  const held = before.get(name);
  if (held?.offered === after.offered && held.entry === after.entry) return false;
  const standard = defaultOf(name);
  const to = after.entry ?? lowestOf(name) ?? 'never';
  if (held?.offered === true) {
    if (held.entry === after.entry) return false;
    return isLower(TOOL_LEVELS, held.entry ?? standard ?? 'always', to);
  }
  // An added tool starts at its default, or at a stricter level the same tool already has.
  const identity = identityOf(name);
  const levels = [...before].flatMap(([tool, { entry, offered }]) => {
    if (identityOf(tool) !== identity) return [];
    const level = entry ?? (offered ? defaultOf(tool) : undefined);
    return level === undefined || (entry === undefined && level === standard) ? [] : [level];
  });
  if (after.entry === undefined && levels.length === 0) return false;
  return isLower(TOOL_LEVELS, strictest(standard ?? 'always', ...levels), to);
}

/**
 * The entries stricter than their tool's default that a change leaves nowhere: the tool goes, and
 * its level with it, so the tool would come back at the default. An entry that the same tool has
 * under another name is not lost.
 */
export function lostEntries(
  before: EffectiveApprovals,
  after: EffectiveApprovals,
  { defaultOf, lowestOf = defaultOf, identityOf = (tool) => tool }: ApprovalComparison,
): Readonly<Record<string, ToolApprovalMode>> {
  const left = [...(after.tools ?? [])];
  return Object.fromEntries(
    [...(before.tools ?? [])].flatMap(([name, { entry }]) => {
      if (entry === undefined || !isLower(TOOL_LEVELS, entry, lowestOf(name) ?? 'never')) return [];
      const kept = left.some(
        ([tool, standing]) =>
          standing.entry !== undefined &&
          identityOf(tool) === identityOf(name) &&
          !isLower(TOOL_LEVELS, entry, standing.entry),
      );
      return kept ? [] : [[name, entry] as const];
    }),
  );
}

/** Whether something that is there after a change asks for less than it does on the side before it. */
function asksForLess(
  before: EffectiveApprovals,
  after: EffectiveApprovals,
  comparison: ApprovalComparison,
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

const NO_DEFAULTS: ApprovalComparison = { defaultOf: () => undefined };

/**
 * Whether approvals ask for less `after` a change than `before` it. An added tool, and a new agent,
 * are compared with the defaults. Removing a tool loosens approvals only when an entry stricter than
 * its default goes with it. A changed value that cannot be compared loosens; an unchanged one does
 * not.
 */
export function loosensApprovals(
  before: EffectiveApprovals,
  after: EffectiveApprovals,
  comparison: ApprovalComparison = NO_DEFAULTS,
): boolean {
  return (
    asksForLess(before, after, comparison) ||
    Object.keys(lostEntries(before, after, comparison)).length > 0
  );
}

/**
 * Throws {@link ApprovalLooseningError} when `changes` allows only stricter approvals and these
 * loosen ({@link loosensApprovals}), naming the tools whose level would go with them.
 */
export function assertApprovalChange(
  changes: ApprovalChanges | undefined,
  before: EffectiveApprovals,
  after: EffectiveApprovals,
  comparison: ApprovalComparison = NO_DEFAULTS,
): void {
  if (changes !== 'stricter' || !loosensApprovals(before, after, comparison)) return;
  if (asksForLess(before, after, comparison)) throw new ApprovalLooseningError();
  const { defaultOf, holds = (tool: string) => defaultOf(tool) !== undefined } = comparison;
  const lost = Object.keys(lostEntries(before, after, comparison));
  throw new ApprovalLooseningError(
    lost.filter((tool) => holds(tool)),
    lost.filter((tool) => !holds(tool)),
  );
}

/** What a tool declares about itself that its default level is read from. */
export type ToolDeclaration = Pick<ToolConfiguration, 'metadata' | 'tags'>;

/** The level a tool that declares `declaration` is enforced at when an agent states none for it. */
export function declaredDefaultLevel(declaration: ToolDeclaration): ToolApprovalMode {
  const { metadata, tags } = declaration;
  return enforcedDefaultApproval(metadata, resolveCapabilityTier(metadata, tags));
}

/** `name` without a pinned `@version`. */
export function unversionedTool(name: string): string {
  const at = name.indexOf('@');
  return at === -1 ? name : name.slice(0, at);
}

/**
 * The levels a host has saved for its tools, by the name an agent uses: `unknown` for a tool whose
 * saved level cannot be read, and `undefined` for one it saves none for. A level that is saved can
 * wait for a restart before the tool carries it.
 */
export type SavedToolLevels = (tool: string) => ToolApprovalMode | 'unknown' | undefined;

/**
 * The levels the tools of `tools` are enforced at when an agent states none: the stricter of the one
 * a tool carries and the one `saved` has for it, and as the lowest the looser of the two. A pinned
 * version that `tools` does not hold is read as the version it does.
 */
export function defaultLevels(
  tools: Readonly<Record<string, Tool>>,
  saved: SavedToolLevels = () => undefined,
): Required<ToolDefaults> {
  const levelsOf = (tool: string) => {
    const name = Object.hasOwn(tools, tool) ? tool : unversionedTool(tool);
    const loaded = Object.hasOwn(tools, name) ? tools[name] : undefined;
    // A level is saved for a tool, whichever version of it an agent names.
    const waiting = saved(name) ?? saved(unversionedTool(name));
    return { loaded: loaded && declaredDefaultLevel(loaded), waiting };
  };
  return {
    holds: (tool) => levelsOf(tool).loaded !== undefined,
    defaultOf(tool) {
      const { loaded, waiting } = levelsOf(tool);
      if (waiting === undefined) return loaded;
      // The strictest a tool source can save.
      const level = waiting === 'unknown' ? 'always' : waiting;
      return loaded === undefined ? level : strictest(loaded, level);
    },
    lowestOf(tool) {
      const { loaded, waiting } = levelsOf(tool);
      if (waiting === undefined) return loaded;
      if (waiting === 'unknown') return undefined;
      return loaded !== undefined && isLower(TOOL_LEVELS, waiting, loaded) ? loaded : waiting;
    },
  };
}

/** What {@link agentToolLevels} reads about the agent whose tools it answers for. */
export interface AgentToolLevels {
  /** The tools the agent states itself. */
  readonly tools: readonly string[];
  /** The levels it declares for them; one left out cannot be read. */
  readonly declared: ReadonlyMap<string, ToolApprovalMode>;
  /** The levels the deployment holds and has saved. */
  readonly deployment: ToolDefaults;
  /** The name the deployment holds one of the agent's own tools by. */
  readonly deployedName: (tool: string) => string;
}

/**
 * The levels the tools of a code agent are enforced at when nothing states one. One of its own is at
 * the stricter of the level the agent declares for it and the one the deployment has for the same
 * tool, under any of its names, and as the lowest at the looser. Any other tool is at the
 * deployment's.
 */
export function agentToolLevels(agent: AgentToolLevels): ToolDefaults {
  const { defaultOf, lowestOf = defaultOf } = agent.deployment;
  const own = new Set(agent.tools);
  const identities = new Map(
    agent.tools.map((tool) => [unversionedTool(agent.deployedName(tool)), tool] as const),
  );
  /** The agent's own tool that `tool` names, and the name the deployment holds it by, if it does. */
  const read = (tool: string) => {
    const name = own.has(tool) ? tool : identities.get(unversionedTool(tool));
    const names = name === undefined ? [tool] : [agent.deployedName(name), name];
    return {
      name,
      declared: name === undefined ? undefined : agent.declared.get(name),
      held: names.find((candidate) => defaultOf(candidate) !== undefined),
    };
  };
  return {
    defaultOf(tool) {
      const { name, declared, held } = read(tool);
      const level = held === undefined ? undefined : defaultOf(held);
      // An own tool that declares nothing readable has no level that can be read.
      if (name !== undefined && declared === undefined) return undefined;
      if (declared === undefined || level === undefined) return declared ?? level;
      return strictest(declared, level);
    },
    lowestOf(tool) {
      const { name, declared, held } = read(tool);
      if (name !== undefined && declared === undefined) return undefined;
      if (held === undefined) return declared;
      const level = lowestOf(held);
      if (declared === undefined || level === undefined) return level;
      return isLower(TOOL_LEVELS, declared, level) ? level : declared;
    },
  };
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
  { defaultOf, lowestOf = defaultOf }: ToolDefaults,
): Readonly<Record<string, ToolApprovalMode>> {
  return Object.fromEntries(
    tools.flatMap(({ name, entry, sourceDefault }) => {
      const standard = defaultOf(name);
      // A tool nothing here holds, and nothing states a level for, is the same tool in the copy.
      if (entry === undefined && standard === undefined) return [];
      const level = strictest(standard ?? 'always', entry ?? sourceDefault ?? 'always');
      return level === lowestOf(name) ? [] : [[name, level] as const];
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
