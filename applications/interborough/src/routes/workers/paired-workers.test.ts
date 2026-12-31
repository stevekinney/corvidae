/**
 * The "Paired Workers" section of the Workers page (COR-3264), one `describe` per acceptance
 * criterion. The tables these cases follow are in "COR-3264: outcomes and evidence".
 */
import { cleanup, fireEvent, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';

import { router } from '~/src/lib/router.svelte.ts';
import { openAdvanced, ScriptedFetch } from '~/src/lib/workers-route.test-support.ts';
import { diagnosticsBody, version } from './deployments-test-support.test-support.ts';
import { deployment, queue, routeHappyPaths, worker } from './index-actions.test-support.ts';
import WorkersRoute from './index.svelte';
import type { EnrolledWorker } from './paired-workers-data.ts';
import {
  CANARY,
  enrolled,
  Fault,
  Page,
  settle,
  TestClock,
  TestHost,
} from './paired-workers.test-support.ts';

const FIRST = 'aaaaaaaa-1111-4111-8111-111111111111';
const SECOND = 'bbbbbbbb-2222-4222-8222-222222222222';
const REMOVED =
  'Access removed. On its computer, from your Corvidae folder, run ./applications/personal-worker/src/main.ts unpair and press Enter if it asks for a revocation code.';
const CHECK_LIST = 'The code was used. Check the list of paired Workers.';
const COPY_BUTTONS = ['Copy setup command', 'Copy pair command', 'Copy code'];

let clock: TestClock;
let host: TestHost;
let fleet: ScriptedFetch;
const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
  spyOn(console, name),
);

beforeEach(() => {
  if (!(window instanceof Window)) throw new Error('expected a happy-dom test window');
  window.happyDOM.setURL('http://localhost/');
  router.navigate('/health/workers', { replace: true });
  for (const spy of consoles) spy.mockClear();
  fleet = new ScriptedFetch();
  clock = new TestClock();
  host = new TestHost(clock);
});

afterEach(async () => {
  setSystemTime();
  cleanup();
  await settle();
  host.restore();
  fleet.restore();
});

async function open(workers: EnrolledWorker[] = []): Promise<Page> {
  host.workers = workers;
  const page = new Page(clock);
  await settle();
  return page;
}

const used = (installationId?: string) => () => ({
  state: 'used',
  ...(installationId === undefined ? {} : { installationId }),
});

describe('AC1: the section', () => {
  test('reading: only a placeholder', async () => {
    host.ignore('list');
    const page = await open();
    expect(page.section.querySelector('.cinder-skeleton-group')).not.toBeNull();
    expect(page.buttonsIn(page.section)).toEqual([]);
  });

  test('no Workers: one way to pair one', async () => {
    const page = await open();
    const said = page.text(page.section);
    expectWhole(
      page.section,
      "Programs you paired on Interborough's computer. One gets work only from an agent whose file names it.",
    );
    expect(said).not.toContain('connect a worker above');
    expect(said).toContain('No Worker paired');
    expect(said).toContain('Pair one to see it here.');
    expect(page.buttonsIn(page.section)).toEqual(['Pair a Worker']);
  });

  test('a read that fails with nothing held, then answers', async () => {
    host.refuse('list', 500);
    const page = await open();
    expect(page.text(page.section)).toContain("Couldn't load paired Workers.");
    expect(page.buttonsIn(page.section)).toEqual(['Try again']);
    host.usual('list');
    await page.press('Try again', page.section);
    expect(page.text(page.section)).not.toContain("Couldn't load");
    expect(page.buttonsIn(page.section)).toEqual(['Pair a Worker']);
  });

  test('a read that fails with a list held keeps it, and its removal still reads again', async () => {
    const page = await open([enrolled()]);
    host.refuse('list', 500);
    await clock.pass(30_000);
    expect(page.text(page.section)).toContain(
      "Couldn't refresh paired Workers. This may be out of date.",
    );
    expect(page.section.querySelectorAll('[data-worker]')).toHaveLength(1);
    expect(page.buttonsIn(page.section)).toEqual([
      'Pair a Worker',
      'Try again',
      `Remove access, Studio laptop, ${FIRST}`,
    ]);
    const before = host.count('list');
    await page.openRemoval(FIRST);
    await page.confirmRemoval(FIRST);
    expect(host.count('list')).toBe(before + 1);
    expect(host.changes).toEqual([]);
  });

  test('not an administrator', async () => {
    const page = await open([enrolled()]);
    host.refuse('list', 403);
    await clock.pass(30_000);
    expect(page.text(page.section)).toContain(
      'Only a workspace administrator can see or pair Workers.',
    );
    expect(page.section.querySelector('[data-worker]')).toBeNull();
    expect(page.buttonsIn(page.section)).toEqual([]);
    expect(page.store.hasScope('system:read')).toBe(true);
  });

  test('without `settings:write`: the list, the line that says so, and nothing to press', async () => {
    host.scopes = [];
    const page = await open([enrolled()]);
    const readOnly = "You can see paired Workers but you can't change them.";
    expect(page.text(page.section)).toContain(readOnly);
    expect(page.buttonsIn(page.section)).toEqual([]);
    host.workers = [];
    await clock.pass(30_000);
    expect(page.text(page.section)).toContain('No Worker paired');
    expect(page.text(page.section)).not.toContain('Pair one to see it here.');
    expect(page.buttonsIn(page.section)).toEqual([]);
    host.refuse('list', 500);
    await clock.pass(30_000);
    expect(page.text(page.section)).toContain(readOnly);
    expect(page.buttonsIn(page.section)).toEqual(['Try again']);
  });

  test('a session that does not answer holds nothing back', async () => {
    host.scopes = undefined;
    const page = await open();
    expect(page.buttonsIn(page.section)).toEqual(['Pair a Worker']);
  });

  test.each(['answered', 'failed', 'waiting', 'empty'] as const)(
    'on the page there is one, before Advanced, while the Weft reads are %s',
    async (state) => {
      if (state === 'waiting') {
        for (const method of [
          'weft.workers.list',
          'weft.task.queues.list',
          'weft.tasks.diagnostics',
        ]) {
          fleet.deferJsonRpcMethod(method);
        }
      } else if (state !== 'failed') {
        routeHappyPaths(
          fleet,
          state === 'empty' ? { workers: [], deployments: [], queues: [] } : {},
        );
      }
      host.workers = [enrolled()];
      const page = new Page(clock, WorkersRoute);
      await settle();
      expect(page.view.getAllByRole('region', { name: 'Paired Workers' })).toHaveLength(1);
      expect(page.section.querySelectorAll('[data-worker]')).toHaveLength(1);
      const advanced = page.view.queryByTestId('workers-advanced');
      expect(advanced === null).toBe(state === 'waiting' || state === 'empty');
      if (advanced !== null) {
        expect(
          page.section.compareDocumentPosition(advanced) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).not.toBe(0);
      }
    },
  );
});

describe('AC2: the rows', () => {
  const four = [
    enrolled({ installationId: 'd', label: 'Alpha', state: 'revoked' }),
    enrolled({ installationId: 'c', label: 'Alpha', state: 'expired' }),
    enrolled({ installationId: 'b', label: 'Alpha', state: 'confirmed' }),
    enrolled({ installationId: SECOND, label: 'Zulu' }),
    enrolled({ installationId: FIRST, label: 'Zulu' }),
    enrolled({ installationId: 'e', label: 'Bravo' }),
  ];

  test('are in order, and same-named ones are told apart by identifier', async () => {
    const page = await open(four);
    const rows = [...page.section.querySelectorAll<HTMLElement>('[data-worker]')];
    expect(rows.map((row) => row.dataset['worker'])).toEqual(['e', FIRST, SECOND, 'b', 'c', 'd']);
    expect(page.text(rows[1])).toContain(FIRST);
    expect(page.text(rows[2])).toContain(SECOND);
  });

  test('puts names that end in a number in the order of the number', async () => {
    const page = await open(
      ['Laptop 10', 'Laptop 2', 'Laptop 1'].map((label) =>
        enrolled({ installationId: label, label }),
      ),
    );
    const rows = [...page.section.querySelectorAll<HTMLElement>('[data-worker]')];
    expect(rows.map((row) => row.dataset['worker'])).toEqual(['Laptop 1', 'Laptop 2', 'Laptop 10']);
  });

  test.each([
    [SECOND, 'Offline Start it on its computer to use it Never connected', 'neutral', 1],
    ['b', 'Finishing setup Waiting for the pair command to finish', 'pending', 1],
    ['c', "Setup didn't finish Pair it again with a new code", 'warning', 1],
    ['d', 'Access removed', 'neutral', 0],
  ])('%s says %s and nothing more', async (id, standing, tone, actions) => {
    const page = await open(four);
    const row = page.section.querySelector<HTMLElement>(`[data-worker="${id}"]`)!;
    expect(page.text(row.querySelector<HTMLElement>('.cinder-grouped-list-item__subtitle'))).toBe(
      standing,
    );
    expect(row.querySelector('.cinder-status-dot')?.getAttribute('data-cinder-status')).toBe(tone);
    const buttons = row.querySelectorAll('button');
    expect(buttons).toHaveLength(actions);
    for (const button of buttons) {
      expect(page.text(button)).toBe('Remove access');
      expect(button.querySelector('svg')).not.toBeNull();
    }
    expect(page.text(page.section)).not.toMatch(/Connected|Disconnected|Draining/);
  });
});

