/**
 * E2E-only host bootstrap. `playwright.config.ts`'s `webServer` runs this directly
 * (`bun tests/e2e/e2e-server.ts`).
 *
 * It builds the application, then starts the real host (`src/host/host.ts`) in a scratch state
 * directory on a fixed port, with the console's seeded fixtures (`fixtures/workflows.ts`,
 * append-only, read here rather than mutated) registered on the engine behind the Engine
 * console. One process serves the built application, the engine API, and a Bureau, so every
 * request acts as `anonymous:local` and the specs need no credential.
 *
 * It also registers one `RemoteWorker` under `E2E_DEPLOYMENT_NAME` so the Workers → Fleet
 * overview surface has a real deployment group to drain (flow (e)). It advertises
 * `order-processing`'s `chargeCard` activity, already registered on the engine, but nothing ever
 * dispatches a task to it, so it is present purely as fleet inventory, never doing real work. The
 * worker connects through the host's public origin, as any other worker would.
 *
 * The fixtures start workflows after the host is listening, so their lifecycle events land in the
 * fleet feed's replay buffer exactly as a workflow started after boot would.
 */
import { principalFromApiKey } from '@lostgradient/backchannel';
import { openBungalow } from '@lostgradient/bungalow';
import { BUREAU_SCOPES, type BureauOwnTools, type WorkspaceMembership } from '@lostgradient/bureau';
import { createAgent, stopWhen, type GenerateFunction } from '@lostgradient/operative';
import { MemoryStorage } from '@lostgradient/storage';
import { exitWhenOrphaned } from '@lostgradient/testing/exit-when-orphaned';
import {
  AUTHORIZATION_SCOPES,
  createWorkflowLogStore,
  Engine,
  LongPollWorker,
  RemoteWorker,
} from '@lostgradient/weft';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { seedDynamicSources } from '~/fixtures/dynamic-sources.ts';
import { SAMPLE_TIME_ZONE } from '~/fixtures/sample-now.ts';
import { seedSampleWorld } from '~/fixtures/sample-world-seed.ts';
import { seedWorkflowRevisions } from '~/fixtures/workflow-revisions.ts';
import { seed, workflows } from '~/fixtures/workflows.ts';
import { browserStartupDiagnostics } from '~/scripts/browser-startup-diagnostics.ts';
import { buildApplication, PACKAGE_DIRECTORY } from '~/scripts/build.ts';
import { browserQualification } from '~/scripts/environment-configuration.ts';
import { readSourceInfo, UNKNOWN_COMMIT } from '~/src/host/build-info.ts';
import { bindHome, enableDemoPlugin } from '~/src/host/demo-plugin-home.ts';
import { processEnvironment } from '~/src/host/environment-configuration.ts';
import { startHost, type Host } from '~/src/host/host.ts';
import { workspacePlugins } from '~/src/host/plugins.ts';
import { fakeProvider, writeProviderHome } from '~/src/host/stub-provider.ts';
import { serveProblem } from '~/src/host/supervisor.ts';
import {
  createAccessProviderResolver,
  REVIEW_REMEMBER_TOOL,
  reviewRememberTool,
} from './access-provider.ts';
import { createBarrier, createBarrierAgents } from './barrier-agent.ts';
import { startCodexChatHost } from './codex-chat-host.ts';
import { startFakePlan } from './codex-chat-plan.ts';
import { CODEX_DELEGATION_AGENT, codexDelegationAgent } from './codex-delegation-agent.ts';
import { startConnectHost, type ConnectHost } from './connect-host.ts';
import {
  E2E_BARRIER_PORT,
  E2E_BASE_URL,
  E2E_BUREAU_PORT,
  E2E_CANCELLATION_GRACE_PERIOD_MS,
  E2E_CANCELLING_TASK_OPERATION_ID,
  E2E_CHAT_SHARING_PORT,
  E2E_CONNECT_PORT,
  E2E_DEPLOYMENT_NAME,
  E2E_FIRST_RUN_PORT,
  E2E_FLEET_WORKER_ID,
  E2E_JOURNEY_PORT,
  E2E_LOCKED_SETTING,
  E2E_LONG_POLL_BUILD_ID,
  E2E_LONG_POLL_DEPLOYMENT_NAME,
  E2E_LONG_POLL_QUEUE,
  E2E_PLUGIN_PAGES_PORT,
  E2E_PORT,
  E2E_RECONNECT_GRACE_PERIOD_MS,
  E2E_SHOWCASE_PORT,
  E2E_SHOWCASE_URL,
  E2E_TASK_OPERATION_ID,
  isBindCollision,
} from './e2e-constants.ts';

