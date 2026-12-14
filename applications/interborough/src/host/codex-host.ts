import type { Bureau, BureauPluginEntry } from '@lostgradient/bureau';
import { PINNED_CODEX_VERSION, type CodexCredential } from '@lostgradient/codex-app-server';
import { definePlugin } from '@lostgradient/interborough-plugin';
import { createCodexDelegationTool } from '@lostgradient/operative-codex';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChatgptPlan } from './chatgpt-plan.ts';

export interface CodexHostOptions {
  readonly home: string | undefined;
  readonly plan: Pick<ChatgptPlan, 'status' | 'accessToken'>;
  readonly readOpenAIKey: () => Promise<string | undefined>;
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
    const planNeedsAttention = !plan.signedIn && plan.planUse !== undefined;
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
    };
  }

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
            const executable = await binary();
            const { credential: selected } = await credentials();
            if (executable?.version !== PINNED_CODEX_VERSION || selected === undefined) {
              throw new Error('Install Codex and add a credential before delegating.');
            }
            await mkdir(workspace, { recursive: true, mode: 0o700 });
            const { startCodexClient } = await import('./codex-process.ts');
            const client = await startCodexClient({
              ...configuration,
              executable: executable.executable,
              credential: selected,
              extraArguments: [
                '-c',
                'shell_environment_policy.exclude=["ACCESS_TOKEN","OPENAI_API_KEY"]',
              ],
              clientInfo: { name: 'interborough', title: 'Interborough', version: '1.0.0' },
            });
            return {
              billing: selected.kind,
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