/** What the row of `id` says under its name, and the tone of its dot. */
function said(page: Page, id: string) {
  const row = page.section.querySelector<HTMLElement>(`[data-worker="${id}"]`)!;
  return {
    words: page.text(row.querySelector<HTMLElement>('.cinder-grouped-list-item__subtitle')),
    tone: row.querySelector('.cinder-status-dot')?.getAttribute('data-cinder-status'),
  };
}

/** COR-3273, AC11, by its table "What the row says". */
describe('whether a paired Worker is connected', () => {
  const key = { id: 'openai', provider: 'openai', billing: 'api-key', models: ['gpt-5'] };
  const plan = { id: 'chatgpt', provider: 'chatgpt', billing: 'plan', models: ['gpt-5', 'o3'] };
  const connected = (connections: (typeof key)[] = [key]) =>
    ({ state: 'connected', lastSeenAt: 1_700_000_000_000, connections }) as const;

  test.each([
    ['its models and who pays', connected(), 'Connected gpt-5 on your OpenAI API key', 'success'],
    ['a plan', connected([plan]), 'Connected gpt-5 and o3 on your ChatGPT plan', 'success'],
    [
      'a provider this page has no words for',
      connected([{ ...key, provider: 'elsewhere' }]),
      'Connected gpt-5',
      'success',
    ],
    ['a Worker that said nothing readable', connected([]), 'Connected', 'success'],
    [
      'an operator drained it',
      { ...connected(), state: 'draining' },
      'Draining It takes no new work until an operator resumes it.',
      'neutral',
    ],
    [
      'never seen',
      { state: 'offline', connections: [] },
      'Offline Start it on its computer to use it Never connected',
      'neutral',
    ],
  ] as const)('%s', async (_name, presence, words, tone) => {
    const page = await open([
      enrolled({ presence: { ...presence, connections: [...presence.connections] } }),
    ]);
    expect(said(page, FIRST)).toEqual({ words, tone });
    expectWhole(
      page.section,
      "Programs you paired on Interborough's computer. One gets work only from an agent whose file names it.",
    );
  });

  test('seen before: when that was', async () => {
    // At noon, because three hours ago is "yesterday" early in the day.
    setSystemTime(Date.UTC(2026, 0, 5, 12));
    const lastSeenAt = Date.now() - 3 * 60 * 60_000;
    const page = await open([
      enrolled({ presence: { state: 'offline', lastSeenAt, connections: [key] } }),
    ]);
    expect(said(page, FIRST)).toEqual({
      words: 'Offline Start it on its computer to use it Last seen 3 h ago',
      tone: 'neutral',
    });
  });

  test('a Worker whose access is gone says that alone', async () => {
    const page = await open([enrolled({ state: 'revoked', presence: connected() })]);
    expect(said(page, FIRST).words).toBe('Access removed');
  });

  test('a start and a stop show at the next read, each Worker of one name its own', async () => {
    const offline = { state: 'offline', connections: [] } as { state: 'offline'; connections: [] };
    const two = (first: EnrolledWorker['presence']) => [
      enrolled({ presence: first }),
      enrolled({ installationId: SECOND, presence: offline }),
    ];
    const page = await open(two(offline));
    expect(said(page, FIRST).words).toStartWith('Offline');
    host.workers = two(connected());
    await clock.pass(30_000);
    expect(said(page, FIRST).words).toBe('Connected gpt-5 on your OpenAI API key');
    expect(said(page, SECOND).words).toStartWith('Offline');
    host.workers = two({ ...offline, lastSeenAt: Date.now() });
    await clock.pass(30_000);
    expect(said(page, FIRST).words).toStartWith('Offline');
    expect(said(page, FIRST).words).toContain('Last seen');
  });
});

describe('how to start an offline Worker', () => {
  const START =
    "To start an offline Worker, open a terminal on Interborough's computer. The first time, from your Corvidae folder, run ./applications/personal-worker/src/main.ts connect --provider openai to add your OpenAI API key. Then run ./applications/personal-worker/src/main.ts run --provider openai --model <model-id> with a model's name in place of <model-id>. For a ChatGPT plan, change openai to chatgpt in both.";
  const offline = {
    state: 'offline' as const,
    connections: [{ provider: 'openai', billing: 'api-key', models: ['x; echo pasted'] }],
  };

  test('is said once while any Worker that has access is offline', async () => {
    const page = await open([
      enrolled({ presence: { ...offline, state: 'connected' } }),
      enrolled({ installationId: SECOND, state: 'revoked' }),
    ]);
    expect(page.text(page.section)).not.toContain('To start an offline Worker');
    host.workers = [
      enrolled({ presence: offline }),
      enrolled({ installationId: SECOND, presence: offline }),
    ];
    await clock.pass(30_000);
    expect(page.text(page.section).split(START)).toHaveLength(2);
    // What a Worker says of itself is never in a command to paste.
    expect(page.text(page.section)).not.toContain('echo pasted');
  });
});

