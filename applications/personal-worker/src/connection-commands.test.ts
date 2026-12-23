/**
 * COR-3267: connecting, using and removing a model account, in process over a fake issuer, a fake
 * provider and a real loopback listener.
 */
import {
  chmodSync,
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { openLocalBungalow } from '@lostgradient/bungalow';
import {
  credentialKeyOf,
  credentialSecretName,
  parseCredentialKey,
  SEALED_CREDENTIAL_FORMAT,
  SEALED_CREDENTIAL_VERSION,
} from '@lostgradient/model-connections/credential-store';
import { quietFor, waitUntil } from '@lostgradient/testing';
import { rejectionOf } from '@lostgradient/testing/promise-outcome';
import { afterEach, describe, expect, test } from 'bun:test';

import type { CapabilitySummary, ConnectionsReport } from './connection-commands.ts';
import { openConnectionHome, type ConnectionHome } from './connection-home.ts';
import { chatgptAccount, type ConnectionPorts } from './connection-session.ts';
import {
  createProviderWorld,
  quotaExhausted,
  secretsOf,
  unauthorized,
  type ProviderWorld,
} from './connection.test-support.ts';
import type { CredentialInput } from './credential-input.ts';
import type { HostProbes } from './host-profile.ts';
import { instanceGuardFileName, readInstallation } from './installation.ts';
import { acquireGuard } from './instance-guard.ts';
import {
  freshDirectory,
  invoke,
  personalMachine,
  removeFreshDirectories,
  snapshot,
} from './worker.test-support.ts';

afterEach(removeFreshDirectories);

const API_KEY = 'sk-synthetic-KEY-ALPHA-0000000000';

const inContainer: HostProbes = { ...personalMachine, environment: { container: 'docker' } };

/** One installation and everything its commands have said. */
async function installation(world?: ProviderWorld) {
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

const connectChatgpt = ['connect', '--provider', 'chatgpt'];
const connectOpenai = ['connect', '--provider', 'openai', '--key-stdin'];
const models = (provider: string) => ['models', '--provider', provider];

describe('a permitted connection', () => {
  test('connects both providers, survives a new process and lists each with its own credential', async () => {
    const worker = await installation();
    expect(await worker.states()).toEqual({ chatgpt: 'not_connected', openai: 'not_connected' });

    expect(await worker.code(connectChatgpt)).toBe(0);
    expect(await worker.code(connectOpenai)).toBe(0);

    expect(await worker.states()).toEqual({ chatgpt: 'connected', openai: 'connected' });
    const planModels = await worker.run(models('chatgpt'));
    const keyModels = await worker.run([...models('openai'), '--json']);
    expect(planModels.output).toContain('plan-model');
    expect(JSON.parse(keyModels.output)).toEqual({
      version: 1,
      provider: 'openai',
      billing: 'api-key',
      models: ['key-model'],
    });
    expect(worker.world.providerCalls).toHaveLength(2);
    expect(worker.world.providerCalls[0]).toStartWith('access-token-');
    expect(worker.world.providerCalls[1]).toBe(API_KEY);
  });

  test('prints no token, key, verifier, address or account identifier, and seals what it stores', async () => {
    const worker = await installation();
    for (const command of [
      connectChatgpt,
      connectOpenai,
      models('chatgpt'),
      models('openai'),
      ['refresh', '--provider', 'chatgpt'],
      ['capability', '--share'],
      ['capability'],
      ['connections'],
      connectChatgpt,
    ])
      expect(await worker.code(command)).toBe(0);
    worker.world.provider.answer = unauthorized;
    await worker.run(models('chatgpt'));
    await worker.run(models('openai'));

    const written = `${worker.transcript.join('\n')}\n${Object.values(snapshot(worker.home)).join('\n')}`;
    const secrets = [...secretsOf(worker.world), API_KEY];
    expect(secrets.length).toBeGreaterThan(8);
    expect(secrets.filter((secret) => written.includes(secret))).toEqual([]);
    expect(written).not.toContain('auth.openai.com');
    expect(worker.transcript.join('\n')).not.toContain('issued-client');
    expect(existsSync(join(worker.home, 'sign-in-redirect.html'))).toBe(false);
  });

  test('keeps every entry readable only by its owner, whatever the process allows', async () => {
    const before = process.umask(0);
    try {
      const worker = await installation();
      await worker.run(connectChatgpt);
      await worker.run(connectOpenai);
      const open = Object.entries(snapshot(join(worker.home, 'model-connections'))).filter(
        ([, entry]) => !/^(?:directory 700$|600 )/.test(entry),
      );

      expect(open).toEqual([]);
    } finally {
      process.umask(before);
    }
  });

  test('is not selectable by another installation, even from a copy of its records', async () => {
    const first = await installation();
    await first.run(connectChatgpt);
    await first.run(connectOpenai);
    const second = await installation(first.world);
    cpSync(join(first.home, 'model-connections'), join(second.home, 'model-connections'), {
      recursive: true,
    });

    expect(await second.states()).toEqual({ chatgpt: 'not_connected', openai: 'not_connected' });
    expect(await second.code(models('openai'))).toBe(5);
    expect(await second.code(models('chatgpt'))).toBe(5);
    expect(first.world.providerCalls).toEqual([]);
  });
});

describe('a profile that is not permitted', () => {
  test.each([
    ['a container variable', inContainer],
    [
      'a Kubernetes pod',
      { ...personalMachine, environment: { KUBERNETES_SERVICE_HOST: '10.0.0.1' } },
    ],
    ['a container marker file', { ...personalMachine, inspect: () => undefined }],
    [
      'an unreadable marker',
      {
        ...personalMachine,
        inspect: () => {
          throw Object.assign(new Error('denied'), { code: 'EACCES' });
        },
      },
    ],
    ['another platform', { ...personalMachine, platform: 'win32' }],
  ])('%s starts no sign-in, takes no key and advertises nothing', async (_name, probes) => {
    const worker = await installation();
    worker.setProbes(probes);
    const before = snapshot(worker.home);

    let keysRead = 0;

    for (const command of [
      connectChatgpt,
      connectOpenai,
      ['connections'],
      ['capability'],
      ['capability', '--share'],
      models('openai'),
      ['refresh', '--provider', 'chatgpt'],
    ]) {
      const result = await worker.run(command, {
        onKeyRead: () => {
          keysRead += 1;
        },
      });
      expect(result.code).toBe(9);
      expect(result.errors).toContain('(reason: ineligible)');
      expect(result.output).toBe('');
    }
    expect(keysRead).toBe(0);
    expect(snapshot(worker.home)).toEqual(before);
    expect(worker.world.issuer.requests).toEqual([]);
    expect(worker.world.providerCalls).toEqual([]);
  });

  test('advertises and calls nothing already connected, and still removes it', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    await worker.run(['capability', '--share']);
    const issued = worker.world.issuer.requests.length;
    worker.setProbes(inContainer);

    expect(await worker.code(['capability'])).toBe(9);
    expect(await worker.code(models('chatgpt'))).toBe(9);
    const removed = await worker.run(['disconnect', '--provider', 'chatgpt']);

    // Nothing could be sent, so the provider confirmed no revocation.
    expect(removed.code).toBe(4);
    expect(worker.world.issuer.requests).toHaveLength(issued);
    expect(worker.world.providerCalls).toEqual([]);
    worker.setProbes(personalMachine);
    expect(await worker.state('chatgpt')).toBe('not_connected');
  });

  test.each([
    ['while the code is exchanged', '/oauth/token'],
    ['once the answer is verified', '/jwks.json'],
  ])('that appears %s writes no credential and binds nothing', async (_name, request) => {
    const worker = await installation();

    const result = await worker.run(connectChatgpt, {
      ports: {
        fetch: async (input, init) => {
          const answer = await worker.world.fetch(input, init);
          if (input.endsWith(request)) worker.setProbes(inContainer);
          return answer;
        },
      },
    });

    expect(result.code).toBe(9);
    worker.setProbes(personalMachine);
    expect(await worker.state('chatgpt')).toBe('not_connected');
    // Not written and then cleared: never written.
    expect(await writtenRegistrations(worker.home)).toBe(0);
  });

  test('hands out no token, even one that needs no renewal', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);

    await alterRecords(worker.home, async (opened) => {
      const account = chatgptAccount(opened, {
        fetch: worker.world.fetch,
        openPage: worker.world.openPage,
        probes: inContainer,
      });
      const refusal = await rejectionOf(account.accessToken());
      expect(refusal).toMatchObject({ reason: 'ineligible' });
    });
  });

  test.each([
    ['the home is made', 1, 'not_connected'],
    ['the key is stored', 2, 'reauthorize_required'],
    ['the connection is recorded', 4, 'reauthorize_required'],
  ])('that appears once %s goes no further', async (_name, at, state) => {
    const worker = await installation();
    let writes = 0;

    const result = await worker.run(connectOpenai, {
      ports: {
        afterWrite: () => {
          writes += 1;
          if (writes === at) worker.setProbes(inContainer);
        },
      },
    });

    expect(result.code).toBe(9);
    expect(writes).toBe(at);
    worker.setProbes(personalMachine);
    expect(await worker.state('openai')).toBe(state);
  });

  test.each([
    ['answers', 200],
    ['fails', 503],
  ])('that appears while the provider %s lists nothing', async (_name, status) => {
    const worker = await installation();
    await worker.run(connectOpenai);
    worker.world.provider.answer = () => {
      worker.setProbes(inContainer);
      return new Response('{"data":[{"id":"key-model"}]}', { status });
    };

    const result = await worker.run(models('openai'));

    expect(result.code).toBe(9);
    expect(result.output).toBe('');
  });

  test('that appears after the key is read stores no key', async () => {
    const worker = await installation();
    const result = await worker.run(connectOpenai, {
      onKeyRead: () => worker.setProbes(inContainer),
    });

    expect(result.code).toBe(9);
    expect(existsSync(join(worker.home, 'model-connections'))).toBe(false);
  });
});

/** How many registrations had a credential record written at all. */
async function writtenRegistrations(home: string): Promise<number> {
  const opened = (await openConnectionHome({
    installation: readInstallation(home)!,
    access: 'read',
  }))!;
  try {
    const records = await Promise.all(
      opened.state().clients.map((client) => opened.signInStore.read(client)),
    );
    return records.filter((record) => record !== undefined).length;
  } finally {
    opened.close();
  }
}