import {
  captureDisplayClock,
  fixtureEngineClock,
  sampleWorldSeedClock,
} from './capture-host-clock.ts';
import { withDeterministicRunIds } from './deterministic-run-ids.ts';
import { createEchoAgents } from './echo-agent.ts';
import {
  createFailingAgents,
  EXPLAINER_AGENT_NAME,
  failureExplainerAgent,
} from './failure-explanation-agents.ts';
import { createJourneyProviderResolver, createRecallAgents } from './journey-agent.ts';
import {
  seedCancellationRequest,
  seedLedgerEvidence,
  seedQueuedTaskEvidence,
} from './ledger-evidence-seed.ts';
import { createModelAgents } from './model-agents.ts';
import { pagePanelPlugins } from './page-panel-plugins.ts';
import { createQuestionAgents } from './question-agents.ts';
import { createRegenerationProofAgent } from './regeneration-proof-agent.ts';
import { SEEDED_WORKFLOW_FILES } from './seeded-workflow-files.ts';
import { createShowcaseEditableAgent } from './showcase-editable-agent.ts';
import { seedSkills } from './skills-seed.ts';
import { createTextEchoAgents } from './text-echo-agent.ts';
import { seedToolSources, startToolSourceServers } from './tool-sources-seed.ts';
import { seedVersionedRuns } from './versioned-run-seed.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const source = readSourceInfo(PACKAGE_DIRECTORY);
const startup = browserStartupDiagnostics(
  source,
  { main: E2E_BASE_URL, showcase: E2E_SHOWCASE_URL },
  (line) => void process.stderr.write(line),
);
const reportStartupPhase = startup.phase;
let startupComplete = false;
process.on('uncaughtExceptionMonitor', (error) => {
  if (startupComplete) return;
  startup.interrupted('server failed');
  if (isBindCollision(error)) {
    process.stderr.write('INTERBOROUGH_E2E_STARTUP_BIND_COLLISION\n');
  }
});
let startupCleanupPromise: Promise<void> | undefined;
const startupCleanup: Array<() => Promise<void>> = [];
const startupInFlight = new Set<Promise<unknown>>();
const trackStartupPromise = <T>(promise: Promise<T>): Promise<T> => {
  startupInFlight.add(promise);
  return promise;
};
const cleanupStartup = (): Promise<void> => {
  startupCleanupPromise ??= (async () => {
    await Promise.allSettled(startupInFlight);
    await Promise.allSettled(
      startupCleanup
        .slice()
        .toReversed()
        .map((cleanup) => cleanup()),
    );
  })();
  return startupCleanupPromise;
};
let startupSignal: NodeJS.Signals | undefined;
const handleStartupSignal = (signal: NodeJS.Signals): void => {
  if (startupComplete) return;
  startupSignal ??= signal;
  startup.interrupted(signal);
  void cleanupStartup().then(() => process.exit(1));
};
process.on('SIGINT', handleStartupSignal);
process.on('SIGTERM', handleStartupSignal);
// A Playwright run killed outright never sends SIGTERM, and ten of these hosts were found running
// days later. Once an ancestor is gone this process sends itself SIGTERM, so the handler above, or
// `shutDown` once startup is complete, stops every host and removes the scratch directory.
exitWhenOrphaned();

// The directory's name reaches the page (Health, Workers and Settings show the database path), so a
// random `mkdtemp` suffix made two captures of one revision differ (COR-3148). It is named by the
// host's port instead: each Playwright worker's host has its own port (`INTERBOROUGH_E2E_PORT`,
// nine apart), so no two workers share a directory, and a directory a killed run left behind is
// cleared before this run writes into it.
const scratch = join(tmpdir(), `interborough-e2e-${String(E2E_PORT)}`);
await rm(scratch, { recursive: true, force: true });
await mkdir(scratch, { recursive: true });
const preparedBuild = processEnvironment()['INTERBOROUGH_E2E_BUILD_DIRECTORY'] || undefined;
const buildDirectory = preparedBuild ?? join(scratch, 'build');
if (preparedBuild === undefined) {
  // Direct Playwright invocations still build their own application.
  reportStartupPhase('building-application');
  await buildApplication({ outdir: buildDirectory, source });
  reportStartupPhase('application-built');
} else {
  reportStartupPhase('verifying-application-build');
  if (source.commit === UNKNOWN_COMMIT) throw new Error('Cannot identify the browser checkout.');
  const problem = serveProblem(buildDirectory, PACKAGE_DIRECTORY);
  if (problem !== undefined) throw new Error(problem);
  reportStartupPhase('application-build-verified');
}

// The host's model catalog holds a model, so the agent editor can save an agent: the home names the
// `anthropic` provider with a fixture key in its secrets, and the provider path runs against a fake
// client that answers with a fixed reply. No model is called and no real key is read.
const home = join(scratch, 'home');
// A home that is written to before its host starts is given its deployment identity first.
await bindHome(home);
// Two models, so a spec can change an agent's model and save it.
await writeProviderHome(home, ['sonnet', 'claude-haiku-4-5']);
// Executable skills in two sources, one trusted and one not (`skills-support.ts`).
await seedSkills(home);
// Saved tool sources (`tool-sources-seed.ts`): an MCP server and an OpenAPI service that load, one
// behind OAuth that waits for a sign-in, and one that fails. They load when the host starts.
const toolSourceServers = await startToolSourceServers();
startupCleanup.push(() => toolSourceServers.stop());
await seedToolSources(home, toolSourceServers);
// The scripted agents the specs talk to (`demo:assistant`, `demo:tool-runner`, and the rest) come
// from the demo plugin, which is off by default, so the home turns it on. It goes last because it
// merges into the `configuration.json` the lines above wrote.
await enableDemoPlugin(home);
const provider = fakeProvider('This reply comes from the end-to-end provider stub.');

