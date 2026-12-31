/**
 * COR-3264: pairing a personal Worker from the Workers page and removing its access, with the
 * shipped `corvidae-worker` command against the real host, and every state of the section and its
 * dialogs at three widths, whose answers `paired-workers-support.ts` stands in for. COR-3670: a chat
 * with an agent that runs on such a Worker, on a host with no provider of its own.
 *
 * A pairing code is a one-time secret, so nothing here records one: traces, video and screenshots
 * are off, `takePairing` takes the code off the page as it reads it, and no locator or expectation
 * is ever given it, because a failure prints what it was given.
 */
import type { Locator, Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { resizeAndSettle } from '@lostgradient/testing/playwright/resize-and-settle';
import { inheritedEnvironment } from '~/scripts/environment-configuration.ts';
import {
  agentDirectory,
  readAgent,
  removeAgent,
  writeAgentFileAtomically,
} from './agent-support.ts';
import { deleteChats } from './chat-support.ts';
import { E2E_FLEET_WORKER_ID, E2E_PLUGIN_PAGES_URL, E2E_SHOWCASE_URL } from './e2e-constants.ts';
import { expect, test } from './fixtures.ts';
import {
  openPairingState,
  pairedSection,
  PAIRING_STATES,
  pairingState,
} from './paired-workers-support.ts';
import { readBoxes } from './read-boxes.ts';

test.use({ trace: 'off', video: 'off', screenshot: 'off' });

const command = fileURLToPath(new URL('../../../personal-worker/src/main.ts', import.meta.url));
const commandWithoutProvider = fileURLToPath(
  new URL('../../../personal-worker/src/run-entry.test-support.ts', import.meta.url),
);

/** A Worker of its own: a home and a user directory that hold nothing of this machine's. */
async function installWorker() {
  const directory = await mkdtemp(join(tmpdir(), 'interborough-e2e-worker-'));
  await mkdir(join(directory, 'user'));

  /** Starts the command. `input` goes to standard input and is never on a command line. */
  function begin(program: readonly string[], input?: string) {
    const child = spawn('bun', [...program, '--home', join(directory, 'home')], {
      cwd: directory,
      env: {
        PATH: inheritedEnvironment()['PATH'],
        HOME: join(directory, 'user'),
        TMPDIR: directory,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let output = '';
    let errors = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (errors += chunk.toString()));
    const ended = new Promise<{ exit: number | null; output: string; errors: string }>(
      (resolve, reject) => {
        child.on('error', reject);
        child.on('close', (exit) => resolve({ exit, output, errors }));
      },
    );
    child.stdin.end(input ?? '');
    return { child, ended, output: () => output };
  }

  const run = (argumentList: readonly string[], input?: string) =>
    begin([command, ...argumentList], input).ended;

  /**
   * Connects a provider key and serves with it until `stop`, asking no real provider: the command is
   * the shipped one but for the provider, which is a stand-in on loopback.
   */
  async function start() {
    const provider = createServer((request, response) => {
      const target = String(request.headers['x-target'] ?? request.url);
      request.resume();
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(target.endsWith('/responses') ? answer : models));
    });
    await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve));
    const { port } = provider.address() as AddressInfo;
    const program = [commandWithoutProvider, `http://127.0.0.1:${String(port)}`];
    const named = ['--provider', 'openai'];
    const connected = await begin(
      [...program, 'connect', ...named, '--key-stdin'],
      'sk-synthetic-KEY-JOURNEY-000000000000\n',
    ).ended;
    expect(connected).toMatchObject({ exit: 0 });
    const serving = begin([...program, 'run', ...named, '--model', 'key-model']);
    await expect.poll(serving.output).toContain('\nReady.\n');
    return {
      async stop() {
        serving.child.kill('SIGTERM');
        expect(await serving.ended).toMatchObject({ exit: 0 });
        provider.close();
      },
    };
  }

  expect(await run(['init'])).toMatchObject({ exit: 0 });
  return {
    run,
    start,
    /** Pairs with what the page shows. Answers the exit code and what was printed, never the code. */
    async pair({ origin, scope, code }: Awaited<ReturnType<typeof takePairing>>) {
      const { exit, output, errors } = await run(
        ['pair', '--origin', origin, '--scope', scope, '--code-stdin', '--yes'],
        `${code}\n`,
      );
      return { exit, output: `${output}${errors}`.replaceAll(code, '<code>') };
    },
    remove: () => rm(directory, { recursive: true, force: true }),
  };
}