/** COR-3273, AC12. */
describe('a paired Worker that is running', () => {
  const ITS_DEPLOYMENT = `corvidae-personal-worker.${FIRST}`;
  const session = worker({
    id: FIRST,
    queue: `worker-${FIRST}`,
    deploymentName: ITS_DEPLOYMENT,
  });
  const reported = deployment({ deploymentName: ITS_DEPLOYMENT });
  const itsQueue = queue({ queue: `worker-${FIRST}` });
  const presence = { state: 'connected', connections: [] } as {
    state: 'connected';
    connections: [];
  };

  test('is in its own section and nowhere among the connected workers', async () => {
    host.workers = [enrolled({ presence })];
    routeHappyPaths(fleet, { workers: [worker()], queues: [queue()] });
    const alone = new Page(clock, WorkersRoute);
    await settle();
    const before = alone.text(alone.view.getByTestId('workers-summary'));
    cleanup();

    routeHappyPaths(fleet, {
      workers: [worker(), session],
      deployments: [deployment(), reported],
      queues: [queue(), itsQueue],
    });
    const page = new Page(clock, WorkersRoute);
    await settle();
    expect(page.text(page.view.getByTestId('workers-summary'))).toBe(before);
    const rows = [...document.querySelectorAll<HTMLElement>('[data-worker-row]')];
    expect(rows.map((row) => row.dataset['workerRow'])).toEqual(['wkr_1']);
    expect(page.section.querySelectorAll('[data-worker]')).toHaveLength(1);
    expect(said(page, FIRST).words).toBe('Connected');
    expect(page.text(document.body)).not.toContain(`worker-${FIRST}`);
  });

  test('leaves the page as empty of connected workers as it was', async () => {
    host.workers = [enrolled({ presence })];
    routeHappyPaths(fleet, { workers: [session], deployments: [reported], queues: [itsQueue] });
    const page = new Page(clock, WorkersRoute);
    await settle();
    expect(emptyState(page).dataset['state']).toBe('empty');
    expect(page.section.querySelectorAll('[data-worker]')).toHaveLength(1);
  });

  /** Answers for each of `deployments` with one draining build of its own. */
  function routeBuilds(deployments: readonly string[]): void {
    const builds = deployments.map((deploymentName) =>
      version('its-build', { deploymentName, state: 'draining' }),
    );
    fleet.routeJsonRpcMethodBy('weft.worker.deployments.diagnostics', ({ deploymentName: one }) =>
      diagnosticsBody(
        builds.filter(({ deploymentName }) => one === undefined || deploymentName === one),
        null,
      ),
    );
  }

  /** The Deployments tab, where each of `deployments` has one draining build of its own. */
  async function deploymentsTab(deployments: readonly string[]) {
    router.navigate('/health/workers?tab=deployments', { replace: true });
    routeHappyPaths(fleet, {
      workers: [{ ...session, buildId: 'its-build', inFlight: 0 }],
      deployments: [reported],
      queues: [queue()],
    });
    routeBuilds(deployments);
    const page = new Page(clock, WorkersRoute);
    await settle();
    await openAdvanced(page.view);
    await settle();
    /** What a card says: its accessible name, its heading, the line below and its first body line. */
    const card = (deploymentName: string) => {
      const region = document.querySelector<HTMLElement>(`[data-deployment="${deploymentName}"]`)!;
      return {
        named: region.getAttribute('aria-label'),
        heading: page.text(within(region).getByRole('heading', { level: 3 })),
        line: page.text(region.querySelector<HTMLElement>('.cinder-section-heading__description')),
        first: page.text(
          region.querySelector<HTMLElement>('.weft-deployment__body')!
            .firstElementChild as HTMLElement,
        ),
      };
    };
    return { page, card, region: (name: string) => page.view.getByRole('region', { name }) };
  }

  test('counts on its build in the Deployments tab, which cannot be removed under it', async () => {
    host.workers = [enrolled({ presence })];
    const { page, region } = await deploymentsTab([ITS_DEPLOYMENT]);
    const row = within(region(`Studio laptop, ${ITS_DEPLOYMENT}`)).getByRole('row', {
      name: /its-build/,
    });
    expect(page.text(row)).toContain('1 worker, 0/4 in flight');
    expect(page.text(row)).toContain(
      'Cannot remove: 1 connected Worker still uses this build. Drain it and let it disconnect first.',
    );
    expect(within(row).getByRole<HTMLButtonElement>('button', { name: 'Remove' }).disabled).toBe(
      true,
    );
  });

  test('AC16: heads the card of its deployment, by its pairing and never by what it announced', async () => {
    const [unknown, nameless] = [crypto.randomUUID(), crypto.randomUUID()];
    const own = (installationId: string) => `corvidae-personal-worker.${installationId}`;
    const third = crypto.randomUUID();
    host.workers = [
      enrolled({ presence }),
      // Two of one name are told apart by the deployment, which each card says.
      enrolled({ installationId: SECOND, presence }),
      enrolled({ installationId: third, label: 'Old desktop', state: 'revoked' }),
      enrolled({ installationId: nameless, label: '' }),
    ];
    const { page, card } = await deploymentsTab([
      ...[FIRST, SECOND, third, unknown, nameless].map(own),
      'corvidae-personal-worker',
    ]);
    const line = 'Paired Worker. See it in Paired Workers, above.';
    for (const installationId of [FIRST, SECOND])
      expect(card(own(installationId))).toEqual({
        named: `Studio laptop, ${own(installationId)}`,
        heading: 'Studio laptop',
        line,
        first: own(installationId),
      });
    expect(card(own(third))).toEqual({
      named: `Old desktop, ${own(third)}`,
      heading: 'Old desktop',
      line: 'No longer paired.',
      first: own(third),
    });
    // With no name to show, the deployment's own name stays the heading and is said once.
    for (const [name, words] of [
      [own(unknown), 'No longer paired.'],
      [own(nameless), line],
      ['corvidae-personal-worker', ''],
    ] as const) {
      const { first, ...said } = card(name);
      expect(said).toEqual({ named: name, heading: name, line: words });
      expect(first).not.toBe(name);
    }
    // Its access goes while the tab is open.
    await page.openRemoval(FIRST);
    await page.confirmRemoval(FIRST);
    expect(card(own(FIRST))).toMatchObject({ heading: 'Studio laptop', line: 'No longer paired.' });
  });

  test('is not called unpaired while nobody can say', async () => {
    host.refuse('list', 403);
    const { card } = await deploymentsTab([ITS_DEPLOYMENT]);
    expect(card(ITS_DEPLOYMENT)).toMatchObject({ heading: ITS_DEPLOYMENT, line: '' });
  });

  describe('AC17: with no other Worker, an operator still reaches its deployment', () => {
    const gone = { ...session, disconnectedAt: 1, buildId: 'its-build' };
    const draining: EnrolledWorker['presence'] = { state: 'draining', connections: [] };
    const offline: EnrolledWorker['presence'] = {
      state: 'offline',
      lastSeenAt: 1,
      connections: [],
    };
    const DRAINED = 'It takes no new work until an operator resumes it.';
    /** What the page draws with these records, and this in Weft's own list. */
    async function alone(records: EnrolledWorker[], sessions: (typeof session)[], tab = '') {
      host.workers = records;
      router.navigate(`/health/workers${tab}`, { replace: true });
      routeHappyPaths(fleet, { workers: sessions, deployments: [], queues: [] });
      routeBuilds([ITS_DEPLOYMENT]);
      const page = new Page(clock, WorkersRoute);
      await settle();
      return page;
    }
    const card = () => document.querySelector<HTMLElement>(`[data-deployment="${ITS_DEPLOYMENT}"]`);

    test.each([
      ['connected', enrolled({ presence }), [session]],
      ['drained', enrolled({ presence: draining }), [session]],
      ['offline', enrolled({ presence: offline }), [gone]],
      // A host that restarted has forgotten its sessions, and still has its builds.
      ['offline since the host restarted', enrolled({ presence: offline }), []],
      ['removed', enrolled({ state: 'revoked' }), [gone]],
      ['removed, since the host restarted', enrolled({ state: 'revoked' }), []],
    ] as const)('%s', async (_name, record, sessions) => {
      const page = await alone([record], [...sessions], '?tab=deployments');
      expectWhole(emptyState(page), 'No other workers connected');
      expect(page.view.queryByTestId('workers-summary')).toBeNull();
      for (const name of ['Resume', 'Drain'])
        expect(within(card()!).getByRole<HTMLButtonElement>('button', { name }).disabled).toBe(
          false,
        );
      cleanup();

      // Without the address, it is there and closed.
      const closed = await alone([record], [...sessions]);
      expect(closed.view.getByTestId('workers-advanced')).not.toBeNull();
      expect(card()).toBeNull();
    });

    test.each([
      ['nobody is paired', []],
      ['the one that is paired has never connected', [enrolled()]],
    ])('Advanced stays hidden while %s', async (_name, records) => {
      const page = await alone(records, [], '?tab=deployments');
      expect(page.view.queryByTestId('workers-advanced')).toBeNull();
    });

    test('its row opens the deployment that an operator has to resume', async () => {
      const page = await alone([enrolled({ presence: draining })], [session]);
      expect(said(page, FIRST).words).toContain(DRAINED);
      const open = () =>
        within(page.section).getByRole('button', {
          name: `Open deployment, Studio laptop, ${FIRST}`,
        });
      await fireEvent.click(open());
      await settle();
      expect(`${window.location.pathname}${window.location.search}`).toBe(
        `/health/workers?tab=deployments&deployment=${ITS_DEPLOYMENT}`,
      );
      const heading = within(card()!).getByRole('heading', { level: 3 });
      expect(document.activeElement).toBe(heading);
      // A later answer does not take the person back to it, and asking again does.
      heading.blur();
      await page.queryClient.invalidateQueries();
      await settle();
      expect(document.activeElement).not.toBe(heading);
      // It is the same address, so Back has nothing new to step through.
      const entries = window.history.length;
      await fireEvent.click(open());
      await settle();
      expect(document.activeElement).toBe(within(card()!).getByRole('heading', { level: 3 }));
      expect(window.history.length).toBe(entries);
    });

    test('it keeps the entry a Back has reached before the router has followed', async () => {
      const page = await alone([enrolled({ presence: draining })], [session]);
      const open = () =>
        within(page.section).getByRole('button', {
          name: `Open deployment, Studio laptop, ${FIRST}`,
        });
      await fireEvent.click(open());
      await settle();
      const opened = window.location.href;
      // As during a Back: the browser is there, and the router still has the address it left.
      window.history.replaceState(null, '', '/health/workers');
      expect(router.search.get('deployment')).toBe(ITS_DEPLOYMENT);
      const entries = window.history.length;
      await fireEvent.click(open());
      await settle();
      expect(window.location.href).toBe(opened);
      expect(window.history.length).toBe(entries + 1);
    });

    test('someone who may not operate it is offered neither, and may still look', async () => {
      const page = await alone([enrolled({ presence: draining })], [session], '?tab=deployments');
      page.store.denyScope('system:admin');
      await settle();
      expect(said(page, FIRST).words).toContain(DRAINED);
      expect(page.buttonsIn(page.section).join()).not.toContain('Open deployment');
      const inCard = within(card()!);
      expect(inCard.getByRole<HTMLButtonElement>('button', { name: 'Drain' }).disabled).toBe(true);
      expect(inCard.queryByRole('button', { name: 'Resume' })).toBeNull();
    });

    test('a Worker that is not drained has nothing to open', async () => {
      const page = await alone([enrolled({ presence })], [session]);
      expect(page.buttonsIn(page.section).join()).not.toContain('Open deployment');
    });
  });

  test('keeps in the lists what is not its own', async () => {
    router.navigate('/health/workers?tab=queues', { replace: true });
    routeHappyPaths(fleet, {
      workers: [session, worker({ id: 'other', deploymentName: 'corvidae-personal-worker' })],
      deployments: [reported],
      // A task waits on the second Worker's queue, and nothing is on the first one's.
      queues: [itsQueue, queue({ queue: `worker-${SECOND}`, backlog: 1 }), queue()],
    });
    const page = new Page(clock, WorkersRoute);
    await settle();
    const rows = [...document.querySelectorAll<HTMLElement>('[data-worker-row]')];
    expect(rows.map((row) => row.dataset['workerRow'])).toEqual(['other']);
    const queues = page.text(page.view.getByRole('tabpanel', { name: 'Task queues' }));
    expect(queues).toContain(`worker-${SECOND}`);
    expect(queues).toContain('default');
    expect(queues).not.toContain(`worker-${FIRST}`);
  });
});

