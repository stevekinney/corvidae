/**
 * The paired Workers as agent files see them (COR-3670): whether the Worker a file names can be
 * used, who may read that it exists, and which ones a person may choose from.
 *
 * Bureau asks for a file's standing while it reads files, which can't wait, so the `active` pairings
 * are held here and read again whenever something may have changed: a session or an access at this
 * host, a renewal of the process lease (another host over the same storage says nothing), each
 * request that decides what its caller may see, and each start once a file names a Worker. A reading that differs has every agent file judged
 * again. None of it changes a file.
 *
 * This decides what is shown and saved. Whether a run may spend is decided again at each of its
 * steps, from the stored rows (`worker-model-step.ts`).
 *
 * @module worker-agent
 */

import { defineOperation, type Principal } from '@lostgradient/backchannel';
import {
  approvalChangesOf,
  authorizeWorkspaceClass,
  mayEditAgents,
  ownerOfPrincipal,
  type BureauOptions,
} from '@lostgradient/bureau';
import { z } from 'zod';

import { everyoneIn } from './run-people.ts';
import type { ActivePairing } from './worker-enrollment.ts';
import { workerPresenceSchema } from './worker-presence.ts';

type WorkerFileAgents = NonNullable<BureauOptions['workerFileAgents']>;
type Choice = Parameters<WorkerFileAgents['standing']>[0];
type HidesModel = NonNullable<
  Awaited<ReturnType<NonNullable<BureauOptions['hiddenModelsOfOwner']>>>
>;

type HostWorkerAgentsOptions = {
  /** Whether more than one person may use this host. */
  readonly shared: boolean;
  /** The `active` pairings now. */
  readonly active: () => Promise<readonly ActivePairing[]>;
  readonly generateOn: WorkerFileAgents['generate'];
  /** Has every agent file judged again. */
  readonly judgeAgain: () => Promise<void>;
  /** What else is withheld from a caller, and from whoever a run or a schedule belongs to. */
  readonly hiddenModels: (principal: Principal) => Promise<HidesModel | undefined>;
  readonly hiddenModelsOfOwner: (owner: string) => Promise<HidesModel | undefined>;
};

const choices = z.strictObject({
  workers: z.array(
    z.strictObject({
      installationId: z.string(),
      label: z.string(),
      state: z.enum(['connected', 'draining', 'offline', 'never-connected']),
      connections: workerPresenceSchema.shape.connections,
    }),
  ),
});

/** What an editor offers of one Worker. */
function choiceOf({ installationId, label, presence }: ActivePairing) {
  const { state, lastSeenAt, connections } = presence;
  return {
    installationId,
    label,
    state: state === 'offline' && lastSeenAt === undefined ? ('never-connected' as const) : state,
    connections,
  };
}