const models = {
  object: 'list',
  data: [{ id: 'key-model', object: 'model', created: 1, owned_by: 'test' }],
};
const ANSWER = 'Read on the paired computer.';
/** What the stand-in provider answers a model call with. */
const answer = {
  id: 'resp_test',
  object: 'response',
  created_at: 1,
  model: 'key-model',
  status: 'completed',
  error: null,
  incomplete_details: null,
  output: [
    {
      type: 'message',
      id: 'msg_test',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: ANSWER, annotations: [] }],
    },
  ],
  usage: {
    input_tokens: 11,
    input_tokens_details: { cached_tokens: 0 },
    output_tokens: 7,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: 18,
  },
};

const dialog = (page: Page) => page.getByRole('dialog');

/** The card of a paired Worker's own deployment, in the Deployments tab. */
const deploymentCard = (page: Page, name: string, installationId: string) =>
  page.getByRole('region', {
    name: `${name}, corvidae-personal-worker.${installationId}`,
    exact: true,
  });

/**
 * `heading` has the focus and keeps it, near the top of the page. A navigation that ends after the
 * focus moved can take it away again some frames later, so one look is not enough.
 */
async function landsOn(heading: Locator): Promise<void> {
  await expect(heading).toBeFocused();
  const kept = await heading.evaluate(async (element) => {
    for (let frame = 0; frame < 30; frame += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (document.activeElement !== element) return false;
    }
    return true;
  });
  expect(kept, 'the heading keeps the focus').toBe(true);
  const box = (await heading.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(52);
  expect(box.y).toBeLessThan(300);
}

/**
 * Takes the pairing off the page: reads it and blacks the code out of what is drawn in the same
 * step, as soon as it is drawn. Playwright writes the text of the page into the evidence of a
 * failure, whatever else is off, so nothing that can fail may run while the code is on it.
 */
async function takePairing(page: Page) {
  const taken = await page.waitForFunction(() => {
    const drawn = document.querySelector('dialog[open] [data-pairing-code] code');
    const pairs = [...document.querySelectorAll('dialog[open] code')]
      .map((block) => block.textContent?.trim() ?? '')
      .find((text) => text.startsWith('./applications/personal-worker/src/main.ts pair '));
    const [, origin, scope] = /--origin (\S+) --scope (\S+) --yes$/.exec(pairs ?? '') ?? [];
    const code = drawn?.textContent?.trim() ?? '';
    if (drawn === null || code === '' || origin === undefined || scope === undefined) return null;
    const words = document.createTreeWalker(drawn, NodeFilter.SHOW_TEXT);
    while (words.nextNode()) words.currentNode.nodeValue = 'taken';
    return { origin, scope, code };
  });
  return (await taken.jsonValue())!;
}

async function showCode(page: Page, name: string) {
  await page.getByRole('button', { name: 'Pair a Worker' }).click();
  await dialog(page).getByLabel('Name').fill(name);
  await dialog(page).getByRole('button', { name: 'Create code' }).click();
  return takePairing(page);
}

/**
 * Whether `code` is anywhere it could have been kept. The answer names the place, not the code. The
 * page's own text is the component test's to look through, because `takePairing` changed it.
 */
async function whereKept(page: Page, code: string, logged: readonly string[]): Promise<string[]> {
  const places = await page.evaluate(async (secret) => {
    const stored: Record<string, string> = {
      address: location.href,
      history: JSON.stringify(history.state) ?? '',
      local: JSON.stringify(Object.entries(localStorage)),
      session: JSON.stringify(Object.entries(sessionStorage)),
    };
    for (const { name } of await indexedDB.databases()) {
      if (name === undefined) continue;
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.addEventListener('success', () => resolve(request.result));
        request.addEventListener('error', () => reject(request.error));
      });
      for (const store of database.objectStoreNames) {
        stored[`indexedDB ${name} ${store}`] = await new Promise<string>((resolve, reject) => {
          const request = database.transaction(store).objectStore(store).getAll();
          request.addEventListener('success', () => resolve(JSON.stringify(request.result)));
          request.addEventListener('error', () => reject(request.error));
        });
      }
      database.close();
    }
    return Object.entries(stored)
      .filter(([, contents]) => contents.includes(secret))
      .map(([place]) => place);
  }, code);
  return logged.some((line) => line.includes(code)) ? [...places, 'console'] : places;
}