describe('AC4: the pairing dialog', () => {
  test('asks for a name, and sends nothing without a good one', async () => {
    const page = await open();
    await page.openPairing('');
    expect(page.text()).toContain('Pair a Worker');
    expect(page.text()).toContain('The Worker must be on the same computer as Interborough.');
    expect(page.text()).toContain('So you can tell it apart, such as Studio laptop.');
    expect(page.controls).toEqual(['Cancel', 'Create code']);
    await page.press('Create code');
    expect(page.text()).toContain('Enter a name.');
    const field = within(page.dialog!).getByLabelText('Name');
    await fireEvent.input(field, { target: { value: 'x'.repeat(129) } });
    await page.press('Create code');
    expect(page.text()).toContain('Use 128 characters or fewer.');
    expect(host.changes).toEqual([]);
  });

  test('sends one `create` however often it is pressed', async () => {
    host.ignore('pairing.create');
    const page = await open();
    await page.openPairing('  Studio laptop ');
    const button = within(page.dialog!).getByRole('button', { name: 'Create code' });
    button.click();
    button.click();
    button.click();
    await settle();
    expect(page.text()).toContain('Creating code…');
    expect(page.controls[0]).toBe('Cancel');
    button.click();
    await settle();
    expect(host.changes).toEqual(['pairing.create']);
    expect(host.calls.at(-1)?.params).toEqual({ label: 'Studio laptop' });
  });

  test('a `create` that fails can be tried again', async () => {
    host.refuse('pairing.create', 500);
    const page = await open();
    await page.showCode();
    expect(page.text()).toContain("Couldn't create a code.");
    expect(page.controls).toEqual(['Cancel', 'Try again']);
    host.usual('pairing.create');
    await page.press('Try again');
    expect(page.text()).toContain(CANARY);
  });

  test.each([
    [
      409,
      'pairing-unavailable',
      "Pairing isn't available here. A Worker can only pair with Interborough on its own computer.",
    ],
    [403, undefined, 'You no longer have permission to pair Workers.'],
  ])('a `create` refused with %d ends it', async (status, reason, words) => {
    host.refuse('pairing.create', status, reason);
    const page = await open();
    await page.showCode();
    expect(page.text()).toContain(words);
    expect(page.controls).toEqual(['Close']);
  });

  test('shows the code with what to do with it', async () => {
    const page = await open();
    await page.showCode();
    const said = page.text();
    for (const words of [
      'Pair Studio laptop',
      "In a terminal on Interborough's computer, from your Corvidae folder, run:",
      '1. Set up the Worker',
      './applications/personal-worker/src/main.ts init',
      '2. Start pairing',
      './applications/personal-worker/src/main.ts pair --origin http://127.0.0.1:4500 --scope scope-1 --yes',
      '3. When it asks "Pairing code:", paste this code. Nothing shows as you paste.',
      CANARY,
      'Anyone who uses this code can pair a Worker in your name. Paste it only into that command.',
      'Expires in 5:00',
      'Waiting for a Worker to use the code…',
      'If the command stops with an error, do what it says. If it says to run unpair first, run ./applications/personal-worker/src/main.ts unpair, press Enter if it asks for a revocation code, then run step 2 again.',
    ]) {
      expect(said).toContain(words);
    }
    expect(said).not.toContain('corvidae-worker');
    const commands = [...page.dialog!.querySelectorAll('code')];
    expect(commands).toHaveLength(4);
    // On a page read right to left, a command that isn't held left to right is scrambled.
    for (const command of commands) expect(command.closest('[dir="ltr"]')).not.toBeNull();
    expect(page.controls).toEqual([...COPY_BUTTONS, 'Cancel code']);
    await clock.pass(51_000);
    expect(page.text()).toContain('Expires in 4:09');
  });

  test('says when a copy failed, under the button that was pressed', async () => {
    const page = await open();
    await page.showCode();
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error('refused')) },
    });
    try {
      for (const name of COPY_BUTTONS) {
        await page.press(name);
        const said = within(page.dialog!).getByText(
          "Couldn't copy. Select the text and copy it yourself.",
        );
        const button = within(page.dialog!).getByRole('button', { name });
        const line = [...page.dialog!.querySelectorAll('.ib-pair-worker__heading')].find((each) =>
          each.contains(button),
        );
        expect(line?.nextElementSibling?.contains(said)).toBe(true);
        expect(said.closest('[role="status"]')).not.toBeNull();
      }
      expect(page.controls).toEqual([...COPY_BUTTONS, 'Cancel code']);
    } finally {
      if (clipboard === undefined) Reflect.deleteProperty(navigator, 'clipboard');
      else Object.defineProperty(navigator, 'clipboard', clipboard);
    }
  });

  test('says once that the code is about to expire, and offers another', async () => {
    const page = await open();
    await page.showCode();
    await clock.pass(239_000);
    expect(page.text()).not.toContain('about to expire');
    await clock.pass(1_000);
    const line = within(page.dialog!).getByText('This code is about to expire.');
    expect(line.closest('[role="status"]')).not.toBeNull();
    // Announced, and not drawn: the time beside it says the same.
    expect(line.classList.contains('cinder-sr-only')).toBe(true);
    expect(page.controls).toEqual([...COPY_BUTTONS, 'Cancel code', 'New code']);
    for (const name of ['Cancel code', 'New code']) {
      const button = within(page.dialog!).getByRole('button', { name });
      expect(button.classList.contains('button-variant-secondary')).toBe(true);
    }
    await clock.pass(5_000);
    expect(within(page.dialog!).getByText('This code is about to expire.')).toBe(line);
  });

  test('says when it cannot check the code, and stops saying it', async () => {
    const page = await open();
    await page.showCode();
    host.refuse('pairing.get', 500);
    await clock.pass(2_000);
    expect(page.text()).toContain("Can't check whether the code was used. Trying again.");
    expect(page.text()).not.toContain('Waiting for a Worker to use the code…');
    expect(page.text()).toContain(CANARY);
    host.usual('pairing.get');
    await clock.pass(2_000);
    expect(page.text()).not.toContain("Can't check");
  });

  test.each([
    [404, 'This code was cancelled.', ['Close', 'New code']],
    [403, 'You no longer have permission to pair Workers.', ['Close']],
  ])('a `get` refused with %d', async (status, words, controls) => {
    const page = await open();
    await page.showCode();
    host.refuse('pairing.get', status);
    await clock.pass(2_000);
    expect(page.text()).toContain(words);
    expect(page.controls).toEqual(controls);
  });

  test('a cancel shows that it is under way, and cannot be dismissed', async () => {
    const page = await open();
    await page.showCode();
    host.ignore('pairing.cancel');
    await page.press('Cancel code');
    expect(page.text()).toContain('Cancelling the code…');
    expect(page.controls).toEqual([]);
    expect(page.dialog!.querySelector('.cinder-modal__close')).toBeNull();
    expect(page.dialog!.querySelector('.cinder-spinner')).not.toBeNull();
    await page.escape();
    expect(page.text()).toContain('Cancelling the code…');
  });

  test('a code whose time is up is checked, which cannot be dismissed either', async () => {
    const page = await open();
    await page.showCode();
    const answer = Promise.withResolvers<unknown>();
    host.on('pairing.cancel', () => answer.promise);
    await clock.pass(300_000);
    expect(page.text()).toContain('Checking whether the code was used…');
    expect(page.controls).toEqual([]);
    expect(page.dialog!.querySelector('.cinder-spinner')).not.toBeNull();
    await page.escape();
    expect(page.text()).toContain('Checking whether the code was used…');
    answer.resolve({ cancelled: true });
    await settle();
    expect(page.text()).toContain('This code expired. Nothing was paired.');
    expect(page.dialog!.querySelector('.cinder-spinner')).toBeNull();
  });

  test('a cancel that fails says until when the code works', async () => {
    const page = await open();
    await page.showCode();
    host.refuse('pairing.cancel', 500);
    await page.press('Cancel code');
    expect(page.text()).toMatch(
      /Couldn't cancel the code\. It still works until \d+:\d\d\s?[AP]M\./u,
    );
    expect(page.controls).toEqual(['Close anyway', 'Try again']);
  });

  test('a code that expired', async () => {
    const page = await open();
    await page.showCode();
    await clock.pass(300_000);
    expect(page.text()).toContain('This code expired. Nothing was paired.');
    expect(page.controls).toEqual(['Close', 'New code']);
  });

  test('a code that expired, and nobody says what became of it', async () => {
    const page = await open();
    await page.showCode();
    host.refuse('pairing.cancel', 500);
    await clock.pass(300_000);
    expect(page.text()).toContain(
      'This code expired. Check the list to see whether a Worker used it.',
    );
    expect(page.controls).toEqual(['Close', 'New code']);
  });

  test.each([
    ['confirmed', 'A Worker used your code. Waiting for the command to finish…', ['Close']],
    [
      'active',
      'Check that this matches the "Installation:" line printed after you pasted the code. Step 1 printed a different one.',
      ['Remove access', 'Done'],
    ],
    [
      'expired',
      "A Worker used your code but didn't finish. Create a new code and run the pair command again.",
      ['Close', 'New code'],
    ],
    ['revoked', "That Worker's access was removed.", ['Close']],
  ] as const)('a used code whose row is %s', async (state, words, controls) => {
    const page = await open();
    await page.showCode();
    host.workers = [enrolled({ state })];
    host.on('pairing.get', used(FIRST));
    await clock.pass(2_000);
    expect(page.text()).toContain(words);
    expect(page.controls).toEqual([...controls]);
    if (state === 'active') {
      expect(page.text()).toContain('Worker paired');
      expect(page.text()).toContain(FIRST);
      expect(page.text()).toContain(
        "If it doesn't match, something else used your code. Remove its access.",
      );
    }
  });

  test('a used code that names no installation', async () => {
    const page = await open();
    await page.showCode();
    host.on('pairing.get', used());
    await clock.pass(2_000);
    // The whole of what it says, not the start of it.
    expect(page.text(page.dialog!.querySelector<HTMLElement>('[role="status"]'))).toBe(CHECK_LIST);
    expect(page.controls).toEqual(['Close']);
  });
});