/** The paired Workers of one host, for its agent files. */
export function createHostWorkerAgents(options: HostWorkerAgentsOptions) {
  /** `undefined` until the first reading. */
  let held: ReadonlyMap<string, ActivePairing> | undefined;
  let revision = 1;
  let asked = 0;
  let applied = 0;
  let stopped = false;
  /** Whether Bureau has asked about a Worker, which it does for each file that names one. */
  let named = false;
  let judging: Promise<void> = Promise.resolve();

  /** Reads the pairings, unless a reading that began later has already answered. */
  async function read(): Promise<void> {
    asked += 1;
    const turn = asked;
    const pairings = await options.active();
    if (stopped || turn < applied) return;
    applied = turn;
    const next = new Map(pairings.map((pairing) => [pairing.installationId, pairing]));
    if (held !== undefined && Bun.deepEquals([...held], [...next])) return;
    held = next;
    revision += 1;
    judging = judging.then(() => options.judgeAgain()).catch(() => undefined);
  }

  /** Settles once every agent file says what this reading says. A failed one leaves the last. */
  async function refresh(): Promise<void> {
    if (stopped) return;
    try {
      await read();
    } catch {
      return;
    }
    await judging;
  }

  const ownedBy = (owner: string | undefined) => (installationId: string) =>
    owner !== undefined && held?.get(installationId)?.owner === owner;

  /**
   * `rest`, and the rows of every Worker `owner` didn't pair. One that doesn't exist is withheld
   * with them, so nothing tells the two apart.
   */
  function withheldFrom(
    owner: string | undefined,
    rest: HidesModel | undefined,
  ): HidesModel | undefined {
    const mine = ownedBy(owner);
    if (rest === undefined && held !== undefined && [...held.keys()].every(mine)) return undefined;
    return (row) =>
      row.worker === undefined ? rest?.(row) === true : !mine(row.worker.installation);
  }

  const workerFileAgents: WorkerFileAgents = {
    revision: () => revision,
    standing(choice: Choice) {
      named = true;
      // Nothing is known yet, which is not a removal.
      if (held === undefined) return undefined;
      const pairing = held.get(choice.installationId);
      // Not knowing whether its owner is still an administrator is no removal either.
      if (pairing === undefined || pairing.standing === 'not-administrator')
        return 'worker-not-paired';
      const { presence } = pairing;
      // Only a Worker that is connected says what it offers now. A run waits for any other.
      if (presence.state !== 'connected') return undefined;
      const offered = presence.connections.find(({ id }) => id === choice.connection);
      return offered?.billing === choice.billing && offered.models.includes(choice.model)
        ? undefined
        : 'worker-choice-not-offered';
    },
    onlyOwnersWords: () => options.shared,
    // Nobody else's words are in a one-person home. In any other, the step refuses a run that
    // somebody else shaped, or may have (`worker-model-step.ts`), so its file says so first.
    runsWordsOf: ({ installationId }, author) =>
      !options.shared ||
      (author !== undefined && (held === undefined || held.get(installationId)?.owner === author)),
    // What the step asks of the stored run, asked of a run before there is one.
    answersFor({ installationId }, owner, shapedBy) {
      const everyone = everyoneIn(options.shared, owner, shapedBy, []);
      if (everyone === undefined) return false;
      const paired = held?.get(installationId)?.owner;
      return held === undefined || everyone.every((person) => person === paired);
    },
    generate: options.generateOn,
  };

  return {
    workerFileAgents,
    refresh,
    /** For `BureauHandlerOptions.hiddenModels`. */
    hiddenModels: async (principal: Principal): Promise<HidesModel | undefined> => {
      const [rest] = await Promise.all([options.hiddenModels(principal), refresh()]);
      return withheldFrom(ownerOfPrincipal(principal), rest);
    },
    /**
     * The same for whoever a run belongs to. Every start asks this, before anything is stored, so
     * it waits for a reading only where an agent file names a Worker.
     */
    hiddenModelsOfOwner: async (owner: string): Promise<HidesModel | undefined> => {
      const [rest] = await Promise.all([
        options.hiddenModelsOfOwner(owner),
        named ? refresh() : undefined,
      ]);
      return withheldFrom(owner, rest);
    },
    operations: [
      defineOperation({
        name: 'interborough.workers.choices',
        summary: 'List the Workers the caller paired, and what an agent file may choose on each.',
        unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
        access: { kind: 'authenticated' },
        mcpExposable: false,
        discoverable: true,
        transports: {
          http: false,
          jsonRpcHttp: true,
          jsonRpcWebSocket: false,
          jsonRpcStdio: false,
        },
        behavior: { kind: 'read' as const },
        destructive: false,
        authorize: async ({ principal }: { readonly principal: Principal }) =>
          authorizeWorkspaceClass('private-owned', principal),
        producibleFaults: ['InvalidParams', 'Forbidden', 'Unavailable'],
        inputSchema: z.strictObject({}),
        outputSchema: choices,
        invoke: async ({ principal }) => {
          if (!mayEditAgents(principal))
            throw { code: 'Forbidden' as const, message: 'Not allowed', data: {} };
          // Only a person chooses a Worker, so any other caller has none to choose from.
          if (approvalChangesOf(principal) === 'stricter') return { workers: [] };
          const owner = ownerOfPrincipal(principal);
          try {
            const pairings = await options.active();
            return {
              workers: pairings.filter((pairing) => pairing.owner === owner).map(choiceOf),
            };
          } catch {
            throw {
              code: 'Unavailable' as const,
              message: 'Worker enrollment is unavailable.',
              data: {},
            };
          }
        },
      }),
    ],
    /** The host stops: nothing is read or judged again. */
    async close(): Promise<void> {
      stopped = true;
      await judging;
    },
  };
}