/** The registrations that hold tokens, read back through the sealed records. */
async function storedCredentials(home: string): Promise<string[]> {
  const opened = await openConnectionHome({
    installation: readInstallation(home)!,
    access: 'read',
  });
  try {
    const held: string[] = [];
    for (const client of opened!.state().clients) {
      const record = await opened!.signInStore.read(client);
      if ((record?.value as { tokens?: unknown } | undefined)?.tokens != null) held.push(client);
    }
    return held;
  } finally {
    opened?.close();
  }
}

describe('a connection that cannot be used', () => {
  test.each([
    ['exhausted', quotaExhausted, 7, 'quota_exhausted'],
    ['rejected', unauthorized, 6, 'reauthorize_required'],
    ['unavailable', () => new Response('', { status: 503 }), 8, 'provider_unavailable'],
  ] as const)(
    '%s: says so with its own exit code and calls no other connection',
    async (_name, answer, code, reason) => {
      for (const provider of ['chatgpt', 'openai'] as const) {
        const worker = await installation();
        await worker.run(connectChatgpt);
        await worker.run(connectOpenai);
        worker.world.provider.answer = answer;

        const result = await worker.run(models(provider));

        expect(result.code).toBe(code);
        expect(result.errors).toContain(`${provider}: `);
        expect(result.errors).toContain(`(reason: ${reason})`);
        expect(worker.world.providerCalls).toHaveLength(1);
        expect(worker.world.providerCalls[0] === API_KEY).toBe(provider === 'openai');
      }
    },
  );

  test('missing: exits 5 with no call anywhere', async () => {
    const worker = await installation();
    await worker.run(connectOpenai);

    const result = await worker.run(models('chatgpt'));

    expect(result.code).toBe(5);
    expect(result.errors).toContain('(reason: not_connected)');
    expect(worker.world.providerCalls).toEqual([]);
  });

  test('expired beyond renewal: asks to connect again with no call to any provider', async () => {
    let now = Date.now();
    const world = await createProviderWorld({ now: () => now });
    const worker = await installation(world);
    const clock = { ports: { now: () => now } };
    await worker.run(connectChatgpt, clock);
    await worker.run(connectOpenai, clock);
    for (const token of world.issuer.issuedTokens) world.issuer.retire(token);
    now += 4000 * 1000;

    const result = await worker.run(models('chatgpt'), clock);

    expect(result.code).toBe(6);
    expect(world.providerCalls).toEqual([]);
    expect(await worker.state('chatgpt')).toBe('reauthorize_required');
    expect(await worker.state('openai')).toBe('connected');
  });

  test('without the plan scope: is refused as not permitted and leaves no credential', async () => {
    const worker = await installation();
    worker.world.issuer.state.scope = 'openid profile email offline_access';

    const result = await worker.run(connectChatgpt);

    expect(result.code).toBe(9);
    expect(await worker.state('chatgpt')).toBe('not_connected');
    expect(await storedCredentials(worker.home)).toEqual([]);
  });
});

/** Empties the sealing key, after which nothing in the connection home can be read. */
async function emptySealingKey(home: string): Promise<void> {
  const bungalow = await openLocalBungalow({
    name: 'corvidae-worker',
    root: join(home, 'model-connections'),
    access: 'write',
  });
  await bungalow.deploymentSecrets.write('worker-connection-key', '');
  bungalow.close();
}

/** Writes past the command, to make a state only an interrupted or newer one leaves. */
async function alterRecords(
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

describe('records the commands did not finish or did not write', () => {
  test('a key that is not the one connected is never sent', async () => {
    const worker = await installation();
    await worker.run(connectOpenai);
    await alterRecords(worker.home, (opened) => opened.writeApiKey('sk-synthetic-unrecorded'));

    expect(await worker.state('openai')).toBe('reauthorize_required');
    expect(await worker.code(models('openai'))).toBe(6);
    expect(worker.world.providerCalls).toEqual([]);
  });

  test('state from a newer version is refused and left as it is', async () => {
    const worker = await installation();
    await worker.run(connectOpenai);
    await alterRecords(worker.home, (opened) => opened.save({ version: 2 } as never));
    const before = snapshot(worker.home);

    for (const command of [
      ['connections'],
      connectOpenai,
      models('openai'),
      ['disconnect', '--provider', 'openai'],
    ]) {
      const result = await worker.run(command);
      expect(result.code).toBe(3);
      expect(result.errors).toContain('newer version');
    }
    expect(snapshot(worker.home)).toEqual(before);
    expect(worker.world.providerCalls).toEqual([]);
  });
});

describe('sign-in races', () => {
  test('a timed-out sign-in closes its listener, and its callback never replaces the next binding', async () => {
    const worker = await installation();
    const deadline = new AbortController();
    let stale = '';
    const abandoned = await worker.run(connectChatgpt, {
      deadline: deadline.signal,
      ports: {
        openPage: async (page) => {
          stale = worker.world.approve(page);
          deadline.abort();
        },
      },
    });
    expect(abandoned.code).toBe(3);
    expect(abandoned.errors).toContain('No sign-in arrived');
    expect(worker.world.issuer.requestsTo('/oauth/token')).toEqual([]);

    worker.world.browser.subject = 'SYNTHETIC-SUBJECT-BRAVO';
    const statuses: number[] = [];
    const connected = await worker.run(connectChatgpt, {
      ports: {
        openPage: async (page) => {
          const current = worker.world.approve(page);
          const replayed = new URL(current);
          replayed.search = new URL(stale).search;
          const replay = await fetch(replayed);
          statuses.push(replay.status);
          await fetch(current);
        },
      },
    });

    expect(statuses).toEqual([400]);
    expect(connected.code).toBe(0);
    expect(await worker.state('chatgpt')).toBe('connected');
    const exchanged = worker.world.issuer
      .requestsTo('/oauth/token')
      .map(({ form }) => form.get('code'));
    expect(exchanged).not.toContain(new URL(stale).searchParams.get('code'));
  });

  test('a denied sign-in changes nothing', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    const summaryBefore = await worker.code(['capability', '--share']);

    const denied = await worker.run(connectChatgpt, {
      ports: {
        openPage: async (page) => {
          await fetch(worker.world.approve(page, { error: 'access_denied' }));
        },
      },
    });

    expect(summaryBefore).toBe(0);
    expect(denied.code).toBe(3);
    expect(await worker.state('chatgpt')).toBe('connected');
    expect(await worker.code(['capability'])).toBe(0);
  });

  test('a second command that writes is refused while a sign-in waits, and writes nothing', async () => {
    const worker = await installation();
    await worker.run(connectOpenai);
    const results: number[] = [];

    const connected = await worker.run(connectChatgpt, {
      ports: {
        openPage: async (page) => {
          for (const command of [
            ['disconnect', '--provider', 'openai'],
            models('openai'),
            ['refresh', '--provider', 'chatgpt'],
            ['capability', '--share'],
            // A command that only reads takes no guard.
            ['connections'],
          ])
            results.push(await worker.code(command));
          await fetch(worker.world.approve(page));
        },
      },
    });

    expect(results).toEqual([3, 3, 3, 3, 0]);
    expect(connected.code).toBe(0);
    expect(await worker.state('openai')).toBe('connected');
    expect(worker.world.providerCalls).toEqual([]);
  });
});

describe('disconnect', () => {
  test('is refused while a renewal is in flight, and afterwards revokes the renewed credential', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    const during: number[] = [];
    worker.world.issuer.state.onToken = async () => {
      during.push(await worker.code(['disconnect', '--provider', 'chatgpt']));
      return undefined;
    };

    expect(await worker.code(['refresh', '--provider', 'chatgpt'])).toBe(0);
    const renewed = worker.world.issuer.issuedTokens.filter((token) =>
      token.startsWith('refresh-token-'),
    );
    expect(await worker.code(['disconnect', '--provider', 'chatgpt'])).toBe(0);

    expect(during).toEqual([3]);
    expect(renewed).toHaveLength(2);
    expect(worker.world.issuer.revokedTokens).toEqual([renewed[1]!]);
    expect(await storedCredentials(worker.home)).toEqual([]);
  });

  test('revokes and removes a ChatGPT credential and only that one', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    await worker.run(connectOpenai);

    const result = await worker.run(['disconnect', '--provider', 'chatgpt', '--json']);

    expect(JSON.parse(result.output)).toEqual({
      version: 1,
      provider: 'chatgpt',
      local: 'removed',
      remoteRevocation: 'confirmed',
      requestSent: true,
      removedEveryConnection: false,
      earlier: false,
      unfinished: false,
    });
    expect(result.code).toBe(0);
    expect(worker.world.issuer.revokedTokens).toHaveLength(1);
    expect(await worker.states()).toEqual({ chatgpt: 'not_connected', openai: 'connected' });
    expect(await worker.code(models('chatgpt'))).toBe(5);
    expect(worker.world.providerCalls).toEqual([]);
    expect(await worker.code(['disconnect', '--provider', 'chatgpt'])).toBe(5);
  });

  test('removes an API key and then signs in the same ChatGPT account again', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    await worker.run(connectOpenai);
    await worker.run(['disconnect', '--provider', 'chatgpt']);

    expect(await worker.code(['disconnect', '--provider', 'openai'])).toBe(0);
    expect(await worker.code(connectChatgpt)).toBe(0);

    expect(await worker.states()).toEqual({ chatgpt: 'connected', openai: 'not_connected' });
  });

  test('says when the issuer does not confirm the revocation', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    worker.world.issuer.state.onRevocation = () => new Response('', { status: 503 });

    const result = await worker.run(['disconnect', '--provider', 'chatgpt']);

    expect(result.code).toBe(4);
    expect(await worker.state('chatgpt')).toBe('not_connected');
    expect(await storedCredentials(worker.home)).toEqual([]);
  });
});