const CHAT_PROOF_PARENT = 'e2e:chat-proof-parent';
const CHAT_PROOF_CHILD = 'e2e:workflow-reviewer';

type ChatProofBarrier = {
  wait(runId: string, signal?: AbortSignal): Promise<void>;
  waiting(runId: string): boolean;
  release(runId: string): boolean;
};

function createChatProofBarrier(): ChatProofBarrier {
  const waiting = new Map<string, () => void>();
  return {
    wait(runId, signal) {
      if (signal?.aborted)
        return Promise.reject(new Error('The chat-proof barrier step was aborted.'));
      return new Promise<void>((resolve, reject) => {
        const release = (): void => {
          signal?.removeEventListener('abort', abort);
          waiting.delete(runId);
          resolve();
        };
        const abort = (): void => {
          waiting.delete(runId);
          reject(new Error('The chat-proof barrier step was aborted.'));
        };
        waiting.get(runId)?.();
        waiting.set(runId, release);
        signal?.addEventListener('abort', abort, { once: true });
      });
    },
    waiting: (runId) => waiting.has(runId),
    release(runId) {
      const release = waiting.get(runId);
      if (release === undefined) return false;
      release();
      return true;
    },
  };
}

const chatProofBarrier = createChatProofBarrier();
let chatProofBureau: Host['bureau'] | undefined;

const chatProofReviewer = createAgent({
  name: CHAT_PROOF_CHILD,
  description: 'Reviews the fixture workflow.',
  generate: (async ({ runId, signal }) => {
    if (runId === undefined) throw new Error('The chat-proof reviewer needs a run id.');
    await chatProofBarrier.wait(runId, signal);
    return { content: 'The fixture workflow is healthy.', toolCalls: [] };
  }) satisfies GenerateFunction,
});

const chatProofParent = createAgent({
  name: CHAT_PROOF_PARENT,
  description: 'Dispatches a workflow review to a specialist.',
  generate: (async ({ runId }) => {
    if (runId === undefined || chatProofBureau === undefined) {
      throw new Error('The chat-proof parent is missing its Bureau run context.');
    }
    const childRunId = `e2e-chat-proof-child-${runId}`;
    const started = await chatProofBureau.children.dispatch({
      parentRunId: runId,
      childRunId,
      agentName: CHAT_PROOF_CHILD,
      input: 'Review the fixture workflow.',
    });
    if (started.outcome !== 'started' && started.outcome !== 'duplicate') {
      throw new Error(`The chat-proof child did not start: ${started.outcome}`);
    }
    const settled = await chatProofBureau.children.wait({ parentRunId: runId, childRunId });
    if (settled.outcome !== 'settled') {
      throw new Error(`The chat-proof child did not settle: ${settled.outcome}`);
    }
    return { content: 'The workflow review is complete.', toolCalls: [] };
  }) satisfies GenerateFunction,
});

const workflowRevisionAgent = (tools: BureauOwnTools) =>
  createAgent({
    name: 'workflow-revision',
    description: 'Proposes a scripted workflow revision for Chat review.',
    tools: {
      'bureau:workflows-get': tools['bureau:workflows-get']!,
      'bureau:workflows-propose-update': tools['bureau:workflows-propose-update']!,
    },
    generate: (async ({ conversation }) => {
      const messages = conversation.getMessages();
      const opener = messages.find((message) => message.role === 'user');
      const content = typeof opener?.content === 'string' ? opener.content : '';
      const id = 'cor-2034-chat-workflow';
      const calls = messages.filter((message) => message.toolCall !== undefined).length;
      const read = messages.findLast((message) => message.toolResult !== undefined);
      const readContent = read?.toolResult?.content;
      const currentHash = (() => {
        if (typeof readContent === 'object' && readContent !== null) {
          const direct = Reflect.get(readContent, 'hash');
          if (typeof direct === 'string') return direct;
        }
        const serialized =
          typeof readContent === 'string' ? readContent : JSON.stringify(readContent);
        if (serialized === undefined) return undefined;
        try {
          const parsed: unknown = JSON.parse(serialized);
          return typeof parsed === 'object' &&
            parsed !== null &&
            typeof Reflect.get(parsed, 'hash') === 'string'
            ? Reflect.get(parsed, 'hash')
            : undefined;
        } catch {
          return undefined;
        }
      })();
      if (calls === 1) {
        if (typeof currentHash !== 'string')
          return { content: 'The workflow could not be read.', toolCalls: [] };
        const stale = /stale:([^\s]+)/.exec(content)?.[1] ?? currentHash;
        const invalid = content.includes('invalid');
        const noChange = content.includes('no-change');
        const longValues = content.includes('long-values');
        const singleChange = content.includes('single-change');
        const currentDefinition = (() => {
          try {
            const parsed = JSON.parse(
              typeof readContent === 'string' ? readContent : JSON.stringify(readContent),
            ) as unknown;
            const text =
              isRecord(parsed) && typeof parsed['text'] === 'string' ? parsed['text'] : undefined;
            return text === undefined ? undefined : (JSON.parse(text) as Record<string, unknown>);
          } catch {
            return undefined;
          }
        })();
        const definition =
          noChange && currentDefinition !== undefined
            ? Object.fromEntries(
                Object.entries(currentDefinition).filter(([key]) => key !== 'name'),
              )
            : singleChange && currentDefinition !== undefined
              ? {
                  ...Object.fromEntries(
                    Object.entries(currentDefinition).filter(([key]) => key !== 'name'),
                  ),
                  trigger: {
                    ...(isRecord(currentDefinition['trigger']) ? currentDefinition['trigger'] : {}),
                    name: 'single-change',
                  },
                }
              : {
                  trigger: invalid ? { kind: 'webhook' } : { kind: 'signal', name: 'approved' },
                  steps: [
                    {
                      kind: 'activity',
                      handler: 'agent',
                      title: 'Write the revised digest',
                      input: {
                        agent: 'demo:assistant',
                        message: longValues
                          ? 'Write the revised digest with this deliberately long value: '.repeat(8)
                          : 'Write the revised digest.',
                      },
                    },
                  ],
                };
        return {
          content: '',
          toolCalls: [
            {
              id: 'cor-2034-workflow-proposal',
              name: 'bureau__workflows-propose-update',
              arguments: {
                id,
                expectedHash: stale,
                ...definition,
              },
            },
          ],
        };
      }
      if (calls > 1)
        return { content: 'The workflow revision is ready for review.', toolCalls: [] };
      return {
        content: '',
        toolCalls: [
          { id: 'cor-2034-workflow-read', name: 'bureau__workflows-get', arguments: { id } },
        ],
      };
    }) satisfies GenerateFunction,
    stopWhen: stopWhen.noToolCalls(),
  });