describe('AC5: "Paired" is only what `get` named', () => {
  test('two codes from two tabs each show their own installation', async () => {
    const page = await open();
    await page.showCode();
    // Another tab's code paired a Worker of the same name first.
    host.workers = [enrolled({ installationId: SECOND })];
    await clock.pass(30_000);
    expect(page.text()).toContain('Waiting for a Worker to use the code…');
    host.workers = [enrolled({ installationId: SECOND }), enrolled()];
    host.on('pairing.get', used(FIRST));
    await clock.pass(2_000);
    expect(page.text()).toContain('Worker paired');
    expect(page.text()).toContain(FIRST);
    expect(page.text()).not.toContain(SECOND);
  });

  test('a `list` asked for before the answer does not count', async () => {
    const page = await open();
    await page.showCode();
    await clock.pass(29_000);
    const early = Promise.withResolvers<unknown>();
    host.on('list', () => early.promise);
    // The page's own read falls due, and two seconds later `get` says that the code was used.
    await clock.pass(1_000);
    expect(host.count('list')).toBe(3);
    const answer = Promise.withResolvers<unknown>();
    host.on('list', () => answer.promise);
    host.on('pairing.get', used(FIRST));
    await clock.pass(2_000);
    early.resolve({ workers: [enrolled()] });
    await settle();
    // It arrived: its row is on the page. The dialog waits for its own read all the same.
    expect(page.section.querySelector(`[data-worker="${FIRST}"]`)).not.toBeNull();
    expect(page.text()).toContain('A Worker used your code. Waiting for the command to finish…');
    expect(host.count('list')).toBe(4);
    answer.resolve({ workers: [enrolled()] });
    await settle();
    expect(page.text()).toContain('Worker paired');
  });
});

describe('AC6: when the host is asked', () => {
  test('`get` every two seconds, only while a code waits', async () => {
    const page = await open();
    await page.showCode();
    expect(host.count('pairing.get')).toBe(0);
    await clock.pass(1_999);
    expect(host.count('pairing.get')).toBe(0);
    await clock.pass(1);
    expect(host.count('pairing.get')).toBe(1);
    await clock.pass(6_000);
    expect(host.count('pairing.get')).toBe(4);
    await page.press('Cancel code');
    await page.closed();
    await clock.pass(20_000);
    expect(host.count('pairing.get')).toBe(4);
  });

  test('no `get` for a code that is out of time when it arrives', async () => {
    const page = await open();
    host.on('pairing.create', () => ({
      code: CANARY,
      codeId: 'stale',
      expiresAt: clock.now(),
      scopeId: 'scope-1',
      origin: 'http://127.0.0.1:4500',
    }));
    host.ignore('pairing.cancel');
    await page.showCode();
    expect(page.text()).toContain('Checking whether the code was used…');
    expectNoTrace(page);
    await clock.pass(6_000);
    expect(host.count('pairing.get')).toBe(0);
  });

  test('`list` at once after `used`, then every two seconds until the row settles, through a failure', async () => {
    const page = await open();
    await page.showCode();
    host.on('pairing.get', used(FIRST));
    host.workers = [enrolled({ state: 'confirmed' })];
    const before = host.count('list');
    await clock.pass(2_000);
    expect(host.count('list')).toBe(before + 1);
    host.refuse('list', 500);
    await clock.pass(2_000);
    expect(host.count('list')).toBe(before + 2);
    expect(page.text()).toContain(CHECK_LIST);
    host.usual('list');
    host.workers = [enrolled()];
    await clock.pass(2_000);
    expect(page.text()).toContain('Worker paired');
    expect(host.count('list')).toBe(before + 3);
    await clock.pass(29_000);
    expect(host.count('list')).toBe(before + 3);
    expect(host.count('pairing.get')).toBe(1);
  });

  test('stops the quick reads when the dialog closes', async () => {
    const page = await open();
    await page.showCode();
    host.on('pairing.get', used(FIRST));
    host.workers = [enrolled({ state: 'confirmed' })];
    await clock.pass(2_000);
    await page.press('Close');
    await page.closed();
    const before = host.count('list');
    await clock.pass(20_000);
    expect(host.count('list')).toBe(before);
  });

  test('`list` every 30 seconds while the page is there, and never after', async () => {
    const page = await open();
    expect(host.count('list')).toBe(1);
    await clock.pass(29_999);
    expect(host.count('list')).toBe(1);
    await clock.pass(1);
    expect(host.count('list')).toBe(2);
    page.view.unmount();
    await clock.pass(120_000);
    expect(host.count('list')).toBe(2);
  });

  test('`list` after each of its own writes', async () => {
    const page = await open([enrolled()]);
    await page.showCode();
    expect(host.count('list')).toBe(2);
    await page.press('Cancel code');
    await page.closed();
    expect(host.count('list')).toBe(3);
    await page.openRemoval(FIRST);
    await page.confirmRemoval(FIRST);
    // One before the removal, to compare, and one after it.
    expect(host.count('list')).toBe(5);
  });

  test('an unanswered `cancel` is given up after ten seconds', async () => {
    const page = await open();
    await page.showCode();
    host.ignore('pairing.cancel');
    await page.press('Cancel code');
    await clock.pass(9_999);
    expect(page.text()).toContain('Cancelling the code…');
    await clock.pass(1);
    expect(page.text()).toContain("Couldn't cancel the code.");
    expect(host.count('pairing.get')).toBe(0);
  });

  test('one `get` follows a `cancel` that answers `code-used`', async () => {
    const page = await open();
    await page.showCode();
    host.refuse('pairing.cancel', 409, 'code-used');
    host.on('pairing.get', used(FIRST));
    host.workers = [enrolled()];
    await page.press('Cancel code');
    expect(page.text()).toContain('Worker paired');
    expect(host.count('pairing.get')).toBe(1);
  });

  test('when that `get` fails, or is not answered, the list is all there is to check', async () => {
    const page = await open();
    await page.showCode();
    host.refuse('pairing.cancel', 409, 'code-used');
    host.ignore('pairing.get');
    await page.press('Cancel code');
    await clock.pass(9_999);
    expect(page.text()).toContain('Cancelling the code…');
    await clock.pass(1);
    expect(page.text()).toContain(CHECK_LIST);
    expect(page.controls).toEqual(['Close']);
    await clock.pass(10_000);
    expect(host.count('pairing.get')).toBe(1);
  });

  test('a `get` in flight when the code is cancelled changes nothing when it answers', async () => {
    const page = await open();
    await page.showCode();
    const late = Promise.withResolvers<unknown>();
    host.on('pairing.get', () => late.promise);
    await clock.pass(2_000);
    host.refuse('pairing.cancel', 500);
    await page.press('Cancel code');
    late.resolve({ state: 'used', installationId: FIRST });
    await settle();
    expect(page.text()).toContain("Couldn't cancel the code.");
  });

  test('nor does one that fails', async () => {
    const page = await open();
    await page.showCode();
    const late = Promise.withResolvers<unknown>();
    host.on('pairing.get', () => late.promise);
    await clock.pass(2_000);
    host.refuse('pairing.cancel', 500);
    await page.press('Cancel code');
    late.reject(new Fault(404));
    await settle();
    expect(page.text()).toContain("Couldn't cancel the code.");
  });

  test('a `get` that answers after the dialog closed starts no reads of the list', async () => {
    const page = await open();
    await page.showCode();
    const late = Promise.withResolvers<unknown>();
    host.on('pairing.get', () => late.promise);
    await clock.pass(2_000);
    await page.press('Cancel code');
    await page.closed();
    host.calls.length = 0;
    late.resolve({ state: 'used', installationId: FIRST });
    await clock.pass(6_000);
    expect(host.calls).toEqual([]);
  });

  test('a `cancel` for a new code that answers after `pagehide` creates none', async () => {
    const page = await open();
    await page.showCode();
    await clock.pass(250_000);
    const late = Promise.withResolvers<unknown>();
    host.on('pairing.cancel', () => late.promise);
    await page.press('New code');
    window.dispatchEvent(new window.Event('pagehide'));
    late.resolve({ cancelled: true });
    await settle();
    expect(host.count('pairing.cancel')).toBe(1);
    expect(host.count('pairing.create')).toBe(1);
  });

  test('the `get` after `code-used` that answers after `pagehide` starts no reads of the list', async () => {
    const page = await open();
    await page.showCode();
    host.refuse('pairing.cancel', 409, 'code-used');
    const late = Promise.withResolvers<unknown>();
    host.on('pairing.get', () => late.promise);
    await page.press('Cancel code');
    expect(host.count('pairing.get')).toBe(1);
    window.dispatchEvent(new window.Event('pagehide'));
    host.calls.length = 0;
    late.resolve({ state: 'used', installationId: FIRST });
    await clock.pass(6_000);
    expect(host.calls).toEqual([]);
  });

  test('`list` when the server is reachable again, and not when it is lost', async () => {
    const page = await open();
    await page.reach('lost');
    expect(host.count('list')).toBe(1);
    host.workers = [enrolled()];
    await page.reach('found');
    expect(host.count('list')).toBe(2);
    expect(page.section.querySelector(`[data-worker="${FIRST}"]`)).not.toBeNull();
  });
});

/** Where a secret could have been left. */
function expectNoTrace(page: Page): void {
  const fields = [...document.querySelectorAll('input, textarea')].map(
    (field) => (field as HTMLInputElement).value,
  );
  const places = {
    document: document.documentElement.outerHTML,
    fields: fields.join('\n'),
    ...elsewhere(page),
  };
  for (const [place, contents] of Object.entries(places)) {
    expect({ place, found: contents.includes('CANARY') }).toEqual({ place, found: false });
  }
}