function listenToConsole(page: Page): string[] {
  const logged: string[] = [];
  page.on('console', (message) => logged.push(message.text()));
  return logged;
}

test.describe('personal worker enrollment', () => {
  test('pairs with the shipped command, refuses a second use of the code, and removes access', async ({
    page,
    checkA11y,
  }) => {
    const logged = listenToConsole(page);
    const [first, second] = await Promise.all([installWorker(), installWorker()]);
    try {
      await page.goto('/health/workers');
      const pairing = await showCode(page, 'Pairing journey');
      const paired = await first.pair(pairing);
      expect(paired.exit).toBe(0);
      const installationId = /Installation:\s*(\S+)/.exec(paired.output)?.[1] ?? '';
      expect(installationId).not.toBe('');

      await expect(dialog(page).getByText('Worker paired')).toBeVisible();
      await expect(dialog(page).getByText(installationId)).toBeVisible();
      expect(await whereKept(page, pairing.code, logged)).toEqual([]);
      await checkA11y('workers—a Worker paired');

      const refused = await second.pair(pairing);
      expect(refused.exit).not.toBe(0);
      await dialog(page).getByRole('button', { name: 'Done' }).click();
      await expect(dialog(page)).toHaveCount(0);
      const rows = pairedSection(page).locator('[data-worker]', { hasText: 'Pairing journey' });
      await expect(rows).toHaveCount(1);
      await expect(rows).toContainText(installationId);
      await expect(rows).toContainText('Offline');
      await expect(rows).toContainText('Never connected');

      await rows.getByRole('button', { name: /^Remove access/ }).click();
      const confirm = dialog(page).getByRole('button', { name: 'Remove access' });
      await expect(confirm).toBeDisabled();
      const characters = installationId.slice(0, 8);
      await dialog(page).getByLabel(`Type ${characters} to confirm`).fill(characters);
      await checkA11y('workers—remove access');
      await confirm.click();
      await expect(dialog(page)).toHaveCount(0);
      await expect(rows).toContainText('Access removed');
      await expect(rows.getByRole('button', { name: /^Remove access/ })).toHaveCount(0);

      const unpaired = await first.run(['unpair', '--json']);
      expect(unpaired.exit).toBe(0);
      expect(JSON.parse(unpaired.output)).toMatchObject({ remoteRevocation: 'confirmed' });
    } finally {
      await Promise.all([first.remove(), second.remove()]);
    }
  });

  test('a cancelled code and an expired one pair nothing', async ({ page }) => {
    const logged = listenToConsole(page);
    const worker = await installWorker();
    try {
      await page.clock.install();
      await page.goto('/health/workers');
      const cancelled = await showCode(page, 'Never paired');
      await dialog(page).getByRole('button', { name: 'Cancel code' }).click();
      await expect(dialog(page)).toHaveCount(0);
      expect(await whereKept(page, cancelled.code, logged)).toEqual([]);
      const refusedCancelled = await worker.pair(cancelled);
      expect(refusedCancelled.exit).not.toBe(0);

      const expired = await showCode(page, 'Never paired');
      await page.clock.fastForward(301_000);
      await expect(dialog(page).getByText('This code expired. Nothing was paired.')).toBeVisible();
      expect(await whereKept(page, expired.code, logged)).toEqual([]);
      const refusedExpired = await worker.pair(expired);
      expect(refusedExpired.exit).not.toBe(0);
      await expect(
        pairedSection(page).locator('[data-worker]', { hasText: 'Never paired' }),
      ).toHaveCount(0);
    } finally {
      await worker.remove();
    }
  });

  test('leaving the page, and a cancel that fails, leave no code behind', async ({ page }) => {
    const logged = listenToConsole(page);
    await page.goto('/health');
    await page.getByRole('tab', { name: /^Workers/ }).click();
    const left = await showCode(page, 'Never paired');
    // Inside the application, so the page that showed the code is the one looked through.
    await page.goBack();
    await expect(pairedSection(page)).toHaveCount(0);
    expect(await whereKept(page, left.code, logged)).toEqual([]);

    await page.goto('/health/workers');
    const kept = await showCode(page, 'Never paired');
    await page.route('**/jsonrpc', async (route) => {
      if (route.request().postData()?.includes('interborough.workers.pairing.cancel') !== true) {
        return route.fallback();
      }
      await route.fulfill({
        json: {
          jsonrpc: '2.0',
          id: 1,
          error: { code: -32_000, message: 'refused', data: { httpStatus: 500 } },
        },
      });
    });
    await dialog(page).getByRole('button', { name: 'Cancel code' }).click();
    await expect(dialog(page).getByText("Couldn't cancel the code.")).toBeVisible();
    expect(await whereKept(page, kept.code, logged)).toEqual([]);
  });

  test('a paired Worker with the name of a connected one changes nothing about the connected ones', async ({
    page,
  }) => {
    await page.goto('/health/workers');
    const summary = page.getByTestId('workers-summary');
    const rows = page.locator('[data-worker-row]');
    await expect(page.locator(`[data-worker-row="${E2E_FLEET_WORKER_ID}"]`)).toBeVisible();
    const before = { summary: await summary.textContent(), rows: await rows.count() };

    const worker = await installWorker();
    let running: Awaited<ReturnType<typeof worker.start>> | undefined;
    try {
      const paired = await worker.pair(await showCode(page, E2E_FLEET_WORKER_ID));
      expect(paired.exit).toBe(0);
      await expect(dialog(page).getByText('Worker paired')).toBeVisible();
      await dialog(page).getByRole('button', { name: 'Done' }).click();
      const row = pairedSection(page).locator('[data-worker]', { hasText: E2E_FLEET_WORKER_ID });
      await expect(row).toHaveCount(1);
      const installationId = (await row.getAttribute('data-worker'))!;

      // It runs, and shows once: in its own section, and not among the connected ones (COR-3273).
      running = await worker.start();
      await page.reload();
      await expect(row).toContainText('Connected');
      await expect(row).toContainText('key-model on your OpenAI API key');
      await expect(row).toHaveCount(1);
      await expect(summary).toHaveText(before.summary ?? '');
      await expect(rows).toHaveCount(before.rows);

      // Its build counts it, because a build in use must not look like one that can be removed.
      await page.goto('/health/workers?tab=deployments');
      const deployment = deploymentCard(page, E2E_FLEET_WORKER_ID, installationId);
      await expect(
        deployment.getByRole('heading', { level: 3, name: E2E_FLEET_WORKER_ID, exact: true }),
      ).toBeVisible();
      await expect(deployment).toContainText('Paired Worker. See it in Paired Workers, above.');
      await expect(deployment.getByRole('row').last()).toContainText('1 worker, 0/1 in flight');

      await running.stop();
      await page.goto('/health/workers');
      await expect(row).toContainText('Offline');
      await expect(row).toContainText('Last seen');
      await expect(rows).toHaveCount(before.rows);
    } finally {
      await running?.stop();
      await worker.remove();
    }
  });
});

