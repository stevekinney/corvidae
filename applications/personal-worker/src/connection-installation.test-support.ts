/** An installation whose commands run in process, and the commands its connection tests share. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { openLocalBungalow } from '@lostgradient/bungalow';
import { expect } from 'bun:test';

import type { CapabilitySummary, ConnectionsReport } from './connection-commands.ts';
import { openConnectionHome, type ConnectionHome } from './connection-home.ts';
import type { ConnectionPorts } from './connection-session.ts';
import { createProviderWorld, type ProviderWorld } from './connection.test-support.ts';
import type { CredentialInput } from './credential-input.ts';
import type { HostProbes } from './host-profile.ts';
import { readInstallation } from './installation.ts';
import { freshDirectory, invoke, personalMachine } from './worker.test-support.ts';

export const API_KEY = 'sk-synthetic-KEY-ALPHA-0000000000';

/** One installation and everything its commands have said. */
export async function installation(world?: ProviderWorld) {
  const provider = world ?? (await createProviderWorld());
  const home = join(freshDirectory('connect'), 'home');
  const transcript: string[] = [];
  let probes = personalMachine;
  const ports: ConnectionPorts = {
    fetch: (input, init) => provider.fetch(input, init),
    openPage: (page) => provider.openPage(page),
    // A failed revocation is tried again at once.
    wait: () => Promise.resolve(),
    get probes() {
      return probes;
    },
  };
  async function run(
    argumentList: readonly string[],
    overrides: {
      ports?: Partial<ConnectionPorts>;
      deadline?: AbortSignal;
      /** The limit on taking a sign-in back, which never ends unless a test ends it. */
      cleanup?: AbortSignal;
      onKeyRead?: () => void;
      /** The API key read from standard input, where it is not the usual one. */
      key?: string;
      writeOutput?: (text: string) => unknown;
    } = {},
  ) {
    const input: CredentialInput = {
      isTerminal: false,
      readTerminal: () => Promise.reject(new Error('The key comes from standard input.')),
      readProtected: () => {
        overrides.onKeyRead?.();
        return Promise.resolve(`${overrides.key ?? API_KEY}\n`);
      },
      end: () => undefined,
    };
    const result = await invoke([...argumentList, '--home', home], {
      input,
      connections: Object.assign(Object.create(ports) as ConnectionPorts, overrides.ports),
      ...(overrides.writeOutput === undefined ? {} : { writeOutput: overrides.writeOutput }),
      ...(overrides.deadline === undefined && overrides.cleanup === undefined
        ? {}
        : {
            // The command's own deadline is the test's, and so is the one it cleans up under.
            startDeadline: (milliseconds: number) => ({
              signal:
                (milliseconds === 10_000 ? overrides.cleanup : overrides.deadline) ??
                new AbortController().signal,
              cancel: () => undefined,
            }),
          }),
    });
    transcript.push(
      `$ corvidae-worker ${argumentList.join(' ')}\n${result.output}${result.errors}[exit ${result.code}]`,
    );
    return result;
  }
  async function code(
    argumentList: readonly string[],
    overrides?: Parameters<typeof run>[1],
  ): Promise<number> {
    const result = await run(argumentList, overrides);
    return result.code;
  }
  async function states(): Promise<Record<string, string>> {
    const result = await run(['connections', '--json']);
    const report = JSON.parse(result.output) as ConnectionsReport;
    return Object.fromEntries(report.connections.map(({ provider: name, state }) => [name, state]));
  }
  expect(await code(['init'])).toBe(0);
  return {
    home,
    run,
    code,
    states,
    async state(name: string): Promise<string | undefined> {
      return new Map(Object.entries(await states())).get(name);
    },
    world: provider,
    transcript,
    setProbes: (next: HostProbes) => {
      probes = next;
    },
    async summary(): Promise<CapabilitySummary> {
      const result = await run(['capability']);
      expect(result.code).toBe(0);
      return JSON.parse(result.output) as CapabilitySummary;
    },
  };
}