// Three workflow files, in the directory the Bureau reads at start (`26-workflows.spec.ts`): one
// that loads and is started by a schedule, one started by a signal whose one step waits for another,
// and one the Bureau cannot use. Each is written as a person would write it, by hand.
const workflowDirectory = join(home, 'workflows');
await mkdir(workflowDirectory, { recursive: true });
for (const [name, document] of Object.entries(SEEDED_WORKFLOW_FILES)) {
  await writeFile(
    join(workflowDirectory, `${name}.json`),
    `${JSON.stringify(document, null, 2)}\n`,
  );
}

// The fixtures run on an engine of their own over memory storage, as they always have. Sharing the
// Bureau's database would put two engines' timers and ownership claims on one set of keys, which
// the fixtures' own sleeps and restarts would trip over.
function createFixtureEngine() {
  // The run page shows the lines a run logged, so the engine keeps them (as the host's own does).
  const storage = new MemoryStorage();
  // In a design-review capture the engine stamps its runs on the sample world's clock, as the
  // browser reads it, so the time a seeded run shows is the same on every boot (COR-3148).
  const getNow = fixtureEngineClock();
  const logs = createWorkflowLogStore(storage, { getNow });
  return Engine.create({ workflows, storage, getNow, onLog: logs.sink, workflowLogs: logs });
}

// The host takes any engine; the fixtures want the typed one, so it is kept as it is created.
let fixtureEngine: Awaited<ReturnType<typeof createFixtureEngine>> | undefined;
// Two agents whose first step waits until a spec releases it (`barrier-agent.ts`), added
// beside the seeded ones. Every chat case that needs a run still in progress uses them. A third,
// the image echo (`echo-agent.ts`), takes an attached image and sends it back. Two more, the text echoes
// (`text-echo-agent.ts`), answer with what they were sent, so a memory spec can store a memory that
// is its own. Two more again (`question-agents.ts`) ask the person more than one thing.
const barrier = createBarrier();
// In a capture the story's clock stands still while it is seeded, and runs on once the seed is done.
const showcaseSeedClock = sampleWorldSeedClock();
const showcaseStartup = trackStartupPromise(
  seedSampleWorld(join(scratch, 'showcase-home'), {
    ...(showcaseSeedClock === undefined ? {} : { realNow: showcaseSeedClock.now }),
    ownership: { root: scratch, owner: join(import.meta.dir, '../../../..') },
    host: { port: E2E_SHOWCASE_PORT, buildDirectory },
    beforeProviderKeyRemoved: createShowcaseEditableAgent,
    // Each step of the story is a phase of its own, so a seed that never settles leaves the step
    // it stopped on as the last showcase line of the startup log (COR-2632).
    onStep: (step) => reportStartupPhase(`showcase: ${step}`),
  }).then(({ host: started }) => {
    showcaseSeedClock?.thaw();
    startupCleanup.push(() => started.close());
    reportStartupPhase('showcase-ready');
    return started;
  }),
);
// In a capture the times this host shows in a chat hold still; otherwise it has no such clock.
const hostDisplayClock = captureDisplayClock();
const host = await startHost({
  ...(hostDisplayClock === undefined ? {} : { displayClock: hostDisplayClock }),
  extraTools: { [REVIEW_REMEMBER_TOOL]: reviewRememberTool },
  extraAgents: {
    agents: {
      ...createBarrierAgents(barrier),
      ...createEchoAgents(),
      ...createTextEchoAgents(),
      ...createQuestionAgents(hostDisplayClock?.now),
      ...createModelAgents(),
      ...createRegenerationProofAgent(hostDisplayClock),
      ...createFailingAgents(),
      [CODEX_DELEGATION_AGENT]: codexDelegationAgent(() => host.bureau, scratch, hostDisplayClock),
    },
    withBureauTools: {
      'workflow-revision': workflowRevisionAgent,
      [EXPLAINER_AGENT_NAME]: failureExplainerAgent,
    },
  },
  environment: { INTERBOROUGH_HOME: home },
  // A chat whose first message carries an access marker is scripted to call a tool (`access-provider.ts`).
  resolveProviderGenerate: createAccessProviderResolver(provider.resolver),
  // One setting the deployment holds to its code option, so the settings page's locked state is
  // exercised against the real Bureau (`settings.spec.ts`). It is a `restart` key nothing else reads.
  settings: { locked: { [E2E_LOCKED_SETTING]: 'deployment' } },
  // The clean-up's nightly time is named in the host's zone, which defaults to the process's: on a
  // UTC runner that reads "GMT+00:00", not a zone's name (COR-2412). The sample zone holds it still.
  nightlyCleanUp: { timeZone: SAMPLE_TIME_ZONE },
  port: E2E_PORT,
  buildDirectory,
  createConsoleEngine: async () => {
    fixtureEngine = await createFixtureEngine();
    return fixtureEngine;
  },
  engineServer: {
    cancellationGracePeriodMs: E2E_CANCELLATION_GRACE_PERIOD_MS,
    workerReconnectGracePeriodMs: E2E_RECONNECT_GRACE_PERIOD_MS,
  },
});
startupCleanup.push(() => host.close());
if (fixtureEngine === undefined) throw new Error('The host did not create the console engine.');
const engine = fixtureEngine;
const { server } = host;
chatProofBureau = host.bureau;
// The demo plugin seeds the schedule and the goal in `start`, which `startHost` does not wait
// for, and the specs read both as soon as the server says it is listening.
await host.bureau.plugins.ready();