describe('the capability summary', () => {
  test('is off until the owner opts in, and holds only the versioned fields', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    await worker.run(connectOpenai);
    const off = await worker.run(['capability']);
    expect(off.code).toBe(3);
    expect(off.output).toBe('');

    await worker.run(['capability', '--share']);
    const summary = await worker.summary();

    expect(summary.generation).toMatch(/^[0-9a-f]{64}$/);
    expect({ ...summary, generation: '' }).toEqual({
      version: 1,
      generation: '',
      providers: [
        {
          provider: 'chatgpt',
          mode: 'plan',
          billing: 'plan',
          workloads: ['interactive', 'unattended'],
        },
        {
          provider: 'openai',
          mode: 'api-key',
          billing: 'api-key',
          workloads: ['interactive', 'unattended'],
        },
      ],
    });
    expect(await worker.summary()).toEqual(summary);
  });

  test('is stale after a renewal, while the opt-in stands', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    await worker.run(['capability', '--share']);
    const before = await worker.summary();

    expect(await worker.code(['refresh', '--provider', 'chatgpt'])).toBe(0);
    const after = await worker.summary();

    expect(worker.world.issuer.requestsTo('/oauth/token')).toHaveLength(2);
    expect(after.providers).toEqual(before.providers);
    expect(after.generation).not.toBe(before.generation);
  });

  test.each([
    ['a reconnect', connectChatgpt],
    ['a replaced key', connectOpenai],
    ['a sign-out', ['disconnect', '--provider', 'chatgpt']],
    ['withdrawing it', ['capability', '--withdraw']],
  ])('is withdrawn by %s', async (_name, command) => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    await worker.run(['capability', '--share']);

    expect(await worker.code(command)).toBe(0);
    const result = await worker.run(['capability']);

    expect(result.code).toBe(3);
    expect(result.output).toBe('');
  });

  test('is withdrawn by a policy other than the one it was given under', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    await worker.run(['capability', '--share']);
    await alterRecords(worker.home, (opened) =>
      opened.save({ ...opened.state(), summary: { policy: 'an earlier policy' } }),
    );

    const result = await worker.run(['capability']);

    expect(result.code).toBe(3);
    expect(result.errors).toContain('because the policy changed');
  });

  test('cannot be shared with nothing connected', async () => {
    const worker = await installation();

    expect(await worker.code(['capability', '--share'])).toBe(5);
    expect(await worker.code(['capability', '--withdraw'])).toBe(0);
    expect(existsSync(join(worker.home, 'model-connections'))).toBe(false);
  });
});

const refresh = ['refresh', '--provider', 'chatgpt'];
const removeChatgpt = ['disconnect', '--provider', 'chatgpt'];
const removeOpenai = ['disconnect', '--provider', 'openai'];

type Installation = Awaited<ReturnType<typeof installation>>;

/** The newest refresh token the issuer has handed out. */
function newestToken({ world }: Installation): string {
  return world.issuer.issuedTokens.findLast((token) => token.startsWith('refresh-token-'))!;
}

async function removeChatgptReport(worker: Installation): Promise<Record<string, unknown>> {
  const result = await worker.run([...removeChatgpt, '--json']);
  return JSON.parse(result.output) as Record<string, unknown>;
}

/** Ports whose first `failures` record writes after the issuer answers a token request fail. */
function failingSave(worker: Installation, failures: number): Partial<ConnectionPorts> {
  let left = 0;
  return {
    fetch: async (input, init) => {
      const answer = await worker.world.fetch(input, init);
      if (input.endsWith('/oauth/token')) left = failures;
      return answer;
    },
    beforeWrite: () => {
      if (left === 0) return;
      left -= 1;
      throw Object.assign(new Error('read-only'), { code: 'EROFS' });
    },
  };
}

describe('a renewal that cannot be saved', () => {
  test('is never reported as renewed, and no sign-out claims to have revoked it', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);

    const result = await worker.run(refresh, { ports: failingSave(worker, Infinity) });

    expect(result.code).toBe(6);
    expect(result.output).toBe('');
    expect(result.errors).toContain('renewed but could not be saved');
    expect(result.errors).toContain('(reason: reauthorize_required)');
    const removed = await worker.run(removeChatgpt);
    expect(removed.code).toBe(4);
    expect(removed.output).toContain('may still be active');
    expect(worker.world.issuer.revokedTokens).not.toContain(newestToken(worker));
  });

  test('that cannot be noted first is never requested, and blames the home', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    const issuedBefore = worker.world.issuer.requestsTo('/oauth/token').length;

    const result = await worker.run(refresh, {
      ports: {
        beforeWrite: () => {
          throw Object.assign(new Error('read-only'), { code: 'EROFS' });
        },
      },
    });

    expect(result.code).toBe(3);
    expect(result.errors).toContain('no token request was sent');
    expect(worker.world.issuer.requestsTo('/oauth/token')).toHaveLength(issuedBefore);
    expect(await worker.code(removeChatgpt)).toBe(0);
  });

  test('is saved on the second try, and then signs out as usual', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);

    expect(await worker.code(refresh, { ports: failingSave(worker, 1) })).toBe(0);

    expect(await worker.code(removeChatgpt)).toBe(0);
    expect(worker.world.issuer.revokedTokens).toEqual([newestToken(worker)]);
  });

  test('during a model list fails the command, whatever the provider answered', async () => {
    let now = Date.now();
    const worker = await installation(await createProviderWorld({ now: () => now }));
    await worker.run(connectChatgpt, { ports: { now: () => now } });
    now += 3600 * 1000;

    const result = await worker.run(models('chatgpt'), {
      ports: { ...failingSave(worker, Infinity), now: () => now },
    });

    expect(result.code).toBe(6);
    expect(result.output).toBe('');
    expect(result.errors).toContain('renewed but could not be saved');
    expect(await worker.code(removeChatgpt, { ports: { now: () => now } })).toBe(4);
  });

  test('is still not claimed revoked after a later renewal is refused', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    await worker.run(refresh, { ports: failingSave(worker, Infinity) });

    expect(await worker.code(refresh)).toBe(6);

    expect(await worker.code(removeChatgpt)).toBe(4);
  });

  test.each([
    ['no answer', () => Promise.reject(new TypeError('no route')), 4],
    ['a server error', () => Promise.resolve(new Response('', { status: 503 })), 4],
    [
      'a refusal',
      () => Promise.resolve(new Response('{"error":"temporarily_unavailable"}', { status: 400 })),
      0,
    ],
  ] as const)('after %s, a sign-out claims only what it knows', async (_name, answer, code) => {
    const worker = await installation();
    await worker.run(connectChatgpt);

    const result = await worker.run(refresh, {
      ports: {
        fetch: (input, init) =>
          input.endsWith('/oauth/token') ? answer() : worker.world.fetch(input, init),
      },
    });

    expect(result.code).toBe(8);
    expect(await worker.code(removeChatgpt)).toBe(code);
  });

  test('after no answer, a later renewal that is saved does not settle it', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    await worker.run(refresh, {
      ports: {
        fetch: (input, init) =>
          input.endsWith('/oauth/token')
            ? Promise.reject(new TypeError('no route'))
            : worker.world.fetch(input, init),
      },
    });

    expect(await worker.code(refresh)).toBe(0);
    expect(await worker.code(removeChatgpt)).toBe(4);
  });
});

/** A request that never answers and ends only when its signal does, as a stalled issuer's would. */
function stalled(init: RequestInit | undefined, started: () => void): Promise<Response> {
  const signal = init!.signal!;
  const ended = new Promise<Response>((_resolve, reject) => {
    const end = () => reject(new DOMException('ended', 'AbortError'));
    if (signal.aborted) return end();
    signal.addEventListener('abort', end, { once: true });
  });
  started();
  return ended;
}

/** Connects with a deadline that the token exchange outlives: the answer still arrives. */
function answeringLate(worker: Installation) {
  const deadline = new AbortController();
  return worker.run(connectChatgpt, {
    deadline: deadline.signal,
    ports: {
      fetch: async (input, init) => {
        const answer = await worker.world.fetch(input, init);
        if (input.endsWith('/oauth/token')) deadline.abort();
        return answer;
      },
    },
  });
}

describe('a sign-in that outlasts --timeout', () => {
  test('ends a stalled exchange, stores nothing and does not claim nothing arrived', async () => {
    const worker = await installation();
    const deadline = new AbortController();

    const result = await worker.run(connectChatgpt, {
      deadline: deadline.signal,
      ports: {
        fetch: (input, init) =>
          input.endsWith('/oauth/token')
            ? stalled(init, () => deadline.abort())
            : worker.world.fetch(input, init),
      },
    });

    expect(result.code).toBe(3);
    expect(result.errors).toContain('did not finish');
    expect(result.errors).toContain('provider may still hold');
    expect(await worker.state('chatgpt')).toBe('not_connected');
    expect(await storedCredentials(worker.home)).toEqual([]);
    expect(await worker.code(removeChatgpt)).toBe(4);
  });

  test('revokes what an exchange that answers afterwards was issued', async () => {
    const worker = await installation();

    const result = await answeringLate(worker);

    expect(result.code).toBe(3);
    expect(result.errors).toContain('What it was issued is revoked.');
    expect(result.errors).not.toContain('Nothing changed');
    expect(worker.world.issuer.revokedTokens).toEqual([newestToken(worker)]);
    expect(await worker.state('chatgpt')).toBe('not_connected');
    expect(await storedCredentials(worker.home)).toEqual([]);
  });

  test('wins or loses whole, whichever write the deadline passes at', async () => {
    const outcomes: number[] = [];
    for (let write = 1; ; write += 1) {
      const worker = await installation();
      const deadline = new AbortController();
      let writes = 0;
      const result = await worker.run(connectChatgpt, {
        deadline: deadline.signal,
        ports: {
          afterWrite: () => {
            writes += 1;
            if (writes === write) deadline.abort();
          },
        },
      });
      outcomes.push(result.code);
      if (result.code === 0) expect(await worker.state('chatgpt')).toBe('connected');
      else {
        expect(result.errors).toContain('seconds.');
        expect(await worker.state('chatgpt')).not.toBe('connected');
        expect(await storedCredentials(worker.home)).toEqual([]);
        const issued = worker.world.issuer.issuedTokens.length > 0;
        if (issued) expect(worker.world.issuer.revokedTokens).toEqual([newestToken(worker)]);
      }
      if (writes < write) break;
    }
    expect(outcomes).toContain(3);
    expect(outcomes.at(-1)).toBe(0);
  });

  test('says the earlier connection is gone when it was signing that account in again', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);

    const result = await answeringLate(worker);

    expect(result.code).toBe(3);
    expect(result.errors).toContain('earlier connection was removed');
    expect(result.errors).not.toContain('Nothing changed');
    expect(await worker.state('chatgpt')).toBe('not_connected');
    expect(await storedCredentials(worker.home)).toEqual([]);
  });

  test('says the provider may hold it when the revocation fails', async () => {
    const worker = await installation();
    worker.world.issuer.state.onRevocation = () => new Response('', { status: 503 });

    const result = await answeringLate(worker);

    expect(result.code).toBe(3);
    expect(result.errors).toContain('provider may still hold');
    expect(await storedCredentials(worker.home)).toEqual([]);
    expect(await worker.code(removeChatgpt)).toBe(4);
  });

  test('says a credential remains when it cannot be cleared, and a rerun clears it', async () => {
    const worker = await installation();
    const deadline = new AbortController();
    let fail = false;
    worker.world.issuer.state.onRevocation = () => {
      fail = true;
      return undefined;
    };

    const result = await worker.run(connectChatgpt, {
      deadline: deadline.signal,
      ports: {
        fetch: async (input, init) => {
          const answer = await worker.world.fetch(input, init);
          if (input.endsWith('/oauth/token')) deadline.abort();
          return answer;
        },
        // Every write from the failed revocation on fails, the cleanup's own among them.
        beforeWrite: () => {
          if (fail) throw new Error('read-only');
        },
      },
    });

    expect(result.code).toBe(3);
    expect(result.errors).toContain('A credential remains here: run disconnect.');
    expect(await worker.state('chatgpt')).toBe('reauthorize_required');
    expect(await storedCredentials(worker.home)).toHaveLength(1);
    worker.world.issuer.state.onRevocation = undefined;
    await worker.run(removeChatgpt);
    expect(await storedCredentials(worker.home)).toEqual([]);
  });
});

