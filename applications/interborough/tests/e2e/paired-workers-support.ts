/**
 * The states of the "Paired Workers" section and its dialogs (COR-3264), each reached as a person
 * reaches it, on a page whose five Worker operations are answered here. Most of them no real host
 * can be made to show on demand: a host that refuses, one that stops answering, a code that ran out.
 */
import type { Locator, Page, Route } from '@playwright/test';

import { expect } from './fixtures.ts';

const FIRST = '3f1c9a52-7d40-4b8e-9c11-5a2e6b7d8f90';
const SECOND = 'b7e20d14-1a6f-4c3b-8d95-0e4f7a9c2b61';

/**
 * Stands for a pairing code: as long as one, and with nowhere to break, as most have not. It pairs
 * nothing: no host issued it.
 */
export const STAND_IN_CODE = 'STANDINnotacodeSTANDINnotacodeSTANDINnotaco';

type Worker = {
  installationId: string;
  label: string;
  state: 'active' | 'confirmed' | 'expired' | 'revoked';
  generation: number;
  confirmedAt: number;
  /** What the host answers of one that has access. */
  presence?: {
    state: 'connected' | 'draining' | 'offline';
    lastSeenAt?: number;
    connections: { id: string; provider: string; billing: string; models: string[] }[];
  };
};
type Answer = 'held' | { readonly result: unknown } | { readonly status: number; reason?: string };

/** What the stand-in host answers next, which a state changes as it goes. */
export class PairingHost {
  workers: Worker[] = [];
  scopes: readonly string[] | undefined;
  readonly answers = new Map<string, Answer>();

  async stand(page: Page): Promise<void> {
    await page.route('**/host/session', async (route) => {
      if (this.scopes === undefined) await route.fallback();
      else await route.fulfill({ json: { subject: 'anonymous:local', scopes: this.scopes } });
    });
    await page.route('**/jsonrpc', (route) => this.#answer(route, page));
  }

  async #answer(route: Route, page: Page): Promise<void> {
    const body = JSON.parse(route.request().postData() ?? '{}') as {
      id?: unknown;
      method?: string;
    };
    const operation = /^interborough\.workers\.(.+)$/.exec(body.method ?? '')?.[1];
    if (operation === undefined) return route.fallback();
    const answer = this.answers.get(operation) ?? {
      result: await this.#usual(operation, page),
    };
    if (answer === 'held') return;
    await route.fulfill({
      json: {
        jsonrpc: '2.0',
        id: body.id ?? 1,
        ...('result' in answer
          ? { result: answer.result }
          : {
              error: {
                code: -32_000,
                message: 'refused',
                data: {
                  httpStatus: answer.status,
                  ...(answer.reason === undefined ? {} : { reason: answer.reason }),
                },
              },
            }),
      },
    });
  }

  async #usual(operation: string, page: Page): Promise<unknown> {
    switch (operation) {
      case 'list':
        return { workers: this.workers };
      case 'pairing.create':
        return {
          code: STAND_IN_CODE,
          codeId: '9d0a7c1e-52b4-4f6d-a3e8-6c1b2f4d7e05',
          // By the page's clock, which a state moves.
          expiresAt: (await page.evaluate(() => Date.now())) + 300_000,
          scopeId: '61f0b2c8-9e3d-47a5-b1d6-2c8e4f7a0b93',
          origin: 'http://127.0.0.1:7234',
        };
      case 'pairing.get':
        return { state: 'unused' };
      case 'pairing.cancel':
        return { cancelled: true };
      default:
        this.workers = this.workers.map((worker) =>
          worker.installationId === FIRST ? { ...worker, state: 'revoked' } : worker,
        );
        return { revoked: true };
    }
  }
}

export function pairedSection(page: Page): Locator {
  return page.getByRole('region', { name: 'Paired Workers' });
}

function pairedWorker(overrides: Partial<Worker> = {}): Worker {
  return {
    installationId: FIRST,
    label: 'Studio laptop',
    state: 'active',
    generation: 1,
    confirmedAt: 0,
    ...overrides,
  };
}

const openaiKey = { id: 'openai', provider: 'openai', billing: 'api-key', models: ['gpt-5'] };
const chatgptPlan = { id: 'chatgpt', provider: 'chatgpt', billing: 'plan', models: ['gpt-5'] };