await seed(withDeterministicRunIds(engine));

// Second, deliberately incompatible installed-but-inactive revision of
// `order-processing` (WFT-115) — `07-activate-workflow-revision.spec.ts`
// exercises the Registry → Revisions panel's refused-activation path
// against it. See `fixtures/workflow-revisions.ts`'s module doc; a refusal
// never mutates the active pointer, so this is safe to install once and
// leave here for every spec in this suite.
await seedWorkflowRevisions(engine);

// Two `registerSource()` revisions of `invoice-reconciliation`, neither
// loaded (WFT-116/WFT-165): an engine source with no workflow file, which
// `26-workflows.spec.ts` asserts the Workflows list leaves out.
seedDynamicSources(engine);

const fleetWorker = new RemoteWorker({
  serverUrl: `ws://127.0.0.1:${E2E_PORT}/v1/tasks/default/stream`,
  workerId: E2E_FLEET_WORKER_ID,
  deploymentName: E2E_DEPLOYMENT_NAME,
  buildId: 'e2e-build-1',
  workflows: {
    'order-processing': {
      name: 'order-processing',
      activities: {
        chargeCard: async () => ({ chargeId: 'unused-e2e-fixture-worker' }),
        reserveInventory: async () => {
          throw new Error('seeded inventory outage');
        },
      },
    },
  },
});

await fleetWorker.connect();
startupCleanup.push(async () => {
  await fleetWorker.disconnect();
});
reportStartupPhase('main-host-and-fleet-ready');

// COR-160: one worker on the HTTP long-poll transport, so the Workers surfaces show both
// transports in one fleet. It advertises no workflow and its queue has no task, so it only
// polls and heartbeats, which is the session state the spec reads.
const longPollWorker = new LongPollWorker({
  serverUrl: `http://127.0.0.1:${E2E_PORT}`,
  deploymentName: E2E_LONG_POLL_DEPLOYMENT_NAME,
  buildId: E2E_LONG_POLL_BUILD_ID,
  queue: E2E_LONG_POLL_QUEUE,
  workflows: {},
  pollTimeout: 5_000,
  heartbeatIntervalMs: 2_000,
});
longPollWorker.start();
startupCleanup.push(async () => {
  await longPollWorker.stop();
});
for (let wait = 0; wait < 200 && !longPollWorker.ready; wait += 1) await Bun.sleep(25);
if (!longPollWorker.ready) throw new Error('The E2E long-poll worker did not register.');

await seedQueuedTaskEvidence(server, E2E_TASK_OPERATION_ID);

// COR-124: a leased task on its second, heartbeating attempt, plus requested
// and acknowledged cancellations, all produced by a real worker against this
// server's real task ledger. See `ledger-evidence-seed.ts`.
const ledgerWorkers = await seedLedgerEvidence(server);

// COR-164: two real builds of one deployment, a pinned and an auto-upgrade workflow, and one
// finished run of each, plus a held run still bound to the first build. See `versioned-run-seed.ts`.
const versionedWorkers = await seedVersionedRuns(engine, host.url.origin);

// These hosts have isolated homes and ports, so their startup work can proceed independently.
// Keeping the real fixture behavior while removing the serial dependency avoids making the
// browser harness wait for five unrelated plugin boot sequences in order.
const journeyBarrier = createBarrier();
type SecondaryHost = Host | ConnectHost;
const closeSecondaryHost = async (secondaryHost: SecondaryHost): Promise<void> => {
  if ('close' in secondaryHost) {
    await secondaryHost.close();
  } else {
    await secondaryHost.stop();
  }
};
const trackStartupResource = (resource: SecondaryHost): void => {
  startupCleanup.push(() => closeSecondaryHost(resource));
};