const registrationOf = (opened: ConnectionHome) => opened.state().clients[0]!;

/** Replaces one sealed sign-in record, past the commands. */
function put(home: string, key: (opened: ConnectionHome) => string, value: unknown): Promise<void> {
  return alterRecords(home, async (opened) => {
    const stored = await opened.signInStore.read(key(opened));
    await opened.signInStore.write(key(opened), value, stored?.revision);
  });
}

const chatgptRecordKeys = [
  ['the credential record', registrationOf],
  ['the account pointer', () => 'chatgpt-account'],
  ['the host record', () => 'chatgpt-sign-in-host'],
] as const;

describe('a record that cannot be read', () => {
  test.each([
    ['damaged', { version: 1, junk: true }],
    ['empty', null],
  ])('%s: says so, hides no other provider and can be disconnected', async (_name, value) => {
    for (const key of [registrationOf, () => 'chatgpt-account']) {
      const worker = await installation();
      await worker.run(connectChatgpt);
      await worker.run(connectOpenai);
      await put(worker.home, key, value);

      expect(await worker.states()).toEqual({ chatgpt: 'unreadable', openai: 'connected' });
      expect(await worker.code(models('chatgpt'))).toBe(6);
      const report = await removeChatgptReport(worker);
      // The pointer holds no token; a registration's record may have held one.
      expect(report).toMatchObject({
        remoteRevocation: key === registrationOf ? 'unconfirmed' : 'confirmed',
      });
      expect(await worker.states()).toEqual({ chatgpt: 'not_connected', openai: 'connected' });
      expect(await storedCredentials(worker.home)).toEqual([]);
      expect(await worker.code(connectChatgpt)).toBe(0);
      expect(await worker.state('chatgpt')).toBe('connected');
    }
  });

  test.each(chatgptRecordKeys)(
    '%s of a newer version is neither replaced nor removed',
    async (_name, key) => {
      const worker = await installation();
      await worker.run(connectChatgpt);
      await worker.run(connectOpenai);
      await put(worker.home, key, { version: 2 });
      const before = snapshot(worker.home);

      expect(await worker.states()).toEqual({ chatgpt: 'newer_version', openai: 'connected' });
      for (const command of [connectChatgpt, removeChatgpt, models('chatgpt'), refresh]) {
        const result = await worker.run(command);
        expect(result.code).toBe(3);
        expect(result.errors).toContain('newer version');
      }
      expect(snapshot(worker.home)).toEqual(before);
    },
  );

  test('a damaged API key record can be disconnected or replaced', async () => {
    for (const command of [removeOpenai, connectOpenai]) {
      const worker = await installation();
      await worker.run(connectOpenai);
      await alterRecords(worker.home, async (opened) => {
        await opened.writeApiKey('');
      });

      expect(await worker.state('openai')).toBe('unreadable');
      expect(await worker.code(command)).toBe(command === removeOpenai ? 4 : 0);
    }
  });

  test('a state record sealed by a newer version is never removed as damaged', async () => {
    const worker = await installation();
    await worker.run(connectOpenai);
    const { installationId } = readInstallation(worker.home)!;
    const bungalow = await openLocalBungalow({
      name: 'corvidae-worker',
      root: join(worker.home, 'model-connections'),
      access: 'write',
    });
    const key = credentialKeyOf({
      ownerId: installationId,
      workspaceId: bungalow.workspaceId,
      provider: 'personal-worker',
      connectionId: 'state',
    });
    const name = credentialSecretName(parseCredentialKey(key)!);
    const sealed = JSON.parse((await bungalow.deploymentSecrets.read(name))!) as object;
    await bungalow.deploymentSecrets.write(
      name,
      JSON.stringify({ ...sealed, version: SEALED_CREDENTIAL_VERSION + 1 }),
    );
    bungalow.close();
    const before = snapshot(worker.home);

    for (const command of [removeOpenai, connectOpenai]) {
      const result = await worker.run(command);
      expect(result.code).toBe(3);
      expect(result.errors).toContain('newer version');
    }
    expect(snapshot(worker.home)).toEqual(before);
  });

  test('an emptied sealing key does not strand the home', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    await worker.run(connectOpenai);
    await emptySealingKey(worker.home);

    expect(await worker.states()).toEqual({ chatgpt: 'unreadable', openai: 'unreadable' });
    const refused = await worker.run(connectOpenai);
    expect(refused.code).toBe(3);
    expect(refused.errors).toContain('Run disconnect');
    const removed = await worker.run([...removeOpenai, '--json']);
    expect(removed.code).toBe(4);
    expect(JSON.parse(removed.output)).toMatchObject({ removedEveryConnection: true });
    expect(await worker.code(connectOpenai)).toBe(0);
    expect(await worker.code(models('openai'))).toBe(0);
  });
});

describe('a credential the provider refuses', () => {
  test.each(['chatgpt', 'openai'])('%s: is not shown or advertised as connected', async (name) => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    await worker.run(connectOpenai);
    await worker.run(['capability', '--share']);
    worker.world.provider.answer = unauthorized;

    expect(await worker.code(models(name))).toBe(6);

    expect(await worker.state(name)).toBe('reauthorize_required');
    const summary = await worker.summary();
    const advertised: string[] = summary.providers.map(({ provider }) => provider);
    expect(advertised).toEqual(['chatgpt', 'openai'].filter((each) => each !== name));
    expect(await worker.code(models(name))).toBe(6);
    expect(worker.world.providerCalls).toHaveLength(1);
  });

  test('is connected again once it is renewed or replaced', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    await worker.run(connectOpenai);
    worker.world.provider.answer = unauthorized;
    await worker.run(models('chatgpt'));
    await worker.run(models('openai'));

    expect(await worker.code(refresh)).toBe(0);
    expect(await worker.code(connectOpenai)).toBe(0);

    expect(await worker.states()).toEqual({ chatgpt: 'connected', openai: 'connected' });
  });

  test('marks only the generation that was refused', async () => {
    const worker = await installation();
    await worker.run(connectOpenai);
    await alterRecords(worker.home, (opened) =>
      opened.save({
        ...opened.state(),
        rejected: [{ provider: 'openai', generation: 'an earlier generation' }],
      }),
    );

    expect(await worker.state('openai')).toBe('connected');
  });

  test.each([
    ['an exhausted limit', quotaExhausted],
    ['an outage', () => new Response('', { status: 503 })],
  ])('is not what %s makes it', async (_name, answer) => {
    const worker = await installation();
    await worker.run(connectOpenai);
    worker.world.provider.answer = answer;

    await worker.run(models('openai'));

    expect(await worker.state('openai')).toBe('connected');
  });
});

describe('a reconnect that is refused', () => {
  test('without the plan scope says the earlier connection is gone and what is unconfirmed', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    worker.world.issuer.state.scope = 'openid profile email offline_access';
    worker.world.issuer.state.onRevocation = () => new Response('', { status: 503 });

    const result = await worker.run(connectChatgpt);

    expect(result.code).toBe(9);
    expect(result.errors).toContain('earlier connection was removed');
    expect(result.errors).toContain('may still hold');
    worker.world.issuer.state.onRevocation = undefined;
    expect(await worker.code(removeChatgpt)).toBe(4);
  });

  test('as another account changes nothing here and claims nothing about that account', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    worker.world.browser.subject = 'SYNTHETIC-SUBJECT-BRAVO';

    const result = await worker.run(connectChatgpt);

    expect(result.code).toBe(3);
    expect(result.errors).toContain('an account other than the one signed in before is refused');
    expect(result.errors).toContain('What it was issued is revoked.');
    expect(await worker.state('chatgpt')).toBe('connected');
    expect(await worker.code(removeChatgpt)).toBe(0);
  });

  test('as another account says so when the provider may still hold that sign-in', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    worker.world.browser.subject = 'SYNTHETIC-SUBJECT-BRAVO';
    failRevocations(worker, true);

    const result = await worker.run(connectChatgpt);

    expect(result.errors).toContain('provider may still hold');
    failRevocations(worker, false);
    expect(await worker.code(removeChatgpt)).toBe(4);
  });
});

describe('a disconnect on a refused profile', () => {
  test('says that no request was sent', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    worker.setProbes(inContainer);

    const result = await worker.run(removeChatgpt);

    expect(result.code).toBe(4);
    expect(result.output).toContain('No request was sent');
  });

  test('says so in JSON too', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    worker.setProbes(inContainer);

    const report = await removeChatgptReport(worker);

    expect(report).toMatchObject({ remoteRevocation: 'unconfirmed', requestSent: false });
  });
});