/** Every place but the dialog that shows it, where a code must never be, even while it is shown. */
function elsewhere(page: Page): Record<string, string> {
  return {
    address: location.href,
    history: JSON.stringify(history.state) ?? '',
    local: JSON.stringify(Object.entries(localStorage)),
    session: JSON.stringify(Object.entries(sessionStorage)),
    queries: JSON.stringify(
      page.queryClient
        .getQueryCache()
        .getAll()
        .map((query) => [query.queryKey, query.state.data, String(query.state.error)]),
    ),
    mutations: JSON.stringify(
      page.queryClient
        .getMutationCache()
        .getAll()
        .map((mutation) => [mutation.state.variables, mutation.state.data]),
    ),
    announced: [
      ...document.querySelectorAll('[role="status"], [role="alert"], [aria-live], .cinder-toast'),
    ]
      .map((region) => region.textContent)
      .join('\n'),
    console: JSON.stringify(consoles.flatMap((spy) => spy.mock.calls.map(String))),
  };
}

describe('AC7: what each event does with the code', () => {
  /** A dialog with a code in it, and nothing asked of the host since. */
  async function waiting(): Promise<Page> {
    const page = await open();
    await page.showCode();
    host.calls.length = 0;
    return page;
  }

  test.each([
    ['"Cancel code"', (page: Page) => page.press('Cancel code')],
    ['Escape', (page: Page) => page.escape()],
    ['the close button', (page: Page) => page.pressCorner()],
  ])('%s drops it at the press and cancels it', async (_name, press) => {
    const page = await waiting();
    const answer = Promise.withResolvers<unknown>();
    host.on('pairing.cancel', () => answer.promise);
    await press(page);
    expectNoTrace(page);
    expect(page.text()).toContain('Cancelling the code…');
    answer.resolve({ cancelled: true });
    await page.closed();
    expect(host.changes).toEqual(['pairing.cancel']);
    expect(host.calls[0]?.params).toEqual({ codeId: 'code-1' });
  });

  test.each([
    [404, undefined],
    [409, 'code-expired'],
  ])('a `cancel` that answers %d %s closes the dialog', async (status, reason) => {
    const page = await waiting();
    host.refuse('pairing.cancel', status, reason);
    await page.press('Cancel code');
    await page.closed();
    expect(host.changes).toEqual(['pairing.cancel']);
  });

  test.each([
    ['Escape', (page: Page) => page.escape()],
    ['the close button', (page: Page) => page.pressCorner()],
    ['"Close anyway"', (page: Page) => page.press('Close anyway')],
  ])('%s after a failed cancel only closes', async (_name, press) => {
    const page = await waiting();
    host.refuse('pairing.cancel', 500);
    await page.press('Cancel code');
    expectNoTrace(page);
    await press(page);
    await page.closed();
    expect(host.changes).toEqual(['pairing.cancel']);
  });

  test('Escape after an expiry nobody answered only closes', async () => {
    const page = await waiting();
    host.refuse('pairing.cancel', 500);
    await clock.pass(300_000);
    const cancels = host.count('pairing.cancel');
    await page.escape();
    await page.closed();
    expect(host.count('pairing.cancel')).toBe(cancels);
  });

  test('a press on the backdrop keeps it', async () => {
    const page = await waiting();
    const dialog = page.dialog!;
    dialog.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    await fireEvent.click(dialog);
    await settle();
    expect(page.text()).toContain(CANARY);
    expect(host.changes).toEqual([]);
  });

  test('leaving the page drops and cancels it', async () => {
    const page = await waiting();
    page.view.unmount();
    await settle();
    expectNoTrace(page);
    expect(host.changes).toEqual(['pairing.cancel']);
  });

  test('`pagehide` drops it, tells the host nothing, and is closed on return', async () => {
    const page = await waiting();
    window.dispatchEvent(new window.Event('pagehide'));
    // Before anything else runs, because the page may be frozen here.
    expectNoTrace(page);
    expect(page.dialog).toBeNull();
    await settle();
    window.dispatchEvent(new window.Event('pageshow'));
    await settle();
    expect(page.dialog).toBeNull();
    expect(host.changes).toEqual([]);
  });

  test('expiry by the page clock cancels it', async () => {
    const page = await waiting();
    host.ignore('pairing.cancel');
    await clock.pass(300_000);
    expectNoTrace(page);
    expect(page.text()).toContain('Checking whether the code was used…');
    expect(host.count('pairing.cancel')).toBe(1);
  });

  test('`get` saying `expired` cancels it, and `code-used` then moves on', async () => {
    const page = await waiting();
    host.refuse('pairing.cancel', 409, 'code-used');
    host.workers = [enrolled()];
    let reads = 0;
    host.on('pairing.get', () => {
      reads += 1;
      return reads === 1 ? { state: 'expired' } : { state: 'used', installationId: FIRST };
    });
    await clock.pass(2_000);
    expectNoTrace(page);
    expect(page.text()).toContain('Worker paired');
    expect(host.changes).toEqual(['pairing.get', 'pairing.cancel', 'pairing.get']);
  });

  test.each([
    [404, undefined],
    [409, 'code-expired'],
  ])('an expiry `cancel` that answers %d %s was answered', async (status, reason) => {
    const page = await waiting();
    host.refuse('pairing.cancel', status, reason);
    host.on('pairing.get', () => ({ state: 'expired' }));
    await clock.pass(2_000);
    expect(page.text()).toContain('This code expired. Nothing was paired.');
  });

  test.each([
    ['used', used(FIRST)],
    [
      'NotFound',
      () => {
        throw new Fault(404);
      },
    ],
    [
      'Forbidden',
      () => {
        throw new Fault(403);
      },
    ],
  ])('`get` answering %s drops it and changes nothing', async (_name, answer) => {
    const page = await waiting();
    host.on('pairing.get', answer);
    await clock.pass(2_000);
    expectNoTrace(page);
    expect(host.changes).toEqual(['pairing.get']);
  });

  test.each([
    ['cancelled', () => ({ cancelled: true })],
    [
      'NotFound',
      () => {
        throw new Fault(404);
      },
    ],
    [
      'code-expired',
      () => {
        throw new Fault(409, 'code-expired');
      },
    ],
  ])(
    '"New code" while it is shown: `cancel` answering %s, then `create`',
    async (_name, answer) => {
      const page = await waiting();
      await clock.pass(240_000);
      host.calls.length = 0;
      const gate = Promise.withResolvers<void>();
      host.on('pairing.cancel', async () => {
        await gate.promise;
        return answer();
      });
      await page.press('New code');
      expectNoTrace(page);
      expect(host.changes).toEqual(['pairing.cancel']);
      gate.resolve();
      await settle();
      expect(host.changes).toEqual(['pairing.cancel', 'pairing.create']);
      expect(host.calls.findLast((call) => call.operation === 'pairing.create')?.params).toEqual({
        label: 'Studio laptop',
      });
      expect(page.text()).toContain(`${CANARY}-2`);
    },
  );

  test('"New code" while it is shown: a `cancel` that fails creates nothing until "Try again"', async () => {
    const page = await waiting();
    await clock.pass(240_000);
    host.calls.length = 0;
    host.refuse('pairing.cancel', 500);
    await page.press('New code');
    expect(page.text()).toContain("Couldn't cancel the code.");
    expect(host.changes).toEqual(['pairing.cancel']);
    host.usual('pairing.cancel');
    await page.press('Try again');
    expect(host.changes).toEqual(['pairing.cancel', 'pairing.cancel', 'pairing.create']);
    expect(page.text()).toContain(`${CANARY}-2`);
  });

  test('"Try again" after a failed cancel only cancels', async () => {
    const page = await waiting();
    host.refuse('pairing.cancel', 500);
    await page.press('Cancel code');
    host.usual('pairing.cancel');
    await page.press('Try again');
    await page.closed();
    expect(host.changes).toEqual(['pairing.cancel', 'pairing.cancel']);
  });

  test('a code whose cancel failed is cancelled again when it expires', async () => {
    const page = await waiting();
    host.refuse('pairing.cancel', 500);
    await page.press('Cancel code');
    host.usual('pairing.cancel');
    await clock.pass(300_000);
    expect(page.text()).toContain('This code expired. Nothing was paired.');
    expect(host.changes).toEqual(['pairing.cancel', 'pairing.cancel']);
  });

  test('"New code" after an expiry nobody answered cancels first, and stays there without an answer', async () => {
    const page = await waiting();
    host.refuse('pairing.cancel', 500);
    host.on('pairing.get', () => ({ state: 'expired' }));
    await clock.pass(2_000);
    host.calls.length = 0;
    await page.press('New code');
    expect(host.changes).toEqual(['pairing.cancel']);
    expect(page.text()).toContain('Check the list to see whether a Worker used it.');
    host.usual('pairing.cancel');
    host.usual('pairing.get');
    await page.press('New code');
    expect(host.changes).toEqual(['pairing.cancel', 'pairing.cancel', 'pairing.create']);
  });

  test('"New code" from any other state only creates', async () => {
    const page = await waiting();
    host.refuse('pairing.get', 404);
    await clock.pass(2_000);
    host.usual('pairing.get');
    host.calls.length = 0;
    await page.press('New code');
    expect(host.changes).toEqual(['pairing.create']);
    expect(page.text()).toContain(`${CANARY}-2`);
  });

  test('a `create` that answers after the dialog closed is cancelled and never shown', async () => {
    const page = await open();
    const answer = Promise.withResolvers<unknown>();
    host.on('pairing.create', () => answer.promise);
    await page.showCode();
    await page.press('Cancel');
    await page.closed();
    answer.resolve({
      code: CANARY,
      codeId: 'late',
      expiresAt: clock.now() + 300_000,
      scopeId: 'scope-1',
      origin: 'http://127.0.0.1:4500',
    });
    await settle();
    expectNoTrace(page);
    expect(host.changes).toEqual(['pairing.create', 'pairing.cancel']);
    expect(host.calls.find((call) => call.operation === 'pairing.cancel')?.params).toEqual({
      codeId: 'late',
    });
  });
});