const secondaryResults = await Promise.allSettled([
  (async () => {
    const bureauHome = join(scratch, 'bureau-home');
    await enableDemoPlugin(bureauHome);
    const bureauWorkflowDirectory = join(bureauHome, 'workflows');
    await writeProviderHome(bureauHome);
    await mkdir(bureauWorkflowDirectory, { recursive: true });
    await writeFile(
      join(bureauWorkflowDirectory, 'e2e-digest.json'),
      `${JSON.stringify(SEEDED_WORKFLOW_FILES['e2e-digest'], null, 2)}\n`,
    );
    let started: Host | undefined;
    try {
      started = await startHost({
        extraAgents: {
          agents: {
            [CHAT_PROOF_PARENT]: chatProofParent,
            [CHAT_PROOF_CHILD]: chatProofReviewer,
          },
        },
        environment: { INTERBOROUGH_HOME: bureauHome },
        port: E2E_BUREAU_PORT,
        buildDirectory,
      });
      await started.bureau.plugins.ready();
      chatProofBureau = started.bureau;
      trackStartupResource(started);
      reportStartupPhase('bureau-ready');
      return started;
    } catch (error) {
      await started?.close();
      throw error;
    }
  })(),
  (async () => {
    const journeyHome = join(scratch, 'journey-home');
    await bindHome(journeyHome);
    await writeProviderHome(journeyHome);
    await enableDemoPlugin(journeyHome);
    let started: Host | undefined;
    try {
      started = await startHost({
        extraAgents: {
          agents: {
            ...createBarrierAgents(journeyBarrier),
            ...createEchoAgents(),
            ...createRecallAgents(),
          },
        },
        environment: { INTERBOROUGH_HOME: journeyHome },
        resolveProviderGenerate: createJourneyProviderResolver(
          fakeProvider('This reply comes from the end-to-end provider stub.').resolver,
        ),
        port: E2E_JOURNEY_PORT,
        buildDirectory,
      });
      await started.bureau.plugins.ready();
      trackStartupResource(started);
      reportStartupPhase('journey-ready');
      return started;
    } catch (error) {
      await started?.close();
      throw error;
    }
  })(),
  (async () => {
    const firstRunHome = join(scratch, 'first-run-home');
    await mkdir(firstRunHome, { recursive: true });
    let started: Host | undefined;
    try {
      started = await startHost({
        environment: { INTERBOROUGH_HOME: firstRunHome },
        resolveProviderGenerate: fakeProvider('Hello from the first-run provider stub.').resolver,
        port: E2E_FIRST_RUN_PORT,
        buildDirectory,
      });
      await started.bureau.plugins.ready();
      trackStartupResource(started);
      reportStartupPhase('first-run-ready');
      return started;
    } catch (error) {
      await started?.close();
      throw error;
    }
  })(),
  (async () => {
    const connectHome = join(scratch, 'connect-home');
    await mkdir(connectHome, { recursive: true });
    const started = await trackStartupPromise(
      startConnectHost({
        home: connectHome,
        buildDirectory,
        port: E2E_CONNECT_PORT,
        onStartupResource: (stop) => startupCleanup.push(stop),
        startupSignal: () => startupSignal,
      }),
    );
    reportStartupPhase('connect-ready');
    return started;
  })(),
  (async () => {
    return showcaseStartup;
  })(),
  (async () => {
    // The host that places plugin pages (`plugin-page.spec.ts`): the workspace's plugins beside the
    // fixture plugins that add pages, so the main host's sidebar stays what the other specs count.
    const pluginPagesHome = join(scratch, 'plugin-pages-home');
    await mkdir(pluginPagesHome, { recursive: true });
    let started: Host | undefined;
    try {
      started = await startHost({
        environment: { INTERBOROUGH_HOME: pluginPagesHome },
        plugins: [...workspacePlugins(), ...pagePanelPlugins()],
        resolveProviderGenerate: fakeProvider('Hello from the plugin-page provider stub.').resolver,
        port: E2E_PLUGIN_PAGES_PORT,
        buildDirectory,
      });
      await started.bureau.plugins.ready();
      trackStartupResource(started);
      reportStartupPhase('plugin-pages-ready');
      return started;
    } catch (error) {
      await started?.close();
      throw error;
    }
  })(),
  trackStartupPromise(
    (async () => {
      // This is deliberately not the local-caller fixture: browser credential subjects, trusted
      // actor IDs, and durable owners all differ, while both members resolve from one directory.
      const sharingHome = join(scratch, 'chat-sharing-home');
      await bindHome(sharingHome);
      const bungalow = await openBungalow({
        name: 'interborough',
        environment: { INTERBOROUGH_HOME: sharingHome },
      });
      const workspaceId = bungalow.workspaceId;
      bungalow.close();
      const members = new Map<string, WorkspaceMembership>([
        [
          'chat-owner-browser-subject',
          {
            version: 1,
            workspaceId,
            actorId: 'chat-owner-actor',
            actorKind: 'user',
            owner: 'chat-sharing:owner',
            displayName: 'Avery Owner',
            membershipRevision: 'chat-sharing-1',
            capabilities: ['workspace:use'],
          },
        ],
        [
          'chat-reader-browser-subject',
          {
            version: 1,
            workspaceId,
            actorId: 'chat-reader-actor',
            actorKind: 'user',
            owner: 'chat-sharing:reader',
            displayName: 'Reader Member',
            membershipRevision: 'chat-sharing-1',
            capabilities: ['workspace:use'],
          },
        ],
      ]);
      const credentials = new Map([
        ['chat-owner-browser-key', 'chat-owner-browser-subject'],
        ['chat-reader-browser-key', 'chat-reader-browser-subject'],
      ]);
      const displayClock = captureDisplayClock();
      let started: Host | undefined;
      try {
        started = await startHost({
          environment: { INTERBOROUGH_HOME: sharingHome },
          ...(displayClock === undefined ? {} : { displayClock }),
          extraAgents: { agents: createTextEchoAgents() },
          port: E2E_CHAT_SHARING_PORT,
          buildDirectory,
          workspaceAuthentication: {
            authentication: {
              resolveApiKeyPrincipal: async (key) => {
                const subject = credentials.get(key);
                return subject === undefined
                  ? null
                  : principalFromApiKey({
                      subject,
                      scopes: [...AUTHORIZATION_SCOPES, ...BUREAU_SCOPES],
                    });
              },
            },
            memorySharingAvailable: async (member) =>
              [...members.values()].some(
                (candidate) =>
                  candidate.workspaceId === member.workspaceId &&
                  candidate.owner !== member.owner &&
                  candidate.actorKind === 'user',
              ),
            workspace: {
              workspaceId,
              resolveMembership: async ({ subject }) => members.get(subject ?? '') ?? null,
              resolveOwnerMembership: async (owner) =>
                [...members.values()].find((member) => member.owner === owner) ?? null,
            },
          },
        });
        await started.bureau.plugins.ready();
        trackStartupResource(started);
        reportStartupPhase('chat-sharing-ready');
        return started;
      } catch (error) {
        await started?.close();
        throw error;
      }
    })(),
  ),
]);