/**
 * Ports under which the process dies once it has made `last` record writes and token or revocation
 * requests. A later one is never made. The request it dies at reaches the issuer, and the answer is
 * lost. `made` is how many the command really made, which is what the tests below are drawn from.
 */
function dyingAfter(worker: Installation, last: number) {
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
function liveTokens({ world }: Installation): string[] {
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
async function honestDisconnect(worker: Installation, reported: Set<string>): Promise<number> {
  const result = await worker.run(removeChatgpt);
  expect([0, 4, 5]).toContain(result.code);
  if (result.code !== 4)
    expect(liveTokens(worker).filter((token) => !reported.has(token))).toEqual([]);
  else for (const token of liveTokens(worker)) reported.add(token);
  return result.code;
}

const hour = 3600 * 1000;

type Interrupted = {
  readonly setup: readonly (readonly string[])[];
  readonly damage?: boolean;
  /** Whether the access token has expired by the time the command runs. */
  readonly expired?: boolean;
  readonly command: readonly string[];
  /** What the issuer or provider does while the command runs, and no longer. */
  readonly answering?: (world: ProviderWorld) => void;
  /** Whether the command's deadline passes as the token request is answered. */
  readonly late?: boolean;
};

const noPlan = (world: ProviderWorld) => {
  world.issuer.state.scope = 'openid profile email offline_access';
};
const failingRevocation = (world: ProviderWorld) => {
  world.issuer.state.onRevocation = () => new Response('', { status: 503 });
};

const both = [connectOpenai, connectChatgpt];

const interrupted: readonly (readonly [string, Interrupted])[] = [
  ['a first ChatGPT sign-in', { setup: [connectOpenai], command: connectChatgpt }],
  ['a repeated ChatGPT sign-in', { setup: both, command: connectChatgpt }],
  ['an API key connect', { setup: [connectChatgpt], command: connectOpenai }],
  ['a renewal', { setup: both, command: refresh }],
  ['a model list that renews', { setup: both, expired: true, command: models('chatgpt') }],
  ['a disconnect', { setup: both, command: removeChatgpt }],
  ['a disconnect of a damaged record', { setup: both, damage: true, command: removeChatgpt }],
  ['an API key disconnect', { setup: both, command: ['disconnect', '--provider', 'openai'] }],
  ['a reconnect past its deadline', { setup: both, late: true, command: connectChatgpt }],
  [
    'a reconnect past its deadline that cannot revoke',
    { setup: both, late: true, answering: failingRevocation, command: connectChatgpt },
  ],
  ['a sign-in without the plan', { setup: both, answering: noPlan, command: connectChatgpt }],
  [
    'a sign-in without the plan that cannot revoke',
    {
      setup: both,
      answering: (world) => {
        noPlan(world);
        failingRevocation(world);
      },
      command: connectChatgpt,
    },
  ],
  [
    'a disconnect that cannot revoke',
    { setup: both, answering: failingRevocation, command: removeChatgpt },
  ],
  ['sharing the capability', { setup: both, command: ['capability', '--share'] }],
  [
    'withdrawing the capability',
    { setup: [...both, ['capability', '--share']], command: ['capability', '--withdraw'] },
  ],
  [
    'a refused model list',
    {
      setup: both,
      answering: (world) => {
        world.provider.answer = unauthorized;
      },
      command: models('chatgpt'),
    },
  ],
];

/** Runs a scenario up to its command, and the command until it dies after `last` steps. */
async function interrupt(scenario: Interrupted, last: number) {
  let now = Date.now();
  const worker = await installation(await createProviderWorld({ now: () => now }));
  const clock = { now: () => now };
  for (const command of scenario.setup) await worker.run(command, { ports: clock });
  if (scenario.damage === true) await put(worker.home, registrationOf, { version: 1, junk: true });
  if (scenario.expired === true) now += hour;
  const reported = new Set<string>();
  const dying = dyingAfter(worker, last);
  const { issuer, provider } = worker.world;
  const usual = { scope: issuer.state.scope, answer: provider.answer };
  scenario.answering?.(worker.world);
  const deadline = new AbortController();
  const result = await worker.run(scenario.command, {
    ...(scenario.late === true ? { deadline: deadline.signal } : {}),
    ports: {
      ...dying.ports,
      ...clock,
      fetch: async (input, init) => {
        const answer = await dying.ports.fetch(input, init);
        if (scenario.late === true && input.endsWith('/oauth/token')) deadline.abort();
        return answer;
      },
    },
  });
  issuer.state.scope = usual.scope;
  issuer.state.onRevocation = undefined;
  provider.answer = usual.answer;
  // What an interrupted disconnect printed before it died has been told.
  if (result.output.includes('removed here'))
    for (const token of liveTokens(worker)) reported.add(token);
  return { worker, reported, made: dying.made(), clock };
}

/** Every command after an interruption answers, and leaves the other provider where it was. */
async function followUp(scenario: Interrupted, last: number): Promise<void> {
  const touchesOpenai = scenario.command.includes('openai');
  const openaiStays = async (worker: Installation) => {
    const state = await worker.state('openai');
    if (!touchesOpenai) expect(state).toBe('connected');
    else expect(['connected', 'not_connected', 'reauthorize_required']).toContain(String(state));
  };

  const first = await interrupt(scenario, last);
  await openaiStays(first.worker);
  await honestDisconnect(first.worker, first.reported);
  await openaiStays(first.worker);
  expect(await first.worker.state('chatgpt')).toBe('not_connected');
  await honestDisconnect(first.worker, first.reported);

  const second = await interrupt(scenario, last);
  const { worker, clock } = second;
  expect([0, 5, 6]).toContain(await worker.code(refresh, { ports: clock }));
  expect([0, 5, 6]).toContain(await worker.code(models('chatgpt'), { ports: clock }));
  expect(await worker.code(connectChatgpt, { ports: clock })).toBe(0);
  expect(await worker.state('chatgpt')).toBe('connected');
  await openaiStays(worker);
  await honestDisconnect(worker, second.reported);
}

describe('a command interrupted anywhere', () => {
  test.each(interrupted)(
    'after %s, every later command answers and no sign-out claims too much',
    async (_name, scenario) => {
      const whole = await interrupt(scenario, Infinity);
      expect(whole.made).toBeGreaterThan(0);
      for (let last = 0; last < whole.made; last += 1) await followUp(scenario, last);
    },
  );
});

/** A sign-in whose token request the issuer honors and whose answer comes after the deadline. */
function reconnectingLate(worker: Installation, ports: Partial<ConnectionPorts> = {}) {
  const deadline = new AbortController();
  return worker.run(connectChatgpt, {
    deadline: deadline.signal,
    ports: {
      fetch: async (input, init) => {
        const answer = await worker.world.fetch(input, init);
        if (!input.endsWith('/oauth/token')) return answer;
        deadline.abort();
        return Promise.reject(new DOMException('ended', 'AbortError'));
      },
      ...ports,
    },
  });
}

describe('a token no record names', () => {
  test.each<[string, (worker: Installation) => Promise<unknown>]>([
    [
      'a sign-in with another account that could not be revoked',
      async (worker) => {
        worker.world.browser.subject = 'SYNTHETIC-SUBJECT-BRAVO';
        failRevocations(worker, true);
        await worker.run(connectChatgpt);
        failRevocations(worker, false);
      },
    ],
    ['a reconnect the deadline ended', (worker) => reconnectingLate(worker)],
    [
      'a late reconnect that could neither revoke nor write',
      async (worker) => {
        let fail = false;
        worker.world.issuer.state.onRevocation = () => {
          fail = true;
          return new Response('', { status: 503 });
        };
        const deadline = new AbortController();
        await worker.run(connectChatgpt, {
          deadline: deadline.signal,
          ports: {
            fetch: async (input, init) => {
              const answer = await worker.world.fetch(input, init);
              if (input.endsWith('/oauth/token')) deadline.abort();
              return answer;
            },
            beforeWrite: () => {
              if (fail) throw new Error('read-only');
            },
          },
        });
        worker.world.issuer.state.onRevocation = undefined;
      },
    ],
    [
      'a lost renewal and a new sign-in',
      async (worker) => {
        await worker.run(refresh, { ports: failingSave(worker, Infinity) });
        await worker.run(connectChatgpt);
      },
    ],
    ['a second sign-in that could not revoke the first', (worker) => reconnectUnrevoked(worker)],
  ])('after %s and a saved renewal is never claimed revoked', async (_name, lose) => {
    const worker = await installation();
    await worker.run(connectChatgpt);

    await lose(worker);
    await worker.run(refresh);

    expect(await honestDisconnect(worker, new Set())).toBe(4);
  });

  test('from an earlier sign-in is named as such', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    await reconnectUnrevoked(worker);

    const result = await worker.run(removeChatgpt);

    expect(result.code).toBe(4);
    expect(result.output).toContain('An earlier sign-in may still be active');
  });

  test.each<[string, (worker: Installation) => Promise<unknown>]>([
    ['a replaced sign-in', (worker) => reconnectUnrevoked(worker)],
    ['an unreadable home', (worker) => emptySealingKey(worker.home)],
  ])('is still told after a report of %s that could not be written', async (_name, arrange) => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    await arrange(worker);

    // The write is accepted, and fails later, as one to a closed pipe does.
    const result = await worker.run(removeChatgpt, {
      writeOutput: () => Promise.reject(Object.assign(new Error('closed'), { code: 'EPIPE' })),
    });

    expect(result.code).toBe(3);
    expect(result.errors).toContain('the report could not be written (EPIPE)');
    expect(await worker.code(removeChatgpt)).toBe(4);
  });

  test('is not claimed after a refused renewal, which sends nothing to revoke', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    worker.world.issuer.retire(newestToken(worker));
    await worker.run(refresh);

    const report = await removeChatgptReport(worker);

    expect(report).toMatchObject({ remoteRevocation: 'unconfirmed', requestSent: false });
  });
});

/** A revocation endpoint that answers 503 while `failing`. */
function failRevocations(worker: Installation, failing: boolean): void {
  worker.world.issuer.state.onRevocation = failing
    ? () => new Response('', { status: 503 })
    : undefined;
}

