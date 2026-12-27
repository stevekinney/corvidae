import type { Bureau, BureauOptions, BureauPluginEntry } from '@lostgradient/bureau';
import {
  createCodexModelCatalog,
  PINNED_CODEX_VERSION,
  type CodexBilling,
  type CodexCatalogResult,
  type CodexExecutableResolution,
  type CodexModelChoice,
} from '@lostgradient/codex-app-server';
import { definePlugin } from '@lostgradient/interborough-plugin';
import type { ExternalRunner, ExternalTurnInput, JSONValue } from '@lostgradient/operative';
import {
  createCodexDelegationTool,
  createCodexSessionRunner,
  type CodexBoundStarts,
} from '@lostgradient/operative-codex';
import { openAIResponsesRows } from '@lostgradient/operative-openai';
import { statSync } from 'node:fs';
import { access, mkdir, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import {
  createCodexConnections,
  translateRefusal,
  type CodexConnectionFacts,
  type CodexPlan,
} from './codex-connections.ts';
import { processEnvironment } from './environment-configuration.ts';

/** Why a host with members never runs Codex, wherever a person meets it (COR-3660). */
export const CODEX_ONE_PERSON_ONLY = 'Codex runs only on a one-person install of Interborough.';

/** Host services and credentials used to run Codex. */
export interface CodexHostOptions {
  /** Home directory for the managed installation. */
  readonly home: string | undefined;
  /**
   * Why this host never runs Codex, as a person reads it (COR-3660). While it is set no part of
   * Codex starts, whatever the home holds and whatever is configured.
   */
  readonly unavailable?: string | undefined;
  /** The ChatGPT plan as it is lent to Codex. */
  readonly plan: CodexPlan;
  /** Whether Codex is enabled now. */
  readonly enabled: () => boolean;
  /** Read the current OpenAI API key. */
  readonly readOpenAIKey: () => Promise<string | undefined>;
  /** The host's own facts about its Codex connections and their eligibility record. */
  readonly connections: CodexConnectionFacts;
  /** Access Bureau for child approvals and peer calls. */
  readonly bureau: () => Pick<Bureau, 'childApprovals' | 'peerCalls'> | undefined;
}

/** A runner whose refusals say what a person can do about them. */
function translated(runner: ExternalRunner, billing: CodexBilling): ExternalRunner {
  const refuse = (error: unknown): never => {
    throw translateRefusal(error, billing);
  };
  async function* drain(turn: ReturnType<ExternalRunner['runTurn']>) {
    try {
      yield* turn;
    } catch (error) {
      refuse(error);
    }
  }
  const fork = runner.fork?.bind(runner);
  const resumeTurn = runner.resumeTurn?.bind(runner);
  return {
    name: runner.name,
    runTurn: (input: ExternalTurnInput) => drain(runner.runTurn(input)),
    ...(resumeTurn === undefined
      ? {}
      : {
          resumeTurn: (input: ExternalTurnInput, recovery: JSONValue) =>
            drain(resumeTurn(input, recovery)),
        }),
    ...(fork === undefined ? {} : { fork: (point: JSONValue) => fork(point).catch(refuse) }),
  };
}

/** The local installation and credential choices shared by the plugin and its settings. */
export function createCodexHost(options: CodexHostOptions) {
  // What the home may hold from when it ran Codex. Only `stopLeftoverServer` uses it on a host that
  // never runs Codex; everything else asks for `directory`, which such a host does not have.
  const homeDirectory = options.home === undefined ? undefined : join(options.home, 'codex');
  const directory = options.unavailable === undefined ? homeDirectory : undefined;
  const installDirectory =
    homeDirectory === undefined ? undefined : join(homeDirectory, PINNED_CODEX_VERSION);
  const installed =
    installDirectory === undefined
      ? undefined
      : join(installDirectory, 'node_modules', '.bin', 'codex');
  let installing: Promise<void> | undefined;
  let billing: CodexBilling | undefined;
  let models: readonly CodexModelChoice[] = [];
  const baseDescriptor = openAIResponsesRows().find((row) => row.model === 'gpt-4o');

  async function locate(): Promise<CodexExecutableResolution> {
    const { executableVersion } = await import('./codex-process.ts');
    const { locateCodexExecutable } = await import('@lostgradient/codex-app-server');
    const found = Bun.which('codex', { PATH: processEnvironment()['PATH'] ?? '' }) ?? undefined;
    return locateCodexExecutable({
      candidates: [installed, found !== undefined && isAbsolute(found) ? found : undefined],
      probe: (executable) => executableVersion(executable),
    });
  }

  const connections = createCodexConnections({
    directory,
    plan: options.plan,
    readOpenAIKey: options.readOpenAIKey,
    enabled: options.enabled,
    facts: options.connections,
    locate,
  });

  const catalog =
    directory === undefined
      ? undefined
      : createCodexModelCatalog({
          file: join(directory, 'models.json'),
          identify: connections.catalogIdentity,
          async connect({ billing: billedTo }) {
            const { accountUnknown } = await connections.account();
            if (accountUnknown) throw new Error('Couldn’t check your ChatGPT account. Try again.');
            return connections.startListingClient(billedTo, join(directory, 'workspace'), {
              requestTimeoutMilliseconds: 5_000,
            });
          },
        });

  /** Holds what the catalog answered. An answer with no list still says how Codex is billed. */
  async function hold(result: CodexCatalogResult): Promise<void> {
    if (result.status === 'cached' || result.status === 'fresh') {
      billing = result.billing;
      models = result.models;
      return;
    }
    const current = await connections.account();
    if (!current.accountUnknown) billing = current.billing;
    models = [];
  }

  async function refreshModels(): Promise<void> {
    if (catalog === undefined || !options.enabled()) return;
    // An account nobody can read keeps its saved list; every start asks for it again.
    const { accountUnknown } = await connections.account();
    const result = await (accountUnknown ? catalog.restore() : catalog.refresh());
    await hold(result);
  }

  async function restoreModels(): Promise<void> {
    if (catalog === undefined || directory === undefined) return;
    await connections.recordUpgradeSelection();
    if (!options.enabled()) return;
    const restored = await catalog.restore();
    await hold(restored);
    if (restored.status !== 'unavailable') return;
    // A list this release cannot read is rebuilt here, so an agent resolves with no new step.
    const saved = await access(join(directory, 'models.json')).then(
      () => true,
      () => false,
    );
    if (saved) await refreshModels().catch(() => undefined);
  }

  const resolveFileAgent: NonNullable<BureauOptions['codexFileAgent']> = (definition) => {
    if (options.unavailable !== undefined) {
      return { code: 'unavailable-on-host', message: options.unavailable };
    }
    if (directory === undefined || !options.enabled() || baseDescriptor === undefined) {
      return { code: 'needs-setup', message: 'Codex is unavailable on this host.' };
    }
    const workingDirectory = definition.codex?.workingDirectory;
    if (
      workingDirectory === undefined ||
      !isAbsolute(workingDirectory) ||
      statSync(workingDirectory, { throwIfNoEntry: false })?.isDirectory() !== true
    ) {
      const message = 'Choose a folder that exists on this computer.';
      return {
        code: 'invalid-frontmatter',
        message,
        issues: [{ path: 'codex.workingDirectory', message }],
      };
    }
    const model = models.find((row) => `codex/${row.model}` === definition.model);
    if (model === undefined || billing === undefined) {
      return { code: 'needs-setup', message: 'Choose a model that is available in Codex.' };
    }
    const { pricing: _pricing, ...descriptor } = baseDescriptor;
    const codexHome = join(directory, 'sessions');
    const billedTo = billing;
    const starts = (kind: 'direct' | 'fork') => connections.admit(kind, 'direct', billedTo);
    const direct = async <Result>(
      attach: (bound: CodexBoundStarts) => Promise<Result>,
    ): Promise<Result> => {
      try {
        const bound = await starts('direct');
        return await attach(bound);
      } catch (error) {
        throw translateRefusal(error, billedTo);
      }
    };
    return {
      descriptor: {
        ...descriptor,
        provider: billedTo === 'plan-token' ? 'chatgpt' : 'openai',
        endpoint: 'codex',
        aliases: [],
        model: model.model,
        modelClass: model.displayName,
        parameterCompatibility: [],
      },
      runner: translated(
        createCodexSessionRunner({
          directory: workingDirectory,
          model: model.model,
          instructions: definition.instructions,
          ...(definition.codex?.approvals === undefined
            ? {}
            : { approvals: definition.codex.approvals }),
          client: { codexHome },
          connectTurn: (configuration) => direct((bound) => bound.start(configuration)),
          reconnectTurn: (configuration) => direct((bound) => bound.reconnect(configuration)),
          async start(configuration) {
            await mkdir(codexHome, { recursive: true, mode: 0o700 });
            // A reply's child reads the sessions home, where a stored project table would
            // override the sandbox of the turns it starts.
            const { removeManagedCodexProjects } = await import('@lostgradient/codex-app-server');
            await removeManagedCodexProjects(codexHome);
            const bound = await starts('fork');
            return bound.start(configuration);
          },
        }),
        billedTo,
      ),
    };
  };

  async function install(): Promise<void> {
    if (directory === undefined || installDirectory === undefined)
      throw new Error('Codex is unavailable on this host.');
    const found = await locate();
    if (found.status === 'ready') return;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const { installPinnedCodex } = await import('./codex-process.ts');
    await installPinnedCodex(directory, installDirectory);
  }

  /**
   * Ends the Codex server this home left running before it had members (COR-3660), for the plan and
   * for a key. The server outlives the host that started it. Nothing here fails: what could not be
   * ended is said through `warn`.
   */
  async function stopLeftoverServer(warn: (message: string) => void): Promise<void> {
    if (options.unavailable === undefined || homeDirectory === undefined) return;
    const sessions = join(homeDirectory, 'sessions');
    const mayStillRun = (cause: string) =>
      warn(
        `A Codex server may still be running for this home. ${cause} To end it, run: CODEX_HOME='${sessions}' codex app-server daemon stop (Codex ${PINNED_CODEX_VERSION}).`,
      );
    try {
      // No folder means Codex never ran here; one that cannot be looked at may hold a server's record.
      const found = await realpath(sessions).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (found === undefined) return;
      // A folder that leads out of this home belongs to something else, so it is left alone.
      if (found !== join(await realpath(homeDirectory), 'sessions')) {
        mayStillRun('Its sessions folder is a link to another folder.');
        return;
      }
      const program = await locate();
      if (program.status !== 'ready') {
        mayStillRun(`Codex ${PINNED_CODEX_VERSION} was not found.`);
        return;
      }
      const { stopManagedCodex } = await import('@lostgradient/codex-app-server');
      const stops = await Promise.allSettled(
        (['plan-token', 'api-key'] as const).map((kind) =>
          stopManagedCodex(program.executable, sessions, kind),
        ),
      );
      if (stops.some(({ status }) => status === 'rejected')) mayStillRun('It did not stop.');
    } catch {
      mayStillRun('It could not be checked.');
    }
  }

  const plugin: BureauPluginEntry = {
    source: 'package',
    location: '@lostgradient/interborough/codex',
    descriptor: definePlugin({
      name: 'codex',
      title: 'Codex',
      version: '1.0.0',
      description: 'Delegate work to Codex on this computer.',
      enabled: directory !== undefined,
      setup() {
        if (directory === undefined) return {};
        const workspace = join(directory, 'workspace');
        const tool = createCodexDelegationTool({
          name: 'delegate',
          childName: 'Codex',
          directories: { workspace },
          approvals: {
            request: (request) =>
              options.bureau()?.childApprovals.request(request) ?? Promise.resolve('deny'),
          },
          journal: {
            read: async (key) => {
              const bureau = options.bureau();
              if (bureau === undefined) throw new Error('The Codex journal is unavailable.');
              return bureau.peerCalls.read(key);
            },
            write: async (key, entry) => {
              const bureau = options.bureau();
              if (bureau === undefined) throw new Error('The Codex journal is unavailable.');
              await bureau.peerCalls.write(key, entry);
            },
          },
          async start(configuration) {
            await mkdir(workspace, { recursive: true, mode: 0o700 });
            const starts = await connections.admit('delegated', 'delegated');
            return starts.start(configuration);
          },
        });
        return { tools: [tool] };
      },
    }),
  };

  return {
    plugin,
    /** The Codex tools this host never offers, each with why and what a person can do about it. */
    unsupportedTools:
      options.unavailable === undefined
        ? {}
        : {
            'codex:delegate': {
              reason: options.unavailable,
              remedy:
                'An administrator can remove the Codex tool from this agent’s file to use it again.',
            },
          },
    resolveFileAgent,
    restoreModels,
    disconnectPlan: connections.disconnectPlan,
    keyChanged: connections.keyChanged,
    stopLeftoverServer,
    close: connections.close,
    async modelChoices() {
      await refreshModels();
      return {
        enabled: directory !== undefined && options.enabled(),
        billing,
        models: models.map(({ model, displayName }) => ({ id: `codex/${model}`, displayName })),
      };
    },
    async ready() {
      if (directory === undefined) return false;
      const account = await connections.account();
      if (account.billing === undefined) return false;
      const found = await locate();
      return found.status === 'ready';
    },
    async status() {
      if (directory === undefined) {
        return {
          available: false,
          release: PINNED_CODEX_VERSION,
          ...(options.unavailable === undefined ? {} : { reason: options.unavailable }),
        };
      }
      const [found, account] = await Promise.all([locate(), connections.account()]);
      return {
        available: true,
        release: PINNED_CODEX_VERSION,
        installedVersion: found.status === 'missing' ? undefined : found.version,
        billing: account.billing,
        email: account.email,
        hasApiKey: account.key !== undefined,
        planNeedsAttention: account.planNeedsAttention,
        installing: installing !== undefined,
      };
    },
    install() {
      installing ??= install().finally(() => {
        installing = undefined;
      });
      return installing;
    },
  };
}