export const connectChatgpt = ['connect', '--provider', 'chatgpt'];
export const connectOpenai = ['connect', '--provider', 'openai', '--key-stdin'];
export const models = (provider: string) => ['models', '--provider', provider];

export type Installation = Awaited<ReturnType<typeof installation>>;

export const refresh = ['refresh', '--provider', 'chatgpt'];
export const removeChatgpt = ['disconnect', '--provider', 'chatgpt'];

export const registrationOf = (opened: ConnectionHome) => opened.state().clients[0]!;

/** Writes past the command, to make a state only an interrupted or newer one leaves. */
export async function alterRecords(
  home: string,
  change: (opened: ConnectionHome) => Promise<void>,
): Promise<void> {
  const opened = (await openConnectionHome({
    installation: readInstallation(home)!,
    access: 'write',
  }))!;
  try {
    await change(opened);
  } finally {
    opened.close();
  }
}

/** Replaces one sealed sign-in record, past the commands. */
export function put(
  home: string,
  key: (opened: ConnectionHome) => string,
  value: unknown,
): Promise<void> {
  return alterRecords(home, async (opened) => {
    const stored = await opened.signInStore.read(key(opened));
    await opened.signInStore.write(key(opened), value, stored?.revision);
  });
}

/** Empties the sealing key, after which nothing in the connection home can be read. */
export async function emptySealingKey(home: string): Promise<void> {
  const bungalow = await openLocalBungalow({
    name: 'corvidae-worker',
    root: join(home, 'model-connections'),
    access: 'write',
  });
  await bungalow.deploymentSecrets.write('worker-connection-key', '');
  bungalow.close();
}

/** Both providers connected, then the sealing key emptied: only a removal is left to do. */
export async function unreadableHome() {
  const worker = await installation();
  await worker.run(connectChatgpt);
  await worker.run(connectOpenai);
  await emptySealingKey(worker.home);
  return worker;
}

export const removalLeft = (worker: Installation) =>
  existsSync(join(worker.home, 'model-connections.removing'));
export const connectionsLeft = (worker: Installation) =>
  existsSync(join(worker.home, 'model-connections'));

/**
 * Ports under which the process dies once it has made `last` record writes and token or revocation
 * requests. A later one is never made. The request it dies at reaches the issuer, and the answer is
 * lost. `made` is how many the command really made, which is what the tests below are drawn from.
 */
export function dyingAfter(worker: Installation, last: number) {
  let made = 0;
  const step = () => {
    made += 1;
    if (made > last) throw new Error('the process is gone');
  };
  return {
    ports: {
      beforeWrite: step,
      wait: () => Promise.resolve(),
      fetch: async (input: string, init?: RequestInit) => {
        if (!/\/oauth\/(token|revoke)$/.test(input)) {
          if (made >= last) throw new Error('the process is gone');
          return worker.world.fetch(input, init);
        }
        step();
        const answer = await worker.world.fetch(input, init);
        if (made === last) throw new TypeError('the answer was lost');
        return answer;
      },
    } satisfies Partial<ConnectionPorts>,
    made: () => made,
  };
}

/** The refresh tokens the issuer would still honor. */
export function liveTokens({ world }: Installation): string[] {
  const dead = new Set([
    ...world.issuer.revokedTokens,
    ...world.issuer.requestsTo('/oauth/token').map(({ form }) => form.get('refresh_token')),
  ]);
  return world.issuer.issuedTokens.filter(
    (token) => token.startsWith('refresh-token-') && !dead.has(token),
  );
}

/**
 * Disconnects, and holds it to the one rule: unless an earlier disconnect already reported it, no
 * token the issuer still honors is left behind one that says `confirmed` or that nothing is there.
 */
export async function honestDisconnect(
  worker: Installation,
  reported: Set<string>,
): Promise<number> {
  const result = await worker.run(removeChatgpt);
  expect([0, 4, 5]).toContain(result.code);
  if (result.code !== 4)
    expect(liveTokens(worker).filter((token) => !reported.has(token))).toEqual([]);
  else for (const token of liveTokens(worker)) reported.add(token);
  return result.code;
}