/** Connects again while the provider will not revoke, which leaves the replaced sign-in live. */
async function reconnectUnrevoked(worker: Installation): Promise<void> {
  failRevocations(worker, true);
  await worker.run(connectChatgpt);
  failRevocations(worker, false);
}

describe('a sign-in the connect command drops is revoked', () => {
  test('a replaced one, so a later disconnect can confirm', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    const replaced = newestToken(worker);

    expect(await worker.code(connectChatgpt)).toBe(0);
    expect(worker.world.issuer.revokedTokens).toEqual([replaced]);

    const result = await worker.run(removeChatgpt);
    expect(result.output).toContain('removed here and revoked at the provider.');
    expect(result.code).toBe(0);
  });

  test('a replaced one the provider is slow to answer for, which the command waits for', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    let asked = false;
    worker.world.issuer.state.onRevocation = async () => {
      asked = true;
      await held;
      return undefined;
    };
    let finished = false;
    const connecting = worker.run(connectChatgpt).then((result) => {
      finished = true;
      return result;
    });
    await waitUntil(() => asked);
    await quietFor(100);

    expect(finished).toBe(false);
    answer();
    const result = await connecting;
    expect(result.code).toBe(0);
    expect(await worker.code(removeChatgpt)).toBe(0);
  });

  test('one for another account, which the command says', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    worker.world.browser.subject = 'SYNTHETIC-SUBJECT-BRAVO';

    const result = await worker.run(connectChatgpt);

    expect(result.errors).toContain('What it was issued is revoked.');
    expect(worker.world.issuer.revokedTokens).toEqual([newestToken(worker)]);
    expect(await worker.code(removeChatgpt)).toBe(0);
  });

  test('but one the provider did not confirm stays told, whatever is confirmed later', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    failRevocations(worker, true);
    await worker.run(connectChatgpt);
    failRevocations(worker, false);
    await worker.run(connectChatgpt);

    expect(await worker.code(removeChatgpt)).toBe(4);
  });

  test('a revoked one for another account does not settle an earlier lost answer', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    await reconnectingLate(worker);
    worker.world.browser.subject = 'SYNTHETIC-SUBJECT-BRAVO';
    await worker.run(connectChatgpt);

    expect(await worker.code(removeChatgpt)).toBe(4);
  });

  test('the replaced one does not settle a damaged record removed after it', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    // An unreadable pointer makes the next connect register again, beside the first record.
    await put(worker.home, () => 'chatgpt-account', { version: 1, junk: true });
    await worker.run(connectChatgpt);
    await put(worker.home, registrationOf, { version: 1, junk: true });

    expect(await worker.code(connectChatgpt)).toBe(0);

    expect(await worker.code(removeChatgpt)).toBe(4);
  });

  test('even when the deadline passes while it is being revoked', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    const replaced = newestToken(worker);
    const deadline = new AbortController();
    let cut: boolean | undefined;

    await worker.run(connectChatgpt, {
      deadline: deadline.signal,
      ports: {
        fetch: (input, init) => {
          if (input.endsWith('/oauth/revoke') && cut === undefined) {
            deadline.abort();
            cut = init!.signal!.aborted;
          }
          return worker.world.fetch(input, init);
        },
      },
    });

    expect(cut).toBe(false);
    expect(worker.world.issuer.revokedTokens).toContain(replaced);
  });

  test.each([
    ['at its limit', false],
    ['with its limit already past', true],
  ])('or gives up on finding where to revoke it %s', async (_name, past) => {
    const worker = await installation();
    worker.world.issuer.state.onExchanged = (body) => ({ ...(body as object), id_token: 7 });
    const cleanup = new AbortController();
    if (past) cleanup.abort();

    const result = await worker.run(connectChatgpt, {
      cleanup: cleanup.signal,
      ports: {
        fetch: (input, init) =>
          input.endsWith('/openid-configuration')
            ? stalled(init, () => queueMicrotask(() => cleanup.abort()))
            : worker.world.fetch(input, init),
      },
    });

    expect(result.code).toBe(8);
    expect(result.errors).toContain('may still hold');
  });

  test('and confirming the replaced one does not claim the new one', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    const replaced = newestToken(worker);
    worker.world.issuer.state.scope = 'openid profile email offline_access';
    worker.world.issuer.state.onRevocation = (form) =>
      form.get('token') === replaced ? undefined : new Response('', { status: 503 });

    const result = await worker.run(connectChatgpt);

    expect(result.errors).toContain('may still hold');
    expect(result.errors).not.toContain('is revoked');
    failRevocations(worker, false);
    expect(await worker.code(removeChatgpt)).toBe(4);
  });

  test('or the command stops waiting at its limit, and says so later', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    const cleanup = new AbortController();
    let waiting: AbortSignal | undefined;

    const result = await worker.run(connectChatgpt, {
      cleanup: cleanup.signal,
      ports: {
        fetch: (input, init) => {
          if (!input.endsWith('/oauth/revoke')) return worker.world.fetch(input, init);
          waiting = init!.signal!;
          return stalled(init, () => queueMicrotask(() => cleanup.abort()));
        },
      },
    });

    expect(result.code).toBe(0);
    expect(waiting?.aborted).toBe(true);
    expect(await worker.code(removeChatgpt)).toBe(4);
  });
});

test('a sign-in without the plan scope stops revoking at its limit, and says so', async () => {
  const worker = await installation();
  worker.world.issuer.state.scope = 'openid profile email offline_access';
  const cleanup = new AbortController();

  const result = await worker.run(connectChatgpt, {
    cleanup: cleanup.signal,
    ports: {
      fetch: (input, init) =>
        input.endsWith('/oauth/revoke')
          ? stalled(init, () => cleanup.abort())
          : worker.world.fetch(input, init),
    },
  });

  expect(result.code).toBe(9);
  expect(result.errors).toContain('may still hold');
});

const refusedPlan =
  'This connection is not permitted here: it needs one person’s own macOS or Linux machine, outside a container, and an account that allows it.';
const earlierRemoved = ' The earlier connection was removed: run connect again.';

describe('what a failed reconnect says it dropped', () => {
  async function refusedByProvider(worker: Installation) {
    await worker.run(connectChatgpt);
    worker.world.provider.answer = unauthorized;
    await worker.run(models('chatgpt'));
    expect(await worker.state('chatgpt')).toBe('reauthorize_required');
  }

  test('over a refused credential, past its deadline', async () => {
    const worker = await installation();
    await refusedByProvider(worker);

    const result = await answeringLate(worker);

    expect(result.errors).toBe(
      `corvidae-worker: The sign-in did not finish within 120 seconds.${earlierRemoved} What it was issued is revoked.\n`,
    );
  });

  test('over a refused credential, without the plan scope', async () => {
    const worker = await installation();
    await refusedByProvider(worker);
    worker.world.issuer.state.scope = 'openid profile email offline_access';

    const result = await worker.run(connectChatgpt);

    expect(result.errors).toBe(
      `corvidae-worker: chatgpt: ${refusedPlan}${earlierRemoved} What it was issued is revoked. (reason: ineligible)\n`,
    );
  });

  test('over a connected account, when the new credential cannot be written', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    let writes = 0;
    let answered = false;

    const result = await worker.run(connectChatgpt, {
      ports: {
        fetch: async (input, init) => {
          const answer = await worker.world.fetch(input, init);
          if (input.endsWith('/oauth/token')) answered = true;
          return answer;
        },
        // The first write after the answer unbinds; the credential's two tries then fail.
        beforeWrite: () => {
          if (answered) writes += 1;
          if (writes === 2 || writes === 3) throw new Error('read-only');
        },
      },
    });

    expect(result.errors).toBe(
      `corvidae-worker: The sign-in failed (store_failed).${earlierRemoved} What it was issued is revoked.\n`,
    );
    expect(await worker.state('chatgpt')).toBe('reauthorize_required');
  });

  test('says nothing changed only when nothing was dropped or issued', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    const deadline = new AbortController();

    const result = await worker.run(connectChatgpt, {
      deadline: deadline.signal,
      ports: {
        openPage: () => {
          deadline.abort();
          return Promise.resolve();
        },
      },
    });

    expect(result.errors).toBe(
      'corvidae-worker: No sign-in arrived within 120 seconds. Nothing changed.\n',
    );
  });
});

/** Both providers connected, then the sealing key emptied: only a removal is left to do. */
async function unreadableHome() {
  const worker = await installation();
  await worker.run(connectChatgpt);
  await worker.run(connectOpenai);
  await emptySealingKey(worker.home);
  return worker;
}

const removalLeft = (worker: Installation) =>
  existsSync(join(worker.home, 'model-connections.removing'));
const connectionsLeft = (worker: Installation) =>
  existsSync(join(worker.home, 'model-connections'));

const disconnects = [
  ['chatgpt', removeChatgpt],
  ['openai', ['disconnect', '--provider', 'openai']],
] as const;