const failedSecondary = secondaryResults.find((result) => result.status === 'rejected');
if (failedSecondary !== undefined) {
  for (const result of secondaryResults) {
    if (result.status === 'fulfilled') await closeSecondaryHost(result.value);
  }
  throw failedSecondary.reason;
}

const [
  bureauHost,
  journeyHost,
  firstRunHost,
  connectHost,
  showcaseHost,
  pluginPagesHost,
  chatSharingHost,
] = secondaryResults.map((result) => {
  if (result.status === 'rejected') throw result.reason;
  return result.value;
}) as [Host, Host, Host, ConnectHost, Host, Host, Host];

// The barrier's control: the one route a spec uses to learn that a run is waiting and to let it
// go. It binds loopback only and exists in this process alone, never in the host. The journey's
// host holds its runs on a barrier of its own, under `/journey`.
let codexChatHost: ReturnType<typeof startCodexChatHost> | undefined;
let codexRestartHost: ReturnType<typeof startCodexChatHost> | undefined;
let codexPlanHost: Promise<Awaited<ReturnType<typeof startCodexChatHost>>> | undefined;

/** A Codex host signed in to a fake ChatGPT plan, with a key saved beside it (COR-3265). */
async function startCodexPlanHost() {
  const fake = await startFakePlan();
  try {
    const started = await startCodexChatHost(buildDirectory, false, fake.plan);
    const close = started.close.bind(started);
    return Object.assign(started, { close: () => close().finally(() => fake.close()) });
  } catch (error) {
    await fake.close();
    throw error;
  }
}
let cancellationRequests = 0;
let qualificationReleased = false;
let qualificationStarted = false;
let maintenanceStatus: { readonly done: boolean; readonly error?: string } = { done: true };
const barrierControl = Bun.serve({
  hostname: '127.0.0.1',
  port: E2E_BARRIER_PORT,
  routes: {
    '/identity': {
      GET: async () =>
        Response.json({
          run: browserQualification().run,
          build: await Bun.file(join(buildDirectory, 'build-info.json')).json(),
          port: E2E_PORT,
        }),
    },
    '/qualification': {
      GET: () => Response.json({ released: qualificationReleased, started: qualificationStarted }),
      POST: () => {
        qualificationReleased = true;
        return Response.json({ released: true });
      },
    },
    '/qualification/ready': {
      POST: () => {
        qualificationStarted = true;
        return Response.json({ started: true });
      },
    },
    '/waiting': { GET: () => Response.json({ waiting: barrier.waiting() }) },
    '/release': {
      POST: () => {
        barrier.release();
        return Response.json({ released: true });
      },
    },
    '/codex-chat/origin': {
      GET: async () => {
        codexChatHost ??= startCodexChatHost(buildDirectory);
        const { url, workspace } = await codexChatHost;
        return Response.json({ origin: url.origin, workspace });
      },
    },
    '/codex-chat/on-plan': {
      GET: async () => {
        codexPlanHost ??= startCodexPlanHost();
        const { url, workspace } = await codexPlanHost;
        return Response.json({ origin: url.origin, workspace });
      },
    },
    '/codex-chat/release-command': {
      POST: async () => {
        const fixture = await codexChatHost;
        if (fixture === undefined) return new Response('Start the fixture first', { status: 409 });
        fixture.releaseCommands();
        return Response.json({ released: true });
      },
    },
    '/codex-chat/steers': {
      GET: async () => {
        const fixture = await codexChatHost;
        if (fixture === undefined) return new Response('Start the fixture first', { status: 409 });
        return Response.json({ steers: fixture.steersReceived() });
      },
    },
    '/codex-chat/restartable': {
      GET: async () => {
        codexRestartHost ??= startCodexChatHost(buildDirectory, true);
        const { url } = await codexRestartHost;
        return Response.json({ origin: url.origin });
      },
      POST: async () => {
        const fixture = await codexRestartHost;
        if (fixture === undefined) return new Response('Start the fixture first', { status: 409 });
        const url = await fixture.restart();
        return Response.json({ origin: url.origin });
      },
    },
    '/chat-proof/waiting': {
      GET: (request) => {
        const childRunId = new URL(request.url).searchParams.get('childRunId');
        return Response.json({
          waiting: childRunId === null ? false : chatProofBarrier.waiting(childRunId),
        });
      },
    },
    '/chat-proof/release': {
      POST: async (request) => {
        const body = (await request.json()) as { childRunId?: unknown };
        const childRunId = typeof body.childRunId === 'string' ? body.childRunId : '';
        return Response.json({
          released: childRunId !== '' && chatProofBarrier.release(childRunId),
        });
      },
    },
    '/maintain': {
      POST: async () => {
        maintenanceStatus = { done: false };
        try {
          await host.bureau.maintain();
          maintenanceStatus = { done: true };
          return Response.json({ accepted: true });
        } catch (error) {
          maintenanceStatus = {
            done: true,
            error: error instanceof Error ? error.message : String(error),
          };
          return Response.json(maintenanceStatus, { status: 500 });
        }
      },
    },
    '/maintain/status': {
      GET: () => Response.json(maintenanceStatus),
    },
    // The addresses of the servers the connect host's specification connects to: loopback origins, no secret.
    '/connect/origins': { GET: () => Response.json(connectHost.origins) },
    // A task whose cancellation is requested and not yet acknowledged, made now: the one seeded at
    // startup is settled once the cancellation grace period has passed, which a full suite outlasts.
    '/ledger/cancel-requested': {
      POST: async () => {
        cancellationRequests += 1;
        const operationId = `${E2E_CANCELLING_TASK_OPERATION_ID}-${String(cancellationRequests)}`;
        await seedCancellationRequest(server, operationId);
        return Response.json({ operationId });
      },
    },
    '/journey/waiting': { GET: () => Response.json({ waiting: journeyBarrier.waiting() }) },
    '/journey/release': {
      POST: () => {
        journeyBarrier.release();
        return Response.json({ released: true });
      },
    },
  },
});
startupComplete = true;
process.off('SIGINT', handleStartupSignal);
process.off('SIGTERM', handleStartupSignal);