/** One Worker in every way one can be connected or not (COR-3273). */
const everyPresence = (now: number) => [
  pairedWorker({
    label: 'Attic workstation',
    presence: { state: 'connected', lastSeenAt: now, connections: [openaiKey] },
  }),
  pairedWorker({
    installationId: 'd2b6f7e1-4c38-4a95-b0d3-6e9f1a2c5b74',
    label: 'Basement server',
    presence: { state: 'draining', lastSeenAt: now, connections: [chatgptPlan] },
  }),
  pairedWorker({
    installationId: SECOND,
    label: 'Kitchen laptop',
    presence: { state: 'offline', lastSeenAt: now - 3 * 60 * 60_000, connections: [chatgptPlan] },
  }),
  pairedWorker({
    installationId: 'f4a90c63-8e1d-4b72-a5c6-0d3b7e2f9148',
    label: 'Spare laptop',
    presence: { state: 'offline', connections: [] },
  }),
  pairedWorker({
    installationId: '0b8d3e57-6f24-4c1a-9e80-5a7c2d1f4b96',
    label: 'The studio computer beside the plotter, shared by everyone on the second floor',
    presence: {
      state: 'connected',
      lastSeenAt: now,
      connections: [
        {
          ...openaiKey,
          models: ['a-model-with-a-long-identifier-2026-11-20-preview', 'gpt-5', 'gpt-5-mini'],
        },
      ],
    },
  }),
];

const everyRow = [
  pairedWorker(),
  pairedWorker({
    installationId: SECOND,
    label: 'The build machine under the desk in the back room, next to the window',
    state: 'confirmed',
  }),
  pairedWorker({ installationId: 'c51e8f3a-6b27-4d90-8a4c-7f1d0e9b3c26', state: 'expired' }),
  pairedWorker({
    installationId: 'e08d4b79-2c5a-4163-9f7e-1b3a6d8c0f42',
    label: 'Old laptop',
    state: 'revoked',
  }),
];

const dialog = (page: Page) => page.getByRole('dialog');
const press = (page: Page, name: string) =>
  dialog(page).getByRole('button', { name, exact: true }).click();

async function named(page: Page, name = 'Studio laptop'): Promise<void> {
  // In the section, or in the one empty state of a page with no Workers.
  await page.getByRole('button', { name: 'Pair a Worker' }).click();
  await dialog(page).getByLabel('Name').fill(name);
}

async function code(page: Page): Promise<void> {
  await named(page);
  await press(page, 'Create code');
  await expect(dialog(page).getByText('Waiting for a Worker to use the code…')).toBeVisible();
}

/** Moves the page's clock past the next time it asks about the code. */
async function poll(page: Page): Promise<void> {
  await page.clock.runFor(2_100);
}

async function usedBy(page: Page, host: PairingHost, state: Worker['state']): Promise<void> {
  await code(page);
  host.workers = [pairedWorker({ state })];
  host.answers.set('pairing.get', { result: { state: 'used', installationId: FIRST } });
  await poll(page);
}

async function confirming(page: Page): Promise<void> {
  await pairedSection(page)
    .locator(`[data-worker="${FIRST}"]`)
    .getByRole('button', { name: /^Remove access/ })
    .click();
  await expect(dialog(page).getByText('Remove access for Studio laptop?')).toBeVisible();
}

/** Confirms the removal of `FIRST`, whose dialog is open. */
async function confirmed(page: Page): Promise<void> {
  await dialog(page)
    .getByLabel(`Type ${FIRST.slice(0, 8)} to confirm`)
    .fill(FIRST.slice(0, 8));
  await press(page, 'Remove access');
}

const failed = { status: 500 } as const;

/** Makes every copy fail, as a browser that refuses the clipboard does. */
async function refuseClipboard(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: () => Promise.reject(new Error('refused')) },
    });
    document.execCommand = () => false;
  });
}

/** What the section says of a removal that did not go as asked, once the host has `change`d. */
function noticeState(
  name: string,
  shows: string,
  change: (host: PairingHost) => void,
): PairingState {
  return {
    name: `notice-${name}`,
    before: (host) => (host.workers = [pairedWorker()]),
    async reach(page, host) {
      await confirming(page);
      change(host);
      await confirmed(page);
      await expect(dialog(page)).toHaveCount(0);
    },
    shows,
  };
}

export type PairingState = {
  readonly name: string;
  /** What the host has before the page opens. */
  readonly before?: (host: PairingHost) => void;
  /** What a person then does. */
  readonly reach?: (page: Page, host: PairingHost) => Promise<void>;
  /** Text that says the state is on screen. */
  readonly shows: string;
};