describe('AC8: the code leaves no trace', () => {
  test('while it is shown it is in the dialog alone', async () => {
    const page = await open();
    await page.showCode();
    for (const [place, contents] of Object.entries(elsewhere(page))) {
      expect({ place, found: contents.includes('CANARY') }).toEqual({ place, found: false });
    }
  });

  test('after pairing', async () => {
    const page = await open();
    await page.showCode();
    host.workers = [enrolled()];
    host.on('pairing.get', used(FIRST));
    await clock.pass(2_000);
    expectNoTrace(page);
    await page.press('Done');
    await page.closed();
    expectNoTrace(page);
  });

  test('after an expiry', async () => {
    const page = await open();
    await page.showCode();
    await clock.pass(300_000);
    expectNoTrace(page);
  });
});

describe('AC9: removing access', () => {
  const pair = [enrolled(), enrolled({ installationId: SECOND })];

  test('asks for the first eight characters', async () => {
    const page = await open(pair);
    await page.openRemoval(FIRST);
    const said = page.text();
    for (const words of [
      'Remove access for Studio laptop?',
      'It loses access now. To use it again, pair it with a new code.',
      `Installation ${FIRST}`,
      'Type aaaaaaaa to confirm',
    ]) {
      expect(said).toContain(words);
    }
    expect(page.controls).toEqual(['Cancel', 'Remove access']);
    const button = within(page.dialog!).getByRole<HTMLButtonElement>('button', {
      name: 'Remove access',
    });
    expect(button.disabled).toBe(true);
    expect(button.querySelector('svg')).not.toBeNull();
    const field = within(page.dialog!).getByLabelText('Type aaaaaaaa to confirm');
    await fireEvent.input(field, { target: { value: 'bbbbbbbb' } });
    expect(button.disabled).toBe(true);
    await fireEvent.input(field, { target: { value: 'aaaaaaaa' } });
    expect(button.disabled).toBe(false);
  });

  test.each([
    ['as listed', false],
    ['after the rows changed places', true],
  ])('of two with one name removes the one that was asked for, %s', async (_name, reorder) => {
    const page = await open(pair);
    await page.openRemoval(SECOND);
    if (reorder) {
      host.workers = [
        enrolled({ installationId: 'cccccccc-3333-4333-8333-333333333333', label: 'Another' }),
        enrolled({ installationId: SECOND }),
        enrolled({ state: 'expired' }),
      ];
      await clock.pass(30_000);
    }
    await page.confirmRemoval(SECOND);
    await page.closed();
    expect(host.changes).toEqual(['revoke']);
    expect(host.calls.find((call) => call.operation === 'revoke')?.params).toEqual({
      installationId: SECOND,
    });
    expect(page.text(page.section)).toContain(REMOVED);
    const row = page.section.querySelector<HTMLElement>(`[data-worker="${SECOND}"]`)!;
    expect(page.text(row)).toContain('Access removed');
  });

  const changed =
    'Studio laptop changed since you opened this, so nothing was removed. Check it and try again.';
  test.each([
    ['already removed', [enrolled({ state: 'revoked' })], 'Access was already removed.'],
    ['another generation', [enrolled({ generation: 2 })], changed],
    ['another state', [enrolled({ state: 'expired' })], changed],
    ['another name', [enrolled({ label: 'Kitchen' })], changed],
    ['no longer listed', [], 'Interborough no longer lists this Worker.'],
    ['not readable', undefined, "Couldn't check this Worker, so nothing was removed."],
  ])('a Worker that is %s is left alone', async (_name, fresh, words) => {
    const page = await open([enrolled()]);
    await page.openRemoval(FIRST);
    if (fresh === undefined) host.refuse('list', 500);
    else host.workers = fresh;
    await page.confirmRemoval(FIRST);
    await page.closed();
    expect(page.text(page.section)).toContain(words);
    expect(host.changes).toEqual([]);
  });

  test('stays open and busy until the host answers, and sends one `revoke`', async () => {
    const page = await open([enrolled()]);
    const answer = Promise.withResolvers<unknown>();
    host.on('revoke', () => answer.promise);
    await page.openRemoval(FIRST);
    await page.confirmRemoval(FIRST);
    await page.press('Removing access…');
    await page.escape();
    expect(page.text()).toContain('Remove access for Studio laptop?');
    answer.resolve({ revoked: true });
    await page.closed();
    expect(host.changes).toEqual(['revoke']);
  });

  test('a `revoke` that fails says the Worker may still have access', async () => {
    const page = await open([enrolled()]);
    host.refuse('revoke', 500);
    await page.openRemoval(FIRST);
    const before = host.count('list');
    await page.confirmRemoval(FIRST);
    await page.closed();
    expect(page.text(page.section)).toContain("Couldn't remove access. It may still have access.");
    expect(host.count('list')).toBe(before + 2);
  });

  test('a `revoke` whose answer was lost is found out by the next read', async () => {
    const page = await open([enrolled()]);
    host.on('revoke', () => {
      host.workers = [enrolled({ state: 'revoked' })];
      throw new Fault(500);
    });
    await page.openRemoval(FIRST);
    await page.confirmRemoval(FIRST);
    await page.closed();
    expect(page.text(page.section)).toContain(REMOVED);
  });

  test('from the pairing dialog, that one closes first', async () => {
    const page = await open();
    await page.showCode();
    host.workers = [enrolled()];
    host.on('pairing.get', used(FIRST));
    await clock.pass(2_000);
    await page.press('Remove access');
    expect(page.text()).toContain('Remove access for Studio laptop?');
    expect(page.text()).toContain(`Installation ${FIRST}`);
  });

  test('the text above the list can be dismissed', async () => {
    const page = await open([enrolled()]);
    await page.openRemoval(FIRST);
    await page.confirmRemoval(FIRST);
    await page.closed();
    await page.press(/dismiss/i, page.section);
    expect(page.text(page.section)).not.toContain('press Enter if it asks');
  });
});

describe('AC10: late answers and another person', () => {
  function expectRemoved(page: Page): void {
    const row = page.section.querySelector<HTMLElement>(`[data-worker="${FIRST}"]`);
    expect(page.text(row)).toContain('Access removed');
    expect(row!.querySelector('button')).toBeNull();
  }

  test('a `list` asked for before the removal never brings its Worker back', async () => {
    const page = await open([enrolled()]);
    const late = Promise.withResolvers<unknown>();
    host.on('list', () => late.promise);
    // The page's own read, which the reads of the removal then overtake.
    await clock.pass(30_000);
    expect(host.count('list')).toBe(2);
    host.usual('list');
    await page.openRemoval(FIRST);
    await page.confirmRemoval(FIRST);
    await page.closed();
    expect(host.count('list')).toBe(4);
    expectRemoved(page);
    late.resolve({ workers: [enrolled()] });
    await settle();
    expectRemoved(page);
  });

  test('nor does one asked for while the `revoke` was on its way', async () => {
    const page = await open([enrolled()]);
    const removed = Promise.withResolvers<unknown>();
    host.on('revoke', () => removed.promise);
    await page.openRemoval(FIRST);
    await page.confirmRemoval(FIRST);
    expect(host.count('list')).toBe(2);
    const late = Promise.withResolvers<unknown>();
    host.on('list', () => late.promise);
    await page.reach('lost');
    await page.reach('found');
    expect(host.count('list')).toBe(3);
    // The read after the removal is not answered, so nothing newer is drawn before the late one.
    host.ignore('list');
    removed.resolve({ revoked: true });
    await page.closed();
    expect(host.count('list')).toBe(4);
    expectRemoved(page);
    late.resolve({ workers: [enrolled()] });
    await settle();
    expectRemoved(page);
  });

  test('a page left while the removal reads the list again removes nothing', async () => {
    const page = await open([enrolled()]);
    await page.openRemoval(FIRST);
    const late = Promise.withResolvers<unknown>();
    host.on('list', () => late.promise);
    await page.confirmRemoval(FIRST);
    expect(host.count('list')).toBe(2);
    page.view.unmount();
    late.resolve({ workers: [enrolled()] });
    await settle();
    expect(host.changes).toEqual([]);
  });

  test('another person starts over: no rows, no dialog, no code, then a new read', async () => {
    routeHappyPaths(fleet);
    host.workers = [enrolled()];
    const page = new Page(clock, WorkersRoute);
    await settle();
    await page.showCode();
    expect(page.text()).toContain(CANARY);
    host.calls.length = 0;
    const next = Promise.withResolvers<unknown>();
    host.on('list', () => next.promise);
    page.store.setPrincipal({
      subject: 'someone-else',
      scopes: [...page.store.principal!.scopes],
      unauthenticatedAccess: null,
    });
    await settle();
    expect(page.dialog).toBeNull();
    expectNoTrace(page);
    expect(page.section.querySelector('[data-worker]')).toBeNull();
    expect(host.changes).toEqual(['pairing.cancel']);
    expect(host.count('list')).toBe(1);
    next.resolve({ workers: [enrolled({ installationId: SECOND, label: 'Theirs' })] });
    await settle();
    expect(page.text(page.section)).toContain('Theirs');
  });
});

