import type { Bureau, BureauOptions, BureauPluginEntry } from '@lostgradient/bureau';
import {
  CodexAppServerClient,
  PINNED_CODEX_VERSION,
  type CodexAppServerOptions,
  type CodexCredential,
} from '@lostgradient/codex-app-server';
import { definePlugin } from '@lostgradient/interborough-plugin';
import { createCodexDelegationTool, createCodexSessionRunner } from '@lostgradient/operative-codex';
import { openAIResponsesRows } from '@lostgradient/operative-openai';
import { statSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { ChatgptPlan } from './chatgpt-plan.ts';

const INSTALL_PACKAGE = `@openai/codex@${PINNED_CODEX_VERSION}`;

export interface CodexHostOptions {
  readonly home: string | undefined;
  readonly plan: Pick<ChatgptPlan, 'status' | 'accessToken'>;
  readonly enabled: () => boolean;
  readonly readOpenAIKey: () => Promise<string | undefined>;
  readonly bureau: () => Pick<Bureau, 'childApprovals' | 'peerCalls'> | undefined;
}

async function executableVersion(executable: string): Promise<string | undefined> {
  try {
    const process = Bun.spawn([executable, '--version'], {
      stdout: 'pipe',
      stderr: 'ignore',
      stdin: 'ignore',
      timeout: 3000,
    });
    const [output, code] = await Promise.all([new Response(process.stdout).text(), process.exited]);
    return code === 0 ? /^codex-cli\s+(\S+)\s*$/u.exec(output)?.[1] : undefined;
  } catch {
    return undefined;
  }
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
  let billing: CodexCredential['kind'] | undefined;
  let models: readonly { model: string; displayName: string }[] = [];
  const baseDescriptor = openAIResponsesRows().find((row) => row.model === 'gpt-4o');

  async function binary() {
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
    const credential: CodexCredential | undefined = plan.signedIn
      ? { kind: 'plan-token', token: options.plan.accessToken }
      : hasApiKey
        ? { kind: 'api-key', token: () => key }
        : undefined;
    return { credential, email: plan.signedIn ? plan.email : undefined, hasApiKey };
  }

  async function startClient(configuration: CodexAppServerOptions) {
    const [executable, { credential }] = await Promise.all([binary(), credentials()]);
    if (
      !options.enabled() ||
      executable?.version !== PINNED_CODEX_VERSION ||
      credential === undefined
    ) {
      throw new Error('Install Codex and add a credential before using it.');
    }
    return CodexAppServerClient.start({
      ...configuration,
      executable: executable.executable,
      credential,
      extraArguments: ['-c', 'shell_environment_policy.exclude=["ACCESS_TOKEN","OPENAI_API_KEY"]'],
      clientInfo: { name: 'interborough', title: 'Interborough', version: '1.0.0' },
    });
  }

  async function loadModels(): Promise<void> {
    if (directory === undefined || !options.enabled()) return;
    const [executable, account] = await Promise.all([binary(), credentials()]);
    const credential = account.credential?.kind;
    if (credential !== billing) models = [];
    billing = credential;
    if (executable?.version !== PINNED_CODEX_VERSION || credential === undefined) {
      models = [];
      return;
    }
    const client = await startClient({ requestTimeoutMilliseconds: 5_000 });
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
        async start(configuration) {
          await mkdir(codexHome, { recursive: true, mode: 0o700 });
          return startClient(configuration);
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
    const staged = await mkdtemp(join(directory, '.install-'));
    try {
      await writeFile(join(staged, 'package.json'), '{"private":true}\n', { mode: 0o600 });
      const child = Bun.spawn(
        [process.execPath, 'add', '--exact', '--ignore-scripts', INSTALL_PACKAGE],
        {
          cwd: staged,
          stdout: 'ignore',
          stderr: 'ignore',
          stdin: 'ignore',
          timeout: 120_000,
        },
      );
      if (
        (await child.exited) !== 0 ||
        (await executableVersion(join(staged, 'node_modules', '.bin', 'codex'))) !==
          PINNED_CODEX_VERSION
      ) {
        throw new Error('The pinned Codex release could not be installed.');
      }
      await rename(staged, installDirectory);
    } finally {
      await rm(staged, { recursive: true, force: true });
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
            return startClient(configuration);
          },
        });
        return { tools: [tool] };
      },
    }),
  };

  return {
    plugin,
    resolveFileAgent,
    refreshModels,
    async modelChoices() {
      await refreshModels();
      return {
        enabled: directory !== undefined && options.enabled(),
        billing,
        models: models.map(({ model, displayName }) => ({ id: `codex/${model}`, displayName })),
      };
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
