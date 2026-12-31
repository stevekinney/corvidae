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
    ...('referenceSizes' in view ? { referenceSizes: null, referenceDocuments: null } : {}),
  };
}

/** How the operations that describe agents answer a caller who has withheld agents. */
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

/**
 * Every operation whose answer names agents, and why it says no more of a withheld agent than of one
 * whose model the deployment doesn't have. A test fails for one that isn't here, so an operation
 * added later is judged before it is served:
 *
 * - `catalog`: it reads the agents through the view above, which leaves withheld ones out.
 * - `definition`: its answer is one of the descriptions above.
 * - `record`: it names the agent that work or a saved record was made with. What that agent can do
 *   now is no part of it. A feed names them so too: the one event that says which agents changed is
 *   on the operator's feed, and a hook is told it as its owner sees it.
 * - `request`: it repeats the identifier it was given, or answers for a write the view above judges.
 */
export const OPERATIONS_NAMING_AGENTS: Readonly<
  Record<string, 'catalog' | 'definition' | 'record' | 'request'>
> = {
  'bureau.deployment.get': 'catalog',
  'bureau.agents.list': 'catalog',
  'bureau.agents.models': 'catalog',
  'bureau.agents.catalog': 'catalog',
  'bureau.agents.definitions.list': 'definition',
  'bureau.agents.definitions.get': 'definition',
  'bureau.agents.versions.list': 'definition',
  'bureau.agents.definitions.revisions': 'record',
  'bureau.agents.overrides.get': 'record',
  'bureau.agents.references': 'request',
  'bureau.agents.definitions.renameimpact': 'request',
  'bureau.agents.definitions.create': 'request',
  'bureau.agents.definitions.update': 'request',
  'bureau.agents.definitions.addreference': 'request',
  'bureau.agents.definitions.rename': 'request',
  'bureau.agents.definitions.delete': 'request',
  'bureau.agents.definitions.duplicate': 'request',
  'bureau.agents.versions.restore': 'request',
  'bureau.agents.overrides.update': 'request',
  'bureau.agents.disable': 'request',
  'bureau.agents.enable': 'request',
  'bureau.agents.try': 'request',
  'bureau.checks.list': 'record',
  'bureau.contexts.get': 'record',
  'bureau.contexts.list': 'record',
  'bureau.contexts.share.status': 'record',
  'bureau.goals.create': 'request',
  'bureau.goals.get': 'record',
  'bureau.goals.list': 'record',
  'bureau.health.attention': 'record',
  'bureau.notifications.list': 'record',
  'bureau.reviews.get': 'record',
  'bureau.reviews.list': 'record',
  'bureau.schedules.create': 'request',
  'bureau.schedules.get': 'record',
  'bureau.schedules.list': 'record',
  'bureau.tasks.cancel': 'record',
  'bureau.tasks.get': 'record',
  'bureau.tasks.inspect': 'record',
  'bureau.tasks.list': 'record',
  'bureau.workflows.get': 'record',
  'bureau.workflows.list': 'record',
  'bureau.workflows.runs.get': 'record',
  'bureau.workflows.runs.list': 'record',
  'bureau.events': 'record',
  'bureau.tasks.events': 'record',
  'operative.runs.events': 'record',
  'bureau.settings.events': 'record',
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