describe('AC13: the Weft workers', () => {
  test('hold no paired Worker, whatever its name', async () => {
    routeHappyPaths(fleet, { workers: [worker({ id: 'wkr_1' })] });
    host.workers = [enrolled({ label: 'wkr_1' })];
    const page = new Page(clock, WorkersRoute);
    await settle();
    const summary = page.view.getByTestId('workers-summary');
    expect(page.text(summary)).toStartWith('1 of 1 connected');
    expect(page.section.contains(summary)).toBe(false);
  });

  test('with none but one paired, the empty state offers one secondary button', async () => {
    routeHappyPaths(fleet, noFleet);
    host.workers = [enrolled()];
    const page = new Page(clock, WorkersRoute);
    await settle();
    const empty = emptyState(page);
    expectWhole(empty, 'No other workers connected');
    // The section below says when a paired Worker gets work, and only that section (COR-3670).
    expectWhole(empty, 'Work runs inside Interborough or on a paired Worker.');
    expect(page.text(document.body)).not.toContain('No workers connected');
    expect(page.text(empty)).not.toContain('You can also pair one');
    expect(secondaryButtons(page, empty)).toEqual([
      expect.stringContaining('How to connect a worker'),
    ]);
    expect(empty.querySelector('[data-list-empty]')).toBeNull();
    expectWhole(
      page.section,
      "Programs you paired on Interborough's computer. One gets work only from an agent whose file names it.",
    );
  });
});

const noFleet = { workers: [], deployments: [], queues: [] };
const emptyState = (page: Page): HTMLElement => page.view.getByTestId('workers-state');
/** One element within `root` says exactly `words`, and nothing beside them. */
function expectWhole(root: HTMLElement, words: string): void {
  expect(within(root).getAllByText(words)).toHaveLength(1);
}
const noSection = (page: Page): boolean =>
  page.view.queryByRole('region', { name: 'Paired Workers' }) === null;

/** What the buttons in `root` say, all of which have to be secondary. */
function secondaryButtons(page: Page, root: HTMLElement): string[] {
  const buttons = [...root.querySelectorAll<HTMLElement>('.cinder-button')];
  for (const button of buttons) {
    expect(button.classList.contains('button-variant-secondary')).toBe(true);
  }
  return buttons.map((button) => page.text(button));
}

describe('a page with no Workers at all', () => {
  test('is one empty state with both ways to get one', async () => {
    routeHappyPaths(fleet, noFleet);
    const page = new Page(clock, WorkersRoute);
    await settle();
    expect(noSection(page)).toBe(true);
    const empty = emptyState(page);
    expect(empty.dataset['state']).toBe('empty');
    expectWhole(
      empty,
      "Work runs inside Interborough. Connect a worker to run it elsewhere. You can also pair one on Interborough's computer and name it in an agent's file.",
    );
    expect(secondaryButtons(page, empty)).toEqual([
      expect.stringContaining('How to connect a worker'),
      'Pair a Worker',
    ]);
    expect(empty.querySelector('[data-list-empty="workers"]')).not.toBeNull();
  });

  test('without `settings:write` it offers no pairing', async () => {
    host.scopes = [];
    routeHappyPaths(fleet, noFleet);
    const page = new Page(clock, WorkersRoute);
    await settle();
    expect(page.text(emptyState(page))).toContain('You can also pair one');
    expect(secondaryButtons(page, emptyState(page))).toEqual([
      expect.stringContaining('How to connect a worker'),
    ]);
  });

  test('is loading until both lists have answered, whichever is first', async () => {
    routeHappyPaths(fleet, noFleet);
    const answer = Promise.withResolvers<unknown>();
    host.on('list', () => answer.promise);
    const page = new Page(clock, WorkersRoute);
    await settle();
    expect(emptyState(page).dataset['state']).toBe('loading');
    expect(noSection(page)).toBe(true);
    answer.resolve({ workers: [] });
    await settle();
    expect(emptyState(page).dataset['state']).toBe('empty');
    expect(noSection(page)).toBe(true);
  });

  test('while the Weft reads are awaited, an empty paired list says nothing yet', async () => {
    for (const method of ['weft.workers.list', 'weft.task.queues.list', 'weft.tasks.diagnostics']) {
      fleet.deferJsonRpcMethod(method);
    }
    const page = new Page(clock, WorkersRoute);
    await settle();
    expect(emptyState(page).dataset['state']).toBe('loading');
    expect(noSection(page)).toBe(true);
  });

  test('a paired list that fails keeps the two parts, until it answers', async () => {
    routeHappyPaths(fleet, noFleet);
    host.refuse('list', 500);
    const page = new Page(clock, WorkersRoute);
    await settle();
    expect(page.view.getAllByRole('heading', { name: 'No other workers connected' })).toHaveLength(
      1,
    );
    expect(page.text(document.body)).not.toContain('No workers connected');
    expect(emptyState(page).querySelector('[data-list-empty]')).toBeNull();
    expect(page.text(page.section)).toContain("Couldn't load paired Workers.");
    host.usual('list');
    const again = within(page.section).getByRole('button', { name: 'Try again' });
    again.focus();
    await page.press('Try again', page.section);
    expect(noSection(page)).toBe(true);
    expect(secondaryButtons(page, emptyState(page))).toHaveLength(2);
    expect(document.activeElement).toBe(
      page.view.getByRole('heading', { name: 'No workers connected' }),
    );
  });

  test('not an administrator: the two parts', async () => {
    routeHappyPaths(fleet, noFleet);
    host.refuse('list', 403);
    const page = new Page(clock, WorkersRoute);
    await settle();
    expect(emptyState(page).dataset['state']).toBe('empty');
    expect(page.text(page.section)).toContain(
      'Only a workspace administrator can see or pair Workers.',
    );
  });

  test('the first Worker is paired over the change of layout, and focus goes to the heading', async () => {
    const page = new Page(clock, undefined, 'empty');
    await settle();
    const opener = within(emptyState(page)).getByRole('button', { name: 'Pair a Worker' });
    opener.focus();
    await page.press('Pair a Worker', emptyState(page));
    const dialog = page.dialog;
    await fireEvent.input(within(dialog!).getByLabelText('Name'), {
      target: { value: 'Studio laptop' },
    });
    await page.press('Create code');
    expect(noSection(page)).toBe(true);
    host.workers = [enrolled({ state: 'confirmed' })];
    host.on('pairing.get', used(FIRST));
    await clock.pass(2_000);
    // The row is behind the dialog, which is the same one and still waiting.
    expect(page.section.querySelectorAll('[data-worker]')).toHaveLength(1);
    expect(page.dialog).toBe(dialog);
    expect(page.text()).toContain('A Worker used your code. Waiting for the command to finish…');
    host.workers = [enrolled()];
    await clock.pass(2_000);
    expect(page.dialog).toBe(dialog);
    expect(page.text()).toContain('Worker paired');
    expect(page.text()).toContain(FIRST);
    await page.press('Done');
    await page.closed();
    expect(document.activeElement).toBe(
      within(page.section).getByRole('heading', { name: 'Paired Workers' }),
    );
  });

  test('a dialog that is cancelled gives focus back to the button in the state', async () => {
    const page = new Page(clock, undefined, 'empty');
    await settle();
    const opener = within(emptyState(page)).getByRole('button', { name: 'Pair a Worker' });
    opener.focus();
    await page.press('Pair a Worker', emptyState(page));
    await page.press('Cancel');
    await page.closed();
    expect(document.activeElement).toBe(opener);
  });

  test('the last Worker going while a notice is up keeps the notice', async () => {
    host.workers = [enrolled()];
    const page = new Page(clock, undefined, 'empty');
    await settle();
    await page.openRemoval(FIRST);
    host.workers = [];
    await page.confirmRemoval(FIRST);
    await page.closed();
    expect(page.text(page.section)).toContain('Interborough no longer lists this Worker.');
    await page.press(/dismiss|close/i, page.section);
    expect(noSection(page)).toBe(true);
    expect(emptyState(page).dataset['state']).toBe('empty');
  });
});

describe('AC14: where focus goes', () => {
  test('back to the button that opened the dialog', async () => {
    const page = await open([enrolled()]);
    const opener = within(page.section).getByRole('button', { name: 'Pair a Worker' });
    opener.focus();
    await page.press('Pair a Worker', page.section);
    expect(page.dialog!.contains(document.activeElement)).toBe(true);
    await page.press('Cancel');
    await page.closed();
    expect(document.activeElement).toBe(opener);
  });

  test('to the heading of the section when that button is gone', async () => {
    const page = await open([enrolled()]);
    await page.openRemoval(FIRST);
    await page.confirmRemoval(FIRST);
    await page.closed();
    expect(document.activeElement).toBe(
      within(page.section).getByRole('heading', { name: 'Paired Workers' }),
    );
  });
});
