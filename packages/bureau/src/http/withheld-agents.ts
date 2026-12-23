/**
 * COR-3235 — an agent that runs on a model withheld from a caller is, to that caller, an agent
 * whose model the deployment does not have: nothing they can start, and listed as invalid. It is
 * applied to every operation here, rather than in each one, so an operation added later starts
 * from the answer an unknown agent gets.
 */

import { defineOperation, type Principal } from '@lostgradient/backchannel';
import type { RegistrableOperation } from '@lostgradient/backchannel/internals';

import type { AgentFileProblem } from '../agent-file.ts';
import type { HiddenModel } from '../agent-models.ts';

/** Follows a withheld agent's name, so that no lookup finds it; stripped from every answer. */
const UNFOUND = '\u{2063}';

/** The input keys that name an agent something would be started on, stored for or read under. */
const AGENT_KEYS: ReadonlySet<string> = new Set(['agentName', 'agentId', 'agent', 'children']);

/**
 * Operations whose agent name only filters records that already exist, which an agent the
 * deployment cannot run still has.
 */
const RECORD_FILTERS: ReadonlySet<string> = new Set([
  'bureau.agents.references',
  'bureau.tasks.list',
  'bureau.contexts.list',
  'bureau.checks.list',
]);

/** What the operations are told about the caller's view of the catalog. */
export interface WithheldAgentsHost {
  readonly hiddenModels: (principal: Principal) => Promise<HiddenModel | undefined>;
  readonly withheldAgents: (
    hides: HiddenModel,
  ) => ReadonlyMap<string, AgentFileProblem | undefined>;
}

type Withheld = ReadonlyMap<string, AgentFileProblem | undefined>;

/** `value` with every withheld agent name under an agent key made one no agent has. */
function unfound(value: unknown, withheld: Withheld, namesAgent = false): unknown {
  if (typeof value === 'string') return namesAgent && withheld.has(value) ? value + UNFOUND : value;
  if (Array.isArray(value)) return value.map((item) => unfound(item, withheld, namesAgent));
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, unfound(item, withheld, AGENT_KEYS.has(key))]),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** `value` with the mark taken off every string in it. */
function named(value: unknown): unknown {
  if (typeof value === 'string') return value.replaceAll(UNFOUND, '');
  if (Array.isArray(value)) return value.map(named);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, named(item)]));
}

/** The fault or error an operation raised, naming the agent as the caller did. */
function namedFault(error: unknown): unknown {
  if (error instanceof Error) {
    error.message = error.message.replaceAll(UNFOUND, '');
    const data: unknown = Reflect.get(error, 'data');
    if (data !== undefined) Reflect.set(error, 'data', named(data));
    return error;
  }
  return named(error);
}

/** A listing or detail of a file agent the caller reads as invalid, as the wire holds one. */
function invalidView(view: unknown, withheld: Withheld): unknown {
  if (!isRecord(view) || typeof view['id'] !== 'string') return view;
  const problem = withheld.get(view['id']);
  if (problem === undefined) return view;
  return {
    ...view,
    state: 'invalid',
    a2a: false,
    definitionRevision: null,
    problem: {
      code: problem.code,
      message: problem.message,
      issues: problem.issues?.map((issue) => ({ ...issue })) ?? null,
    },
    ...('referenceSizes' in view ? { referenceSizes: null } : {}),
  };
}

/** How the operations that describe agents answer a caller who has withheld agents. */
const DESCRIPTIONS: Readonly<
  Record<string, (output: unknown, withheld: Withheld, input: unknown) => unknown>
> = {
  'bureau.agents.list': (output, withheld) => {
    if (!isRecord(output) || !Array.isArray(output['agents'])) return output;
    return {
      ...output,
      agents: output['agents'].filter(
        (agent) => !isRecord(agent) || !withheld.has(String(agent['name'])),
      ),
    };
  },
  'bureau.agents.definitions.list': (output, withheld) => {
    if (!isRecord(output) || !Array.isArray(output['agents'])) return output;
    return { ...output, agents: output['agents'].map((agent) => invalidView(agent, withheld)) };
  },
  'bureau.agents.definitions.get': invalidView,
  'bureau.agents.versions.list': (output, withheld, input) =>
    isRecord(output) && isRecord(input) && lacksModel(withheld, String(input['id']))
      ? { ...output, versions: [] }
      : output,
};

/** Whether the agent's own model is the one missing: such a file was never saved as a version. */
function lacksModel(withheld: Withheld, id: string): boolean {
  return withheld.get(id)?.code === 'unknown-model';
}

/** `operation`, answering a caller who has withheld agents as though the deployment lacked them. */
export function withholdingAgents<Host extends WithheldAgentsHost>(
  operation: RegistrableOperation<Host>,
): RegistrableOperation<Host> {
  const invoke = Reflect.get(operation, 'invoke') as (context: {
    input: unknown;
    host: Host;
    principal: Principal;
  }) => unknown;
  const describe = Object.hasOwn(DESCRIPTIONS, operation.name)
    ? DESCRIPTIONS[operation.name]
    : undefined;
  // Redefined rather than spread: an operation's `dispatch` is bound to the `invoke` it was
  // defined with.
  const redefine = defineOperation as unknown as (input: object) => RegistrableOperation<Host>;
  return redefine({
    ...operation,
    invoke: async (context: { input: unknown; host: Host; principal: Principal }) => {
      const hides = await context.host.hiddenModels(context.principal);
      const withheld = hides === undefined ? undefined : context.host.withheldAgents(hides);
      if (withheld === undefined || withheld.size === 0) return invoke(context);
      let input = RECORD_FILTERS.has(operation.name)
        ? context.input
        : unfound(context.input, withheld);
      // An agent with no model never had a version to restore.
      if (
        operation.name === 'bureau.agents.versions.restore' &&
        isRecord(input) &&
        lacksModel(withheld, String(input['id']))
      ) {
        input = { ...input, id: `${String(input['id'])}${UNFOUND}` };
      }
      let output: unknown;
      try {
        output = await invoke({ ...context, input });
      } catch (error) {
        throw namedFault(error);
      }
      return describe === undefined ? named(output) : describe(named(output), withheld, input);
    },
  });
}
