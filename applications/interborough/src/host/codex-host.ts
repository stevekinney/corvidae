import type { Bureau, BureauOptions, BureauPluginEntry } from '@lostgradient/bureau';
import {
  PINNED_CODEX_VERSION,
  type CodexAppServerClient,
  type CodexAppServerOptions,
  type CodexCredential,
} from '@lostgradient/codex-app-server';
import { definePlugin } from '@lostgradient/interborough-plugin';
import { createCodexDelegationTool, createCodexSessionRunner } from '@lostgradient/operative-codex';
import { openAIResponsesRows } from '@lostgradient/operative-openai';
import { statSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import type { ChatgptPlan } from './chatgpt-plan.ts';

const cachedModelCatalog = z.object({
  release: z.literal(PINNED_CODEX_VERSION),
  billing: z.enum(['api-key', 'plan-token']),
  models: z.array(z.object({ model: z.string(), displayName: z.string() })),
});

/** Host services and credentials used to run Codex. */
export interface CodexHostOptions {
  /** Home directory for the managed installation. */
  readonly home: string | undefined;
  /** Current ChatGPT plan status and access token. */
  readonly plan: Pick<ChatgptPlan, 'status' | 'accessToken'>;
  /** Whether Codex is enabled now. */
  readonly enabled: () => boolean;
  /** Read the current OpenAI API key. */
  readonly readOpenAIKey: () => Promise<string | undefined>;
  /** Access Bureau for child approvals and peer calls. */
  readonly bureau: () => Pick<Bureau, 'childApprovals' | 'peerCalls'> | undefined;
}

/** The local installation and credential choices shared by the plugin and its settings. */
export function createCodexHost(options: CodexHostOptions) {
  const directory = options.home === undefined ? undefined : join(options.home, 'codex');
  const installDirectory =
    directory === undefined ? undefined : join(directory, PINNED_CODEX_VERSION);
  const installed =
    installDirectory === undefined
      ? undefined
      : join(installDirectory, 'node_modules', '.bin', 'codex');
  let installing: Promise<void> | undefined;
  let fetchingModels: Promise<void> | undefined;
  let connectingTurn = Promise.resolve();
  let liveTurnConnections = 0;
  let billing: CodexCredential['kind'] | undefined;
  let models: readonly { model: string; displayName: string }[] = [];
  const baseDescriptor = openAIResponsesRows().find((row) => row.model === 'gpt-4o');

  async function binary() {
    const { executableVersion } = await import('./codex-process.ts');
    let found: { executable: string; version: string } | undefined;
    for (const executable of [installed, Bun.which('codex') ?? undefined]) {
      if (executable === undefined) continue;
      const version = await executableVersion(executable);
      if (version === PINNED_CODEX_VERSION) return { executable, version };
      if (version !== undefined && found === undefined) found = { executable, version };
    }
    return found;
  }

  async function credentials() {
    const plan = await options.plan.status();
    const key = await options.readOpenAIKey();
    const hasApiKey = key !== undefined && key.length > 0;
    // An account nobody could read, or whose sign-in expired, is not a signed-out one: the saved
    // key waits for a sign-out.
    const accountUnknown = plan.accountUnknown === true;
    const planNeedsAttention =
      accountUnknown || (!plan.signedIn && (plan.expired === true || plan.planUse !== undefined));
    const credential: CodexCredential | undefined = plan.signedIn
      ? { kind: 'plan-token', token: options.plan.accessToken }
      : hasApiKey && !planNeedsAttention
        ? { kind: 'api-key', token: () => key }
        : undefined;
    return {
      credential,
      email: plan.signedIn ? plan.email : undefined,
      hasApiKey,
      planNeedsAttention,
      accountUnknown,
    };
  }

  async function codexIdentity(billingExpected?: CodexCredential['kind']) {
    const [executable, { credential, accountUnknown }] = await Promise.all([
      binary(),
      credentials(),
    ]);
    if (accountUnknown) throw new Error('Couldn’t check your ChatGPT account. Try again.');
    if (
      !options.enabled() ||
      executable?.version !== PINNED_CODEX_VERSION ||
      credential === undefined
    ) {
      throw new Error('Install Codex and add a credential before using it.');
    }
    if (billingExpected !== undefined && billingExpected !== credential.kind) {
      throw new Error('The Codex credential changed. Reload Codex models before continuing.');
    }
    return { executable: executable.executable, credential };
  }

  const clientInfo = { name: 'interborough', title: 'Interborough', version: '1.0.0' };

  async function startClient(
    configuration: CodexAppServerOptions,
    billingExpected?: CodexCredential['kind'],
  ) {
    const { executable, credential } = await codexIdentity(billingExpected);
    const { startCodexClient } = await import('./codex-process.ts');
    const client = await startCodexClient({
      ...configuration,
      executable,
      credential,
      extraArguments: ['-c', 'shell_environment_policy.exclude=["ACCESS_TOKEN","OPENAI_API_KEY"]'],
      clientInfo,
    });
    return { client, billing: credential.kind };
  }

  async function trackDirectTurn(client: CodexAppServerClient) {
    liveTurnConnections += 1;
    try {
      await client.closed;
    } finally {
      liveTurnConnections -= 1;
    }
  }

  function connectDirectTurn(
    codexHome: string,
    configuration: CodexAppServerOptions,
    billedTo: CodexCredential['kind'] | undefined,
    reattaching = false,
  ) {
    const connect = connectingTurn.then(async () => {
      const { executable, credential } = await codexIdentity(billedTo);
      const { connectManagedCodex } = await import('@lostgradient/codex-app-server');
      const client = await connectManagedCodex(
        {
          executable,
          codexHome,
          credential,
          client: {
            clientInfo,
            ...(configuration.approvals === undefined
              ? {}
              : { approvals: configuration.approvals }),
          },
        },
        reattaching ? 'reattach' : liveTurnConnections === 0 ? 'start' : 'reuse',
      );
      void trackDirectTurn(client);
      return client;
    });
    connectingTurn = connect.then(
      () => undefined,
      () => undefined,
    );
    return connect;
  }

  function disconnectPlan<Result>(signOut: () => Promise<Result>): Promise<Result> {
    const stop = connectingTurn.then(async () => {
      if (directory !== undefined) {
        const current = await binary();
        if (current?.version === PINNED_CODEX_VERSION) {
          const { stopManagedCodex } = await import('@lostgradient/codex-app-server');
          await stopManagedCodex(current.executable, join(directory, 'sessions'), 'plan-token');
        }
      }
      return signOut();
    });
    connectingTurn = stop.then(
      () => undefined,
      () => undefined,
    );
    return stop;
  }

  async function restoreModels(): Promise<void> {
    if (directory === undefined || !options.enabled()) return;
    const account = await credentials();
    const saved = await readFile(join(directory, 'models.json'), 'utf8').catch(() => undefined);
    if (saved === undefined) return;
    try {
      const cache = cachedModelCatalog.safeParse(JSON.parse(saved));
      const credential = account.credential?.kind;
      // An unknown account keeps its list: every start asks for the credential again.
      if (cache.success && (account.accountUnknown || credential === cache.data.billing)) {
        billing = cache.data.billing;
        models = cache.data.models;
      }
    } catch {
      // An incomplete catalog can be refreshed from the editor.
    }
  }

  async function cacheModels(location: string, credential: CodexCredential['kind']): Promise<void> {
    await mkdir(location, { recursive: true, mode: 0o700 });
    const temporary = join(location, `.models-${crypto.randomUUID()}.json`);
    try {
      await writeFile(
        temporary,
        JSON.stringify({ release: PINNED_CODEX_VERSION, billing: credential, models }),
        { mode: 0o600 },
      );
      await rename(temporary, join(location, 'models.json'));
    } finally {
      await rm(temporary, { force: true });
    }
  }

  async function loadModels(): Promise<void> {
    if (directory === undefined || !options.enabled()) return;
    const account = await credentials();
    if (account.accountUnknown) return;
    const credential = account.credential?.kind;
    if (credential !== billing) models = [];
    billing = credential;
    const executable = credential === undefined ? undefined : await binary();
    if (credential === undefined || executable?.version !== PINNED_CODEX_VERSION) {
      models = [];
      return;
    }
    const { client } = await startClient({ requestTimeoutMilliseconds: 5_000 }, credential);
    try {
      const entries = new Map<string, { model: string; displayName: string }>();
      let cursor: string | undefined;
      const seen = new Set<string>();
      do {
        const page = await client.listModels(cursor);
        for (const model of page.data) {
          if (!model.hidden)
            entries.set(model.model, { model: model.model, displayName: model.displayName });
        }
        cursor = page.nextCursor ?? undefined;
        if (cursor !== undefined && seen.has(cursor))
          throw new Error('Codex repeated a model list page.');
        if (cursor !== undefined) seen.add(cursor);
      } while (cursor !== undefined);
      models = [...entries.values()];
      await cacheModels(directory, credential);
    } finally {
      await client.close();
    }
  }

  async function refreshModels(): Promise<void> {
    fetchingModels ??= loadModels().finally(() => {
      fetchingModels = undefined;
    });
    await fetchingModels;
  }

  const resolveFileAgent: NonNullable<BureauOptions['codexFileAgent']> = (definition) => {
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
    if (model === undefined) {
      return { code: 'needs-setup', message: 'Choose a model that is available in Codex.' };
    }
    const { pricing: _pricing, ...descriptor } = baseDescriptor;
    const codexHome = join(directory, 'sessions');
    const billedTo = billing;
    return {
      descriptor: {
        ...descriptor,
        provider: billing === 'plan-token' ? 'chatgpt' : 'openai',
        endpoint: 'codex',
        aliases: [],
        model: model.model,
        modelClass: model.displayName,
        parameterCompatibility: [],
      },
      runner: createCodexSessionRunner({
        directory: workingDirectory,
        model: model.model,
        instructions: definition.instructions,
        ...(definition.codex?.approvals === undefined
          ? {}
          : { approvals: definition.codex.approvals }),
        client: { codexHome },
        connectTurn: (configuration) => connectDirectTurn(codexHome, configuration, billedTo),
        reconnectTurn: (configuration) =>
          connectDirectTurn(codexHome, configuration, billedTo, true),
        async start(configuration) {
          await mkdir(codexHome, { recursive: true, mode: 0o700 });
          const { removeManagedCodexProjects } = await import('@lostgradient/codex-app-server');
          await removeManagedCodexProjects(codexHome);
          const { client } = await startClient(configuration, billedTo);
          return client;
        },
      }),
    };
  };

  async function install(): Promise<void> {
    if (directory === undefined || installDirectory === undefined)
      throw new Error('Codex is unavailable on this host.');
    const current = await binary();
    if (current?.version === PINNED_CODEX_VERSION) return;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const { installPinnedCodex } = await import('./codex-process.ts');
    await installPinnedCodex(directory, installDirectory);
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
            const { client, billing: selected } = await startClient(configuration);
            return {
              billing: selected,
              startThread: (parameters) => client.startThread(parameters),
              close: () => client.close(),
            };
          },
        });
        return { tools: [tool] };
      },
    }),
  };

  return {
    plugin,
    resolveFileAgent,
    restoreModels,
    disconnectPlan,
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
      const { credential } = await credentials();
      if (credential === undefined) return false;
      const executable = await binary();
      return executable?.version === PINNED_CODEX_VERSION;
    },
    async status() {
      if (directory === undefined) return { available: false, release: PINNED_CODEX_VERSION };
      const [current, account] = await Promise.all([binary(), credentials()]);
      return {
        available: true,
        release: PINNED_CODEX_VERSION,
        installedVersion: current?.version,
        billing: account.credential?.kind,
        email: account.email,
        hasApiKey: account.hasApiKey,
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
