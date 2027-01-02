/**
 * COR-3235 — an agent that runs on a model withheld from a caller is, to that caller, an agent
 * whose model the deployment does not have: nothing they can start, and listed as invalid. Every
 * operation is given a view of the host in which the lookups it makes say so, so an operation added
 * later starts from the answer an unknown agent gets. No input is ever changed: what a person wrote
 * is what is stored.
 */

import { defineOperation, type Principal } from '@lostgradient/backchannel';
import type { RegistrableOperation } from '@lostgradient/backchannel/internals';

import { unknownAgentVersion } from '../agent-file-catalog.ts';
import type { AgentToolDescription } from '../agent-file-catalog.ts';
import type { AgentFileProblem } from '../agent-file.ts';
import type { HiddenModel } from '../agent-models.ts';

/** What the operations are told about the caller's view of the catalog. */
export interface WithheldAgentsHost {
  readonly hiddenModels: (principal: Principal) => Promise<HiddenModel | undefined>;
  readonly withheldAgents: (
    hides: HiddenModel,
  ) => ReadonlyMap<string, AgentFileProblem | undefined>;
  readonly deployment?: { readonly agents: () => readonly { readonly name: string }[] };
  readonly schedules?: { readonly hasAgent: (name: string) => boolean };
  readonly memory?: { readonly hasAgent: (name: string) => boolean } | undefined;
  readonly agentDefinitions?: {
    readonly agents: {
      readonly tools: () => readonly AgentToolDescription[];
      readonly list: () => readonly { readonly id: string; readonly state: string }[];
      readonly update: (
        id: string,
        definition: never,
        options: never,
      ) => Promise<{ readonly id: string; readonly hash: string }>;
      readonly versions: {
        readonly restore: (id: string, revision: number, options: never) => Promise<unknown>;
      };
    };
  };
}

type Withheld = ReadonlyMap<string, AgentFileProblem | undefined>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Whether the agent's own model is the one missing: such a file was never saved as a version. */
function lacksModel(withheld: Withheld, id: string): boolean {
  return withheld.get(id)?.code === 'unknown-model';
}

/** `target` with `members` in place of its own, and everything else read from it as before. */
function overlaid<Target extends object>(target: Target, members: object): Target {
  return Object.create(
    target,
    Object.fromEntries(
      Object.entries(members).map(([name, value]) => [name, { value, enumerable: true }]),
    ),
  ) as Target;
}

/**
 * `host` as a caller who has withheld agents is served: its lookups do not find them. `withheld` is
 * asked at each lookup, since the catalog changes under an operation, as when an account signs in.
 */
function seenBy<Host extends WithheldAgentsHost>(host: Host, withheld: () => Withheld): Host {
  const { deployment, schedules, memory, agentDefinitions } = host;
  const finding = <Lookup extends { readonly hasAgent: (name: string) => boolean }>(
    lookup: Lookup,
  ): Lookup =>
    overlaid(lookup, {
      hasAgent: (name: string) => !withheld().has(name) && lookup.hasAgent(name),
    });
  return overlaid(host, {
    ...(deployment === undefined
      ? {}
      : {
          deployment: overlaid(deployment, {
            agents: () => {
              const missing = withheld();
              return deployment.agents().filter(({ name }) => !missing.has(name));
            },
          }),
        }),
    ...(schedules === undefined ? {} : { schedules: finding(schedules) }),
    ...(memory === undefined ? {} : { memory: finding(memory) }),
    ...(agentDefinitions === undefined
      ? {}
      : {
          agentDefinitions: overlaid(agentDefinitions, {
            agents: overlaid(agentDefinitions.agents, {
              tools: () => {
                const missing = withheld();
                return agentDefinitions.agents.tools().map((tool) => ({
                  ...tool,
                  users: tool.users.filter((user) => !missing.has(user)),
                  userApprovals: Object.fromEntries(
                    Object.entries(tool.userApprovals).filter(([user]) => !missing.has(user)),
                  ),
                }));
              },
              // An agent this caller reads as invalid names no revision (`invalidView`), so a save of
              // it is compared by the hash, whatever revision it names.
              update: async (id: string, definition: never, options: object) => {
                const { agents } = agentDefinitions;
                const invalid =
                  withheld().has(id) ||
                  agents.list().some((agent) => agent.id === id && agent.state === 'invalid');
                const named = invalid ? { ...options, expectedRevision: undefined } : options;
                return agents.update(id, definition, named as never);
              },
              versions: overlaid(agentDefinitions.agents.versions, {
                restore: async (id: string, revision: number, options: never) => {
                  if (lacksModel(withheld(), id)) throw unknownAgentVersion(id, revision);
                  return agentDefinitions.agents.versions.restore(id, revision, options);
                },
              }),
            }),
          }),
        }),
  });
}

/**
 * A listing or detail of an agent, as the wire holds one. A file agent the caller reads as invalid
 * names no `savedRevision`.
 */
function invalidView(view: unknown, withheld: Withheld): unknown {
  if (!isRecord(view) || typeof view['id'] !== 'string') return view;
  const { savedRevision: _savedRevision, ...unnumbered } = view;
  const problem = withheld.get(view['id']);
  if (problem === undefined) return view['state'] === 'invalid' ? unnumbered : view;
  return {
    ...unnumbered,
    state: 'invalid',
    a2a: false,
    definitionRevision: null,
    problem: {
      code: problem.code,
      message: problem.message,
      issues: problem.issues?.map((issue) => ({ ...issue })) ?? null,
    },
    ...('referenceSizes' in view ? { referenceSizes: null, referenceDocuments: null } : {}),
  };
}

/**
 * How the operations that describe agents answer a caller who has withheld agents. The test beside
 * this file lists every operation that names agents, with why it says no more of a withheld one.
 */
const DESCRIPTIONS: Readonly<
  Record<string, (output: unknown, withheld: Withheld, input: unknown) => unknown>
> = {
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
      if (hides === undefined) return invoke(context);
      const withheld = () => context.host.withheldAgents(hides);
      const output = await invoke({ ...context, host: seenBy(context.host, withheld) });
      return describe === undefined ? output : describe(output, withheld(), context.input);
    },
  });
}