const sectionStates: readonly PairingState[] = [
  {
    // Nothing of either kind is known yet, so the whole page waits.
    name: 'page-loading',
    before: (host) => host.answers.set('list', 'held'),
    // Past the wait that keeps a quick read from flashing its placeholder.
    reach: (page) => page.clock.runFor(400),
    shows: 'Loading workers…',
  },
  { name: 'page-empty', shows: 'You can also pair one' },
  {
    name: 'page-first-paired',
    async reach(page, host) {
      await usedBy(page, host, 'active');
      await press(page, 'Done');
      await expect(dialog(page)).toHaveCount(0);
    },
    shows: "Interborough doesn't send them work yet; to run work elsewhere",
  },
  {
    name: 'section-list',
    before: (host) => (host.workers = everyRow),
    shows: 'Finishing setup',
  },
  {
    name: 'section-presence',
    before: (host) => (host.workers = everyPresence(Date.now())),
    shows: 'gpt-5 on your OpenAI API key',
  },
  {
    name: 'section-read-failed',
    before: (host) => host.answers.set('list', failed),
    shows: "Couldn't load paired Workers.",
  },
  {
    name: 'section-refresh-failed',
    before: (host) => (host.workers = everyRow),
    async reach(page, host) {
      await expect(pairedSection(page).getByText('Finishing setup')).toBeVisible();
      host.answers.set('list', failed);
      await page.clock.runFor(30_100);
    },
    shows: "Couldn't refresh paired Workers. This may be out of date.",
  },
  {
    name: 'section-forbidden',
    before: (host) => host.answers.set('list', { status: 403 }),
    shows: 'Only a workspace administrator can see or pair Workers.',
  },
  {
    name: 'section-read-only',
    before: (host) => {
      host.workers = everyRow;
      host.scopes = ['runs:read'];
    },
    shows: "You can see paired Workers but you can't change them.",
  },
  {
    name: 'section-removed',
    before: (host) => (host.workers = [pairedWorker()]),
    async reach(page) {
      await confirming(page);
      await confirmed(page);
      await expect(dialog(page)).toHaveCount(0);
    },
    shows: 'Access removed. On its computer, from your Corvidae folder, run',
  },
  {
    name: 'section-twelve',
    before: (host) =>
      (host.workers = Array.from({ length: 12 }, (_, index) =>
        pairedWorker({
          installationId: `${String(index).padStart(8, '0')}${FIRST.slice(8)}`,
          label: `Laptop ${String(index + 1)}`,
        }),
      )),
    shows: 'Laptop 12',
  },
  {
    name: 'section-longest-name',
    before: (host) =>
      (host.workers = [
        pairedWorker({ label: 'Reading room computer by the window, '.repeat(4).slice(0, 128) }),
        pairedWorker({ installationId: SECOND, label: 'x'.repeat(128) }),
      ]),
    shows: 'Reading room computer',
  },
  noticeState('already-removed', 'Access was already removed.', (host) => {
    host.workers = [pairedWorker({ state: 'revoked' })];
  }),
  noticeState('changed', 'Studio laptop changed since you opened this', (host) => {
    host.workers = [pairedWorker({ generation: 2 })];
  }),
  noticeState('no-longer-listed', 'Interborough no longer lists this Worker.', (host) => {
    host.workers = [];
  }),
  noticeState('unchecked', "Couldn't check this Worker, so nothing was removed.", (host) => {
    host.answers.set('list', failed);
  }),
  noticeState('failed', "Couldn't remove access. It may still have access.", (host) => {
    host.answers.set('revoke', failed);
  }),
];