process.stdout.write(
  [
    `Interborough E2E host listening on ${host.url}`,
    `Interborough E2E Bureau host listening on ${bureauHost.url}`,
    `Interborough E2E journey host listening on ${journeyHost.url}`,
    `Interborough E2E first-run host listening on ${firstRunHost.url}`,
    `Interborough E2E showcase host listening on ${showcaseHost.url}`,
    `Interborough E2E plugin-page host listening on ${pluginPagesHost.url}`,
    `Interborough E2E chat-sharing host listening on ${chatSharingHost.url}`,
    `Interborough E2E connect host listening on http://127.0.0.1:${E2E_CONNECT_PORT}/`,
    `Registered E2E fleet worker under deployment "${E2E_DEPLOYMENT_NAME}"`,
    'Seeded COR-124 attempt, lease, and cancellation evidence',
    'Seeded COR-281 cross-build retry storm',
    'Seeded COR-164 pinned and auto-upgrade runs',
    'Registered dynamic workflow sources for invoice-reconciliation',
  ].join('\n') + '\n',
);
reportStartupPhase('all-fixtures-ready');

async function shutDown(): Promise<void> {
  await barrierControl.stop(true);
  await codexChatHost?.then(
    (started) => started.close(),
    () => undefined,
  );
  await codexPlanHost?.then(
    (started) => started.close(),
    () => undefined,
  );
  await codexRestartHost?.then(
    (started) => started.close(),
    () => undefined,
  );
  for (const ledgerWorker of ledgerWorkers) ledgerWorker[Symbol.dispose]();
  for (const versionedWorker of versionedWorkers) await versionedWorker.disconnect();
  await longPollWorker.stop();
  await fleetWorker.disconnect();
  await connectHost.stop();
  await pluginPagesHost.close();
  await chatSharingHost.close();
  await showcaseHost.close();
  await firstRunHost.close();
  await journeyHost.close();
  await bureauHost.close();
  await host.close();
  await toolSourceServers.stop();
  await rm(scratch, { recursive: true, force: true });
  process.exit(0);
}

let shutdownPromise: Promise<void> | undefined;
const requestShutdown = (): void => {
  shutdownPromise ??= shutDown();
};
process.on('SIGINT', requestShutdown);
process.on('SIGTERM', requestShutdown);