test.describe('personal worker enrollment, with no other Worker', () => {
  // A host of its own, where nothing else ever connects a Worker or opens this page.
  test.use({ baseURL: E2E_PLUGIN_PAGES_URL });

  test('an operator drains the only Worker, reloads the page and resumes it', async ({
    page,
    checkA11y,
  }) => {
    const worker = await installWorker();
    let running: Awaited<ReturnType<typeof worker.start>> | undefined;
    try {
      await page.goto('/health/workers');
      await expect(page.getByRole('button', { name: 'Pair a Worker' })).toBeVisible();
      await expect(page.getByTestId('workers-advanced')).toHaveCount(0);
      expect(await worker.pair(await showCode(page, 'Studio laptop'))).toMatchObject({ exit: 0 });
      await expect(dialog(page).getByText('Worker paired')).toBeVisible();
      await dialog(page).getByRole('button', { name: 'Done' }).click();
      const row = pairedSection(page).locator('[data-worker]', { hasText: 'Studio laptop' });
      const installationId = (await row.getAttribute('data-worker'))!;
      running = await worker.start();

      await page.goto('/health/workers?tab=deployments');
      const onlyInside = page.getByText('No other workers connected');
      await expect(onlyInside).toBeVisible();
      await expect(row).toContainText('Connected');
      const deployment = deploymentCard(page, 'Studio laptop', installationId);
      await deployment.getByRole('button', { name: 'Drain' }).click();
      await dialog(page).getByRole('button', { name: 'Drain build' }).click();
      await expect(dialog(page)).toHaveCount(0);
      await expect(deployment.getByRole('row').last()).toContainText('Draining');

      await page.goto('/health/workers');
      await page.reload();
      await expect(onlyInside).toBeVisible();
      await expect(row).toContainText('It takes no new work until an operator resumes it.');
      await checkA11y('workers—the only Worker is drained');

      // However the page got here, the button lands on the card and stays there, and one Back leaves.
      await resizeAndSettle(page, { width: 1280, height: 900 });
      const advanced = page.getByTestId('workers-advanced').locator('summary').first();
      const opens = async (before: string) => {
        await row.getByRole('button', { name: /^Open deployment/ }).press('Enter');
        await expect(page).toHaveURL(/[?&]deployment=/);
        await landsOn(deployment.getByRole('heading', { level: 3 }));
        await page.goBack();
        await expect(page).toHaveURL(new URL(before, E2E_PLUGIN_PAGES_URL).href);
      };
      await page.goto('/health/workers');
      await opens('/health/workers');
      await opens('/health/workers');
      const tab = '/health/workers?tab=deployments';
      await page.goto(tab);
      await expect(deployment).toBeVisible();
      await opens(tab);
      await page.goto(tab);
      await expect(deployment).toBeVisible();
      await advanced.click();
      await expect(deployment).toHaveCount(0);
      await opens(tab);

      // Asked for again at the same address, it adds nothing for Back to step through.
      await page.goto(tab);
      for (let press = 0; press < 3; press += 1) {
        await row.getByRole('button', { name: /^Open deployment/ }).press('Enter');
        await landsOn(deployment.getByRole('heading', { level: 3 }));
      }
      await checkA11y('workers—its deployment');
      await page.goBack();
      await expect(page).toHaveURL(new URL(tab, E2E_PLUGIN_PAGES_URL).href);

      // By keyboard to Resume, which comes wholly into view: its focus ring is clear of the table's
      // 24-pixel fade.
      const resume = deployment.getByRole('button', { name: 'Resume' });
      await deployment.getByRole('button', { name: 'Drain' }).focus();
      await page.keyboard.press('Tab');
      await expect(resume).toBeFocused();
      const { button, table } = await readBoxes(page, {
        button: resume,
        table: deployment.locator('.cinder-table-scroll'),
      });
      expect(table.x + table.width - (button.x + button.width)).toBeGreaterThanOrEqual(28);
      await page.keyboard.press('Enter');
      await expect(deployment.getByRole('row').last()).not.toContainText('Draining');
      await page.reload();
      await expect(row).toContainText('Connected');
      await expect(row.getByRole('button', { name: /^Open deployment/ })).toHaveCount(0);

      // It stays in reach once the Worker has gone.
      await running.stop();
      await page.reload();
      await expect(row).toContainText('Offline');
      await expect(deployment.getByRole('button', { name: 'Resume' })).toBeEnabled();
    } finally {
      await running?.stop();
      await worker.remove();
    }
  });

  // COR-3670: the Worker's connection answers, so the chat needs no provider of the host's.
  test('a person chats with an agent on a paired Worker, on a host where no provider is connected', async ({
    page,
    request,
  }) => {
    const id = 'on-a-paired-worker';
    let chat: string | undefined;
    const read = await request.get('/host/providers');
    const { providers } = (await read.json()) as { providers: { connected: boolean }[] };
    expect(providers.filter(({ connected }) => connected)).toEqual([]);
    const worker = await installWorker();
    let running: Awaited<ReturnType<typeof worker.start>> | undefined;
    try {
      await page.goto('/health/workers');
      const paired = await worker.pair(await showCode(page, 'Reading desk'));
      expect(paired.exit).toBe(0);
      const installation = /Installation:\s*(\S+)/.exec(paired.output)?.[1] ?? '';
      await expect(dialog(page).getByText('Worker paired')).toBeVisible();
      await dialog(page).getByRole('button', { name: 'Done' }).click();
      const row = pairedSection(page).locator(`[data-worker="${installation}"]`);
      running = await worker.start();
      await page.reload();
      await expect(row).toContainText('Connected');
      await writeAgentFileAtomically(
        join(await agentDirectory(request), `${id}.md`),
        [
          '---',
          'name: Contract reader',
          'model: worker/openai/key-model',
          'worker:',
          `  installation: ${installation}`,
          '  billing: api-key',
          '---',
          'List the terms.',
          '',
        ].join('\n'),
      );
      const stateOf = () =>
        readAgent(request, id).then(
          ({ state }) => state,
          () => undefined,
        );
      await expect.poll(stateOf).toBe('ready');

      await page.goto('/agents');
      await expect(page.getByRole('link', { name: 'New chat with Contract reader' })).toBeVisible();
      await page.goto(`/agents/${id}`);
      await expect(page.getByTestId('agent-provider-reason')).toHaveCount(0);
      await page.getByTestId('agent-header').getByRole('link', { name: 'New chat' }).click();
      await expect(page).toHaveURL(new RegExp(`/chats/new\\?agent=${id}$`));
      await expect(page.locator('[data-chat-availability="unconfigured"]')).toHaveCount(0);
      const composer = page.getByRole('textbox');
      const conversation = page.getByRole('region', { name: 'Chat conversation' });
      await composer.fill('What are the terms?');
      await composer.press('Enter');
      await expect(page).toHaveURL(/\/chats\/(?!new(?:$|\?))[^/?]+$/);
      chat = decodeURIComponent(new URL(page.url()).pathname.split('/').at(-1)!);
      await expect(conversation).toContainText(ANSWER);

      // The chat it opened still takes a message, after a reload too.
      await page.reload();
      await expect(conversation).toContainText(ANSWER);
      await expect(page.locator('[data-chat-composer-status="blocked"]')).toHaveCount(0);
      await expect(composer).toBeEditable();
    } finally {
      if (chat !== undefined) await deleteChats([chat], E2E_PLUGIN_PAGES_URL);
      await removeAgent(request, id);
      await running?.stop();
      await worker.remove();
    }
  });
});