describe('a removal of unreadable connections that is interrupted', () => {
  async function killedAfter(last: number) {
    const worker = await unreadableHome();
    const dying = dyingAfter(worker, last);
    await worker.run(removeChatgpt, { ports: dying.ports });
    return worker;
  }

  /**
   * One unreadable home, put back before each case: connecting two providers for every case is slow,
   * and a removal's steps depend on the entries of the home it is counted on.
   */
  async function interruptions() {
    const worker = await unreadableHome();
    const saved = join(freshDirectory('unreadable'), 'home');
    cpSync(worker.home, saved, { recursive: true });
    async function killAfter(last: number): Promise<number> {
      rmSync(worker.home, { recursive: true });
      cpSync(saved, worker.home, { recursive: true });
      const dying = dyingAfter(worker, last);
      await worker.run(removeChatgpt, { ports: dying.ports });
      return dying.made();
    }
    const steps = await killAfter(Infinity);
    // The rename, one call for each entry, and the last one that forgets.
    expect(steps).toBeGreaterThan(10);
    expect(removalLeft(worker) || connectionsLeft(worker)).toBe(false);
    return { worker, steps, killAfter };
  }

  test.each(disconnects)(
    'at any filesystem step, is finished and reported by a %s disconnect',
    async (_provider, command) => {
      const { worker, steps, killAfter } = await interruptions();

      for (let last = 0; last < steps; last += 1) {
        expect(await killAfter(last)).toBe(last + 1);
        expect(connectionsLeft(worker)).toBe(last === 0);
        expect(await worker.code(command)).toBe(4);
        expect(removalLeft(worker)).toBe(false);
      }
    },
  );

  test.each(disconnects)(
    'at any filesystem step, is finished by a read and still reported by a %s disconnect',
    async (provider, command) => {
      const { worker, steps, killAfter } = await interruptions();
      const connect = provider === 'openai' ? connectOpenai : connectChatgpt;

      for (let last = 0; last < steps; last += 1) {
        const started = last > 0;
        expect(await killAfter(last)).toBe(last + 1);
        expect(await worker.code(['connections'])).toBe(0);
        // That command finished the removal: what is left says only that one was started.
        if (started)
          expect(readdirSync(join(worker.home, 'model-connections.removing'))).toEqual([]);
        // A removal that never started leaves the unreadable home, which refuses a connect.
        expect(await worker.code(connect)).toBe(started ? 0 : 3);
        expect(removalLeft(worker)).toBe(started);
        expect(await worker.code(command)).toBe(4);
        expect(removalLeft(worker)).toBe(false);
      }
    },
  );

  test('is kept through other commands until a disconnect has said so', async () => {
    const worker = await killedAfter(1);

    await worker.run(connectChatgpt);
    await worker.run(['connections']);
    const result = await worker.run(removeChatgpt);

    expect(result.code).toBe(4);
    expect(result.output).toContain('An earlier removal of the stored connections');
    expect(await worker.code(removeChatgpt)).toBe(5);
  });

  test('is finished and reported when the new home cannot be read either', async () => {
    const worker = await killedAfter(1);
    await worker.run(connectChatgpt);
    await emptySealingKey(worker.home);

    expect(await worker.code(removeChatgpt)).toBe(4);
    expect(removalLeft(worker) || connectionsLeft(worker)).toBe(false);
  });

  test('is finished by a read command only under the instance guard', async () => {
    const worker = await killedAfter(1);
    const held = await acquireGuard(join(worker.home, instanceGuardFileName));

    const refused = await worker.run(['connections']);
    await held.release();

    expect(refused.code).toBe(3);
    expect(refused.errors).toContain('is held by running process');
    expect(removalLeft(worker)).toBe(true);
  });
});

describe('a removal of unreadable connections that fails', () => {
  test.each([
    ['text', []],
    ['JSON', ['--json']],
  ])('says it failed, in %s, and can be run again', async (_name, flags) => {
    const worker = await unreadableHome();
    const secrets = join(worker.home, 'model-connections', 'secrets');
    chmodSync(secrets, 0o500);

    const result = await worker.run([...removeChatgpt, ...flags]);
    const left = join(worker.home, 'model-connections.removing');
    chmodSync(join(left, 'secrets'), 0o700);

    expect(result.code).toBe(3);
    expect(result.errors).toContain(`could not be removed (EACCES). Files remain in ${left}.`);
    expect(result.output).not.toContain('removed here');
    if (flags.length > 0)
      expect(JSON.parse(result.output)).toMatchObject({ local: 'failed', version: 1 });
    else expect(result.output).toBe('');
    expect(await worker.code(removeChatgpt)).toBe(4);
    expect(removalLeft(worker)).toBe(false);
  });

  test('says nothing was removed when the directory cannot be renamed', async () => {
    const worker = await unreadableHome();

    const result = await worker.run(removeChatgpt, {
      ports: {
        beforeWrite: () => {
          throw Object.assign(new Error('read-only'), { code: 'EROFS' });
        },
      },
    });

    expect(result.code).toBe(3);
    expect(result.errors).toContain('(EROFS). Nothing was removed.');
    expect(connectionsLeft(worker)).toBe(true);
  });
});

const unwritable = () => Promise.reject(Object.assign(new Error('closed'), { code: 'EPIPE' }));

describe('what --json says beside the removal', () => {
  test('names an earlier sign-in that may still be active', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    await reconnectUnrevoked(worker);

    const report = await removeChatgptReport(worker);

    expect(report).toMatchObject({ earlier: true, unfinished: false });
  });

  test.each<[string, boolean]>([
    ['with nothing connected since', false],
    ['beside a connection made since', true],
  ])('names an unreported removal, %s', async (_name, again) => {
    const worker = await unreadableHome();
    await worker.run(removeChatgpt, { writeOutput: unwritable });
    if (again) await worker.run(connectChatgpt);

    const report = await removeChatgptReport(worker);

    expect(report).toMatchObject({ earlier: false, unfinished: true });
    expect(await worker.code(removeChatgpt)).toBe(5);
  });

  test('names both an unreported removal and an earlier sign-in', async () => {
    const worker = await unreadableHome();
    await worker.run(removeChatgpt, { writeOutput: unwritable });
    await worker.run(connectChatgpt);
    await reconnectUnrevoked(worker);

    const report = await removeChatgptReport(worker);

    expect(report).toMatchObject({ earlier: true, unfinished: true });
  });

  test('keeps the reason for a failed removal when the object cannot be written', async () => {
    const worker = await unreadableHome();

    const result = await worker.run([...removeChatgpt, '--json'], {
      writeOutput: unwritable,
      ports: {
        beforeWrite: () => {
          throw Object.assign(new Error('read-only'), { code: 'EROFS' });
        },
      },
    });

    expect(result.code).toBe(3);
    expect(result.errors).toContain('(EROFS). Nothing was removed.');
  });
});

const unwritten =
  'corvidae-worker: The connection was removed, but the report could not be written (EPIPE). ';

describe('a report that cannot be written', () => {
  type Row = [
    string,
    readonly string[],
    (worker: Installation) => Promise<unknown>,
    string,
    number,
  ];
  const rows: Row[] = [
    [
      'a confirmed revocation, promising nothing',
      removeChatgpt,
      (worker) => worker.run(connectChatgpt),
      'chatgpt: removed here and revoked at the provider.',
      5,
    ],
    [
      'a refused renewal, promising nothing',
      removeChatgpt,
      async (worker) => {
        await worker.run(connectChatgpt);
        worker.world.issuer.retire(newestToken(worker));
        await worker.run(refresh);
      },
      "chatgpt: removed here. No request was sent to the provider; end the session in the account's settings.",
      5,
    ],
    [
      'an unconfirmed revocation, which is told again',
      removeChatgpt,
      async (worker) => {
        await worker.run(connectChatgpt);
        worker.world.issuer.state.onRevocation = () => new Response('', { status: 503 });
      },
      "chatgpt: removed here. The provider did not confirm revocation; end the session in the account's settings. The next disconnect --provider chatgpt reports it again.",
      4,
    ],
    [
      'an API key, which still works',
      removeOpenai,
      (worker) => worker.run(connectOpenai),
      'openai: removed here. Any key this home held still works until it is revoked at the provider. The next disconnect --provider openai reports it again.',
      0,
    ],
    [
      'a key that could not be read',
      removeOpenai,
      async (worker) => {
        await worker.run(connectOpenai);
        await alterRecords(worker.home, async (opened) => {
          await opened.writeApiKey('');
        });
      },
      'openai: removed here. The stored key could not be read; revoke any key this home held at the provider. The next disconnect --provider openai reports it again.',
      0,
    ],
    [
      'every connection',
      removeOpenai,
      async (worker) => {
        await worker.run(connectChatgpt);
        await emptySealingKey(worker.home);
      },
      'The stored connections could not be read, so both were removed here. No request was sent to any provider; end the sessions and revoke the keys in each account’s settings. The next disconnect reports it again.',
      4,
    ],
    [
      'a removal beside an unreported one, which alone is told again',
      removeOpenai,
      async (worker) => {
        await worker.run(connectChatgpt);
        await emptySealingKey(worker.home);
        await worker.run(removeOpenai, { writeOutput: unwritable });
        await worker.run(connectOpenai);
      },
      'openai: removed here. An earlier removal of the stored connections was not reported until now; end the sessions and revoke the keys in each account’s settings. The next disconnect reports the earlier removal again.',
      4,
    ],
  ];

  test.each(rows)('says on standard error %s', async (_name, command, arrange, said, next) => {
    const worker = await installation();
    await arrange(worker);

    const result = await worker.run(command, { writeOutput: unwritable });

    expect(result.errors).toBe(`${unwritten}${said}\n`);
    expect(result.code).toBe(3);
    expect(await worker.code(command)).toBe(next);
  });
});

test('a key no connection names is still told after a report that could not be written', async () => {
  const worker = await installation();
  await worker.run(connectOpenai);
  // What a connect that died between storing the key and binding it leaves.
  await alterRecords(worker.home, (opened) => opened.save({ ...opened.state(), connections: [] }));

  await worker.run(removeOpenai, { writeOutput: unwritable });

  const again = await worker.run(removeOpenai);
  expect(again.output).toContain('still works until it is revoked');
});

test('a removed API key is still said to work when a later write fails', async () => {
  let last = 0;
  for (let failingFrom = 1; last < 4; failingFrom += 1) {
    const worker = await installation();
    await worker.run(connectOpenai);
    let writes = 0;

    const result = await worker.run(removeOpenai, {
      ports: {
        beforeWrite: () => {
          writes += 1;
          if (writes >= failingFrom) throw Object.assign(new Error('read-only'), { code: 'EROFS' });
        },
      },
    });
    if (writes < failingFrom) break;
    last = failingFrom;

    // Whichever write failed, this run or the next says that the key still works.
    const next = await worker.run(removeOpenai);
    expect(`${result.errors}${next.output}`).toContain('still works until it is revoked');
  }
  expect(last).toBeGreaterThanOrEqual(3);
});

test('a set-aside directory that cannot be removed after the report is named', async () => {
  const worker = await unreadableHome();
  const left = join(worker.home, 'model-connections.removing');
  let written = '';

  const result = await worker.run(removeChatgpt, {
    writeOutput: (text) => {
      written += text;
      writeFileSync(join(left, 'in-the-way'), '');
    },
  });

  expect(written).toContain('both were removed here');
  expect(result.errors).toBe(
    `corvidae-worker: The removal is done and reported, but ${left} could not be removed (ENOTEMPTY). Delete that directory: until it is gone, disconnect reports the removal again.\n`,
  );
  expect(result.code).toBe(3);
  expect(await worker.code(removeChatgpt)).toBe(4);
  expect(removalLeft(worker)).toBe(false);
});