const dialogStates: readonly PairingState[] = [
  { name: 'dialog-name', reach: (page) => named(page, ''), shows: 'So you can tell it apart' },
  {
    name: 'dialog-name-missing',
    async reach(page) {
      await named(page, '');
      await press(page, 'Create code');
    },
    shows: 'Enter a name.',
  },
  {
    name: 'dialog-name-too-long',
    async reach(page) {
      await named(page, 'x'.repeat(129));
      await press(page, 'Create code');
    },
    shows: 'Use 128 characters or fewer.',
  },
  {
    name: 'dialog-creating',
    before: (host) => host.answers.set('pairing.create', 'held'),
    async reach(page) {
      await named(page);
      await press(page, 'Create code');
    },
    shows: 'Creating code…',
  },
  {
    name: 'dialog-create-failed',
    before: (host) => host.answers.set('pairing.create', failed),
    async reach(page) {
      await named(page);
      await press(page, 'Create code');
    },
    shows: "Couldn't create a code.",
  },
  {
    name: 'dialog-unavailable',
    before: (host) =>
      host.answers.set('pairing.create', { status: 409, reason: 'pairing-unavailable' }),
    async reach(page) {
      await named(page);
      await press(page, 'Create code');
    },
    shows: "Pairing isn't available here.",
  },
  {
    name: 'dialog-forbidden',
    before: (host) => host.answers.set('pairing.create', { status: 403 }),
    async reach(page) {
      await named(page);
      await press(page, 'Create code');
    },
    shows: 'You no longer have permission to pair Workers.',
  },
  { name: 'dialog-code', reach: code, shows: 'Waiting for a Worker to use the code…' },
  {
    name: 'dialog-code-longest-name',
    async reach(page) {
      await named(page, 'x'.repeat(128));
      await press(page, 'Create code');
    },
    shows: 'Waiting for a Worker to use the code…',
  },
  {
    name: 'dialog-code-copy-failed',
    async reach(page) {
      await refuseClipboard(page);
      await code(page);
      await press(page, 'Copy pair command');
    },
    shows: "Couldn't copy. Select the text and copy it yourself.",
  },
  {
    name: 'dialog-code-expiring',
    async reach(page) {
      await code(page);
      await page.clock.fastForward(250_000);
    },
    shows: 'Expires in 0:',
  },
  {
    name: 'dialog-code-unchecked',
    async reach(page, host) {
      await code(page);
      host.answers.set('pairing.get', failed);
      await poll(page);
    },
    shows: "Can't check whether the code was used. Trying again.",
  },
  {
    name: 'dialog-cancelled',
    async reach(page, host) {
      await code(page);
      host.answers.set('pairing.get', { status: 404 });
      await poll(page);
    },
    shows: 'This code was cancelled.',
  },
  {
    name: 'dialog-cancelling',
    async reach(page, host) {
      await code(page);
      host.answers.set('pairing.cancel', 'held');
      await press(page, 'Cancel code');
    },
    shows: 'Cancelling the code…',
  },
  {
    name: 'dialog-checking',
    async reach(page, host) {
      await code(page);
      host.answers.set('pairing.cancel', 'held');
      await page.clock.fastForward(301_000);
    },
    shows: 'Checking whether the code was used…',
  },
  {
    name: 'dialog-cancel-failed',
    async reach(page, host) {
      await code(page);
      host.answers.set('pairing.cancel', failed);
      await press(page, 'Cancel code');
    },
    shows: "Couldn't cancel the code.",
  },
  {
    name: 'dialog-expired',
    async reach(page) {
      await code(page);
      await page.clock.fastForward(301_000);
    },
    shows: 'This code expired. Nothing was paired.',
  },
  {
    name: 'dialog-expired-unknown',
    async reach(page, host) {
      await code(page);
      host.answers.set('pairing.cancel', failed);
      await page.clock.fastForward(301_000);
    },
    shows: 'This code expired. Check the list to see whether a Worker used it.',
  },
  {
    name: 'dialog-used-waiting',
    reach: (page, host) => usedBy(page, host, 'confirmed'),
    shows: 'A Worker used your code. Waiting for the command to finish…',
  },
  {
    name: 'dialog-paired',
    reach: (page, host) => usedBy(page, host, 'active'),
    shows: "If it doesn't match, something else used your code.",
  },
  {
    name: 'dialog-unfinished',
    reach: (page, host) => usedBy(page, host, 'expired'),
    shows: "A Worker used your code but didn't finish.",
  },
  {
    name: 'dialog-access-removed',
    reach: (page, host) => usedBy(page, host, 'revoked'),
    shows: "That Worker's access was removed.",
  },
  {
    name: 'dialog-used-unknown',
    async reach(page, host) {
      await code(page);
      host.answers.set('pairing.get', { result: { state: 'used' } });
      await poll(page);
    },
    shows: 'The code was used. Check the list of paired Workers.',
  },
];

const confirmationStates: readonly PairingState[] = [
  {
    name: 'confirmation',
    before: (host) => (host.workers = [pairedWorker()]),
    reach: confirming,
    shows: `Type ${FIRST.slice(0, 8)} to confirm`,
  },
  {
    name: 'confirmation-longest-name',
    before: (host) => (host.workers = [pairedWorker({ label: 'x'.repeat(128) })]),
    reach: (page) =>
      pairedSection(page)
        .getByRole('button', { name: /^Remove access/ })
        .click(),
    shows: `Type ${FIRST.slice(0, 8)} to confirm`,
  },
  {
    name: 'confirmation-busy',
    before: (host) => {
      host.workers = [pairedWorker()];
      host.answers.set('revoke', 'held');
    },
    async reach(page) {
      await confirming(page);
      await confirmed(page);
    },
    shows: 'Removing access…',
  },
];

/** Every state of the section, the pairing dialog and the confirmation. */
export const PAIRING_STATES: readonly PairingState[] = [
  ...sectionStates,
  ...dialogStates,
  ...confirmationStates,
];

/** The state called `name`. */
export function pairingState(name: string): PairingState {
  const found = PAIRING_STATES.find((state) => state.name === name);
  if (found === undefined) throw new Error(`There is no pairing state "${name}".`);
  return found;
}

/** Opens the page in `state`, with a clock the state may move. */
export async function openPairingState(page: Page, state: PairingState): Promise<PairingHost> {
  const host = new PairingHost();
  state.before?.(host);
  await host.stand(page);
  await page.clock.install();
  await page.goto('/health/workers');
  await expect(pairedSection(page).or(page.getByTestId('workers-state')).first()).toBeVisible();
  await state.reach?.(page, host);
  await expect(page.getByText(state.shows).first()).toBeVisible();
  return host;
}