test.describe('personal worker enrollment, in every state', () => {
  test.use({ baseURL: E2E_SHOWCASE_URL });

  for (const state of PAIRING_STATES) {
    test(`${state.name} fits a phone, a tablet and a desktop`, async ({ page, checkA11y }) => {
      await openPairingState(page, state);
      for (const width of [320, 390, 1280]) {
        await resizeAndSettle(page, { width, height: 900 });
        await expect(page.getByText(state.shows).first()).toBeVisible();
        const overflowing = await page.evaluate(() =>
          [
            document.documentElement,
            ...document.querySelectorAll(
              'dialog[open] .cinder-modal__panel, dialog[open] .cinder-modal__body',
            ),
          ]
            .filter((box) => box.scrollWidth > box.clientWidth)
            .map((box) => box.className || box.tagName),
        );
        expect(overflowing, `at ${width} pixels`).toEqual([]);
      }
      await checkA11y(`paired workers—${state.name}`);
    });
  }

  test('the first Worker is paired from the empty page, whose layout changes behind the dialog', async ({
    page,
  }) => {
    await openPairingState(page, pairingState('dialog-paired'));
    // The row is there already, and the dialog still has its check to make.
    await expect(pairedSection(page).locator('[data-worker]')).toHaveCount(1);
    await expect(dialog(page).getByText('Worker paired')).toBeVisible();
    await dialog(page).getByRole('button', { name: 'Done' }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(
      pairedSection(page).getByRole('heading', { name: 'Paired Workers' }),
    ).toBeFocused();
  });

  for (const [name, first] of [
    ['dialog-name', 'The Worker must be on the same computer as Interborough.'],
    ['dialog-code', "In a terminal on Interborough's computer"],
  ] as const) {
    test(`${name} has nothing to announce, and leaves no gap for it`, async ({ page }) => {
      await openPairingState(page, pairingState(name));
      const { body, words } = await readBoxes(page, {
        body: dialog(page).getByTestId('pair-worker'),
        words: dialog(page).getByText(first),
      });
      expect(Math.abs(words.y - body.y)).toBeLessThan(1);
    });
  }

  test('a copy that fails says so where the button is, on a short phone', async ({ page }) => {
    await resizeAndSettle(page, { width: 320, height: 568 });
    await openPairingState(page, pairingState('dialog-code-copy-failed'));
    for (const name of ['Copy setup command', 'Copy pair command', 'Copy code']) {
      const button = dialog(page).getByRole('button', { name });
      await button.click();
      const said = dialog(page).getByText("Couldn't copy.");
      await expect(said).toBeInViewport({ ratio: 1 });
      const { pressed, words } = await readBoxes(page, { pressed: button, words: said });
      const gap = words.y - (pressed.y + pressed.height);
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThan(24);
    }
  });

  test('a dialog is worked by keyboard, and gives focus back to what opened it', async ({
    page,
  }) => {
    await openPairingState(page, pairingState('section-list'));
    const opener = pairedSection(page).getByRole('button', { name: 'Pair a Worker' });
    await opener.focus();
    await page.keyboard.press('Enter');
    await expect(dialog(page).getByLabel('Name')).toBeFocused();
    await page.keyboard.type('Studio laptop');
    await page.keyboard.press('Enter');
    await expect(dialog(page).getByText('Waiting for a Worker to use the code…')).toBeVisible();
    const cancel = dialog(page).getByRole('button', { name: 'Cancel code' });
    for (let presses = 0; presses < 12; presses += 1) {
      if (await cancel.evaluate((button) => button === document.activeElement)) break;
      await page.keyboard.press('Tab');
    }
    await expect(cancel).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(opener).toBeFocused();
  });

  test.describe('Open deployment, pressed while a Back is loading', () => {
    const opened = /\/health\/workers\?tab=deployments&deployment=/;

    const openButton = (page: Page) =>
      pairedSection(page).getByRole('button', { name: /^Open deployment/ });
    async function open(page: Page) {
      await openButton(page).press('Enter');
      await expect(page).toHaveURL(opened);
    }

    /** What a person does before they go Back to the page, and whether that Back asks for data. */
    const arrivals = {
      'after a reload of the page': {
        loads: false,
        async arrive(page: Page) {
          await page.reload();
          await open(page);
        },
      },
      'after a reload of the opened deployment': {
        loads: true,
        async arrive(page: Page) {
          await open(page);
          await page.reload();
        },
      },
      'after a tab was opened too': {
        loads: true,
        async arrive(page: Page) {
          await page.getByTestId('workers-advanced').locator('summary').first().click();
          await page.getByRole('tab', { name: 'Deployments' }).click();
          await expect(page).toHaveURL(/\?tab=deployments$/);
          await open(page);
          await page.goBack();
          await expect(page).toHaveURL(/\?tab=deployments$/);
        },
      },
    };

    type Arrival = keyof typeof arrivals;

    /** Goes Back to the page, whose data waits for `letGo` where that Back asks for any. */
    async function backInProgress(page: Page, { arrive, loads }: (typeof arrivals)[Arrival]) {
      await openPairingState(page, pairingState('section-presence'));
      const button = openButton(page);
      await expect(button).toBeVisible();
      const here = page.url();
      await arrive(page);
      // The host has no such deployment, whose card would take the focus from the button.
      await pairedSection(page).getByRole('button', { name: 'Pair a Worker' }).focus();
      const asked = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      await page.route(here, async (route) => {
        asked.resolve();
        await release.promise;
        await route.fallback();
      });
      await page.goBack();
      if (loads) await asked.promise;
      expect(page.url()).toBe(here);
      return { button, here, letGo: release.resolve };
    }

    for (const name of Object.keys(arrivals) as Arrival[]) {
      test(`adds an entry, and one more Back returns to the page, ${name}`, async ({ page }) => {
        const { button, here, letGo } = await backInProgress(page, arrivals[name]);
        await button.press('Enter');
        await expect(page).toHaveURL(opened);
        letGo();
        await page.goBack();
        await expect(page).toHaveURL(here);
        await expect(button).toBeVisible();
      });

      test(`is not lost when the Back ends between the focus and the key, ${name}`, async ({
        page,
      }) => {
        const { button, letGo } = await backInProgress(page, arrivals[name]);
        await button.focus();
        letGo();
        // The tab the last address named gives way once the page is at the one Back reached.
        await expect(page.getByRole('tab', { name: 'Deployments', selected: true })).toHaveCount(0);
        await page.keyboard.press('Enter');
        await expect(page).toHaveURL(opened);
      });
    }
  });
});