describe('a record of a newer version', () => {
  test('stops either disconnect before it removes anything, whichever record it is', async () => {
    const worker = await installation();
    await worker.run(connectChatgpt);
    await worker.run(connectOpenai);
    const secrets = join(worker.home, 'model-connections', 'secrets');
    let sealedRecords = 0;
    for (const name of readdirSync(secrets)) {
      const path = join(secrets, name);
      const text = readFileSync(path, 'utf8');
      if (!text.includes(SEALED_CREDENTIAL_FORMAT)) continue;
      sealedRecords += 1;
      const sealed = JSON.parse(text) as object;
      writeFileSync(path, JSON.stringify({ ...sealed, version: SEALED_CREDENTIAL_VERSION + 1 }));
      const before = snapshot(worker.home);

      for (const command of [removeChatgpt, removeOpenai]) {
        const result = await worker.run(command);
        expect(result.code).toBe(3);
        expect(result.errors).toContain('newer version');
      }
      expect(snapshot(worker.home)).toEqual(before);
      writeFileSync(path, text);
    }
    expect(sealedRecords).toBeGreaterThan(3);
  });

  test.each(chatgptRecordKeys)(
    '%s of a newer version stops a disconnect of the API key',
    async (_name, key) => {
      const worker = await installation();
      await worker.run(connectChatgpt);
      await worker.run(connectOpenai);
      await put(worker.home, key, { version: 2 });
      const before = snapshot(worker.home);

      const result = await worker.run(removeOpenai);

      expect(result.code).toBe(3);
      expect(result.errors).toContain('newer version');
      expect(snapshot(worker.home)).toEqual(before);
    },
  );
});

describe('a provider answer of 403', () => {
  test.each(['chatgpt', 'openai'])(
    'for %s is reported and marks nothing, so the provider is asked again',
    async (name) => {
      const worker = await installation();
      await worker.run(connectChatgpt);
      await worker.run(connectOpenai);
      worker.world.provider.answer = () =>
        Response.json({ error: { code: 'unsupported_country_region_territory' } }, { status: 403 });

      const result = await worker.run(models(name));

      expect(result.code).toBe(8);
      expect(result.errors).toContain('(403)');
      expect(await worker.state(name)).toBe('connected');
      expect(await worker.code(models(name))).toBe(8);
      expect(worker.world.providerCalls).toHaveLength(2);
    },
  );
});

/** The refresh tokens the home's readable records hold, which are the ones it could revoke. */
async function heldTokens(home: string): Promise<Set<string>> {
  const held = new Set<string>();
  const opened = await openConnectionHome({
    installation: readInstallation(home)!,
    access: 'read',
  }).catch(() => undefined);
  if (opened === undefined) return held;
  for (const client of opened.state().clients) {
    const record = await opened.signInStore.read(client).catch(() => undefined);
    const value = record?.value as { tokens?: { refreshToken?: string } } | undefined;
    if (value?.tokens?.refreshToken !== undefined) held.add(value.tokens.refreshToken);
  }
  opened.close();
  return held;
}

type StoredState = {
  readonly arrange: (worker: Installation) => Promise<unknown>;
  /** Whether an earlier command already removed both providers, unreported. */
  readonly removedBoth?: boolean;
  /** Whether a second API key replaced the first. */
  readonly replacedKey?: boolean;
};

async function connectBoth(worker: Installation): Promise<void> {
  await worker.run(connectChatgpt);
  await worker.run(connectOpenai);
}

async function damageSignIn(worker: Installation): Promise<void> {
  await put(worker.home, registrationOf, { version: 1, junk: true });
}

/** A removal of the unreadable home whose report reached nobody. */
async function removeUnreported(worker: Installation): Promise<void> {
  await connectBoth(worker);
  await emptySealingKey(worker.home);
  await worker.run(removeChatgpt, { writeOutput: () => Promise.reject(new Error('closed')) });
}

const storedStates: Record<string, StoredState> = {
  'one sign-in': { arrange: connectBoth },
  'two sign-ins': {
    arrange: async (worker) => {
      await connectBoth(worker);
      await worker.run(connectChatgpt);
      await worker.run(connectOpenai, { key: 'sk-synthetic-KEY-BRAVO-1111111111' });
    },
    replacedKey: true,
  },
  'a refused sign-in with another account': {
    arrange: async (worker) => {
      await connectBoth(worker);
      const { subject } = worker.world.browser;
      worker.world.browser.subject = 'SYNTHETIC-SUBJECT-BRAVO';
      await worker.run(connectChatgpt);
      worker.world.browser.subject = subject;
    },
  },
  'a lost renewal': {
    arrange: async (worker) => {
      await connectBoth(worker);
      await worker.run(refresh, { ports: failingSave(worker, Infinity) });
    },
  },
  'an unfinished removal': { arrange: removeUnreported, removedBoth: true },
  'an unfinished removal, then new connections': {
    arrange: async (worker) => {
      await removeUnreported(worker);
      await connectBoth(worker);
    },
    removedBoth: true,
  },
  'a damaged record': {
    arrange: async (worker) => {
      await connectBoth(worker);
      await damageSignIn(worker);
    },
  },
  'a damaged record after two sign-ins': {
    arrange: async (worker) => {
      await connectBoth(worker);
      await worker.run(connectChatgpt);
      await damageSignIn(worker);
    },
  },
  'a damaged API key': {
    arrange: async (worker) => {
      await connectBoth(worker);
      await alterRecords(worker.home, (opened) => opened.writeApiKey(''));
    },
  },
};

type Revocation = (worker: Installation) => Partial<ConnectionPorts>;

const revocations: Record<string, Revocation> = {
  confirmed: () => ({}),
  refused: (worker) => {
    worker.world.issuer.state.onRevocation = () => new Response('', { status: 503 });
    return {};
  },
  unanswered: (worker) => ({
    fetch: (input, init) =>
      input.endsWith('/oauth/revoke')
        ? Promise.reject(new TypeError('no answer'))
        : worker.world.fetch(input, init),
  }),
  'not permitted on this machine': (worker) => {
    worker.setProbes(inContainer);
    return {};
  },
};

const outputs = ['text', 'JSON', 'a closed pipe'] as const;

/** Every way a sign-out's report can leave out something still live at the provider. */
async function untruths(
  state: StoredState,
  provider: 'chatgpt' | 'openai',
  revocation: Revocation,
  output: (typeof outputs)[number],
): Promise<string[]> {
  const worker = await installation();
  await state.arrange(worker);
  const held = await heldTokens(worker.home);
  const ports = revocation(worker);
  const result = await worker.run(
    ['disconnect', '--provider', provider, ...(output === 'JSON' ? ['--json'] : [])],
    {
      ports,
      ...(output === 'a closed pipe'
        ? { writeOutput: () => Promise.reject(new Error('closed')) }
        : {}),
    },
  );
  const said = output === 'a closed pipe' ? result.errors : result.output;
  const report =
    output === 'JSON' ? (JSON.parse(result.output) as Record<string, unknown>) : undefined;
  const everything = state.removedBoth === true || report?.['removedEveryConnection'] === true;
  const inScope = (name: string) => provider === name || everything;
  const live = inScope('chatgpt') ? liveTokens(worker) : [];
  // A token the home no longer holds is from a sign-in it can no longer revoke.
  const orphaned = live.filter((token) => !held.has(token));
  const wrong: string[] = [];
  const must = (truth: boolean, what: string) => {
    if (!truth) wrong.push(`${output}: ${what}: ${said.trim()}`);
  };
  // 4 says revocation is unconfirmed, and 0 that there is nothing left to confirm.
  const settled = /revoked at the provider\.$|^openai: removed here\. Any key/m.test(said.trim());
  const expected = report
    ? report['remoteRevocation'] === 'unconfirmed'
      ? 4
      : 0
    : settled
      ? 0
      : 4;
  must(result.code === (output === 'a closed pipe' ? 3 : expected), `exit ${result.code}`);
  if (report === undefined) {
    if (live.length > 0) {
      must(/end the sessions?/.test(said), 'does not say a session is live');
      must(!said.includes('revoked at the provider'), 'claims a revocation');
    }
    if (orphaned.length > 0) must(said.includes('sessions'), 'names one session of several');
    // An API key is always live: nothing here can revoke it. A replaced one is live too.
    const mentioned = state.replacedKey === true ? /any key|the keys/i : /key/;
    if (inScope('openai')) must(mentioned.test(said), 'leaves a key unmentioned');
  } else {
    const confirmed = report['remoteRevocation'] === 'confirmed';
    const hedged =
      report['earlier'] === true ||
      report['unfinished'] === true ||
      report['removedEveryConnection'] === true;
    if (live.length > 0) must(!confirmed || hedged, 'claims confirmed');
    if (orphaned.length > 0) must(hedged, 'no word of an earlier sign-in');
    if (provider === 'openai') must(!confirmed, 'claims a key was revoked');
  }

  // The next disconnect of the same provider finds nothing, unless this report said it is kept.
  const next = await worker.run(['disconnect', '--provider', provider]);
  const kept = output === 'a closed pipe' && / reports (it|the earlier removal) again\./.test(said);
  const nextSays = `${next.output}${next.errors}`;
  if (kept) must([0, 4].includes(next.code), `next exit ${next.code}: ${nextSays.trim()}`);
  else must(next.code === 5, `next exit ${next.code}: ${nextSays.trim()}`);
  return wrong;
}

describe('no sign-out leaves out something still live', () => {
  const combinations = Object.keys(storedStates).flatMap((stored) =>
    (['chatgpt', 'openai'] as const).flatMap((provider) =>
      Object.keys(revocations).map((revocation) => [provider, stored, revocation] as const),
    ),
  );

  test.each(combinations)('of %s with %s, revocation %s', async (provider, stored, revocation) => {
    const wrong: string[] = [];
    for (const output of outputs)
      wrong.push(
        ...(await untruths(storedStates[stored]!, provider, revocations[revocation]!, output)),
      );

    expect(wrong).toEqual([]);
  });
});
