/**
 * The Access tab (COR-1853, redrawn by COR-2020: board PageAgent, rows 38l to 40c; board
 * ResponsiveAndDark, rows 07a and 07b): the tools an agent may call in groups by source, when each
 * asks first, the skills it may activate (COR-1975, sweep S65), the plugin guardrails and the spend
 * limit per chat. Each change saves at once as its own write, which sends the whole definition,
 * because an update that leaves out `tools` removes them, and names the hash the tab holds.
 */
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { tick } from 'svelte';

import { ConnectionMonitor } from '~/src/application/connection.svelte.ts';
import { AGENT_EDITOR_COPY, AGENT_PAGE_COPY } from '~/src/application/copy/agents.ts';
import type { AgentDefinitionInput, ToolApproval } from '~/src/lib/agent-definitions.ts';
import type { Skill } from '~/src/lib/bureau-skills.ts';
import {
  catalogFixture,
  faults,
  readyAgent,
  StubFault,
} from '~/src/lib/bureau-stub.test-support.ts';
import { installFetchImplementation } from '~/src/lib/live-source/fetch.test-support.ts';
import QueryPage from '~/src/lib/query-page.test-harness.svelte';
import { createQueryClient, queryKeys } from '~/src/lib/query.ts';
import { AGENT, bureau, landAt } from '~/src/lib/route-component.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import { LIMIT_BOUNDS } from '~/src/routes/agent-editor/agent-editor-state.svelte.ts';
import {
  AgentAccessState,
  groupAccessRows,
  matchesAccessRow,
  RETIRED_GROUP,
  skillGrantLocked,
} from './agent-access-state.svelte.ts';
import AgentDetail from './agent-detail.svelte';

const copy = AGENT_PAGE_COPY.access;

let restore: (() => void) | undefined;
const monitors: ConnectionMonitor[] = [];
afterEach(() => {
  cleanup();
  restore?.();
  restore = undefined;
  for (const monitor of monitors.splice(0)) monitor.dispose();
});

const UPDATE = 'bureau.agents.definitions.update';
const updatesOf = (served: { calls: { method: string; params: Record<string, unknown> }[] }) =>
  served.calls.filter((call) => call.method === UPDATE);

const mount = (connection?: ConnectionMonitor, client = createQueryClient()) =>
  render(QueryPage, {
    props: { page: AgentDetail, client, ...(connection === undefined ? {} : { connection }) },
  } as never);

const FILE_AGENT = { ...AGENT, name: 'researcher', displayName: 'Researcher', kind: 'file' };

/** Three tools Bureau adds and one from a host server, as the board's sample has them. */
const TOOLS = [
  {
    name: 'lookup-order',
    description: 'Look an order up.',
    shortDescription: 'Looks an order up by its ID',
    tier: 'read-only' as const,
    defaultApproval: 'allow' as const,
    source: 'bureau' as const,
  },
  {
    name: 'issue-refund',
    description: 'Refund an order.',
    shortDescription: 'Refunds an order to the original card',
    tier: 'dangerous' as const,
    defaultApproval: 'ask' as const,
    source: 'bureau' as const,
  },
  {
    name: 'triage-refunds',
    description: 'Sort refund requests.',
    shortDescription: 'Sorts refund requests',
    tier: 'mutating' as const,
    defaultApproval: 'ask' as const,
    source: 'bureau' as const,
  },
  {
    name: 'github__list_issues',
    description: 'List the issues of a repository.',
    shortDescription: 'Lists issues',
    tier: null,
    defaultApproval: 'ask' as const,
    source: 'host' as const,
  },
];

const SKILLS = [
  {
    name: 'summarize',
    description: 'Summarizes a document.',
    source: { id: 'home', kind: 'user', location: '/skills/home', plugin: null },
    trust: 'trusted',
    trustReason: 'Listed in the configuration.',
    available: true,
    unavailableReason: null,
    allowedTools: [],
  },
  {
    name: 'deploy',
    description: 'Ships a build.',
    source: { id: 'workspace', kind: 'project', location: '/skills/workspace', plugin: null },
    trust: 'untrusted',
    trustReason: 'Not listed as trusted.',
    available: false,
    unavailableReason: 'source-untrusted',
    allowedTools: [],
  },
];

const GUARDRAILS = [
  {
    id: 'acme:pii-redaction',
    family: 'output',
    description: 'masks emails and card numbers in replies and tool inputs',
    configurable: false,
    configuration: null,
    source: 'plugin',
    plugin: 'acme',
  },
  // The same guardrail serves a second family; the tab lists it once.
  {
    id: 'acme:pii-redaction',
    family: 'input',
    description: 'masks emails and card numbers in replies and tool inputs',
    configurable: false,
    configuration: null,
    source: 'plugin',
    plugin: 'acme',
  },
  {
    id: 'acme:refund-cap',
    family: 'tools',
    description: 'blocks refunds over $100',
    configurable: false,
    configuration: null,
    source: 'plugin',
    plugin: 'acme',
  },
  // A memory guardrail guards the host's memory, and no agent file lists it.
  {
    id: 'acme:memory-scrub',
    family: 'memory',
    description: 'scrubs what is remembered',
    configurable: false,
    configuration: null,
    source: 'plugin',
    plugin: 'acme',
  },
];

type Answers = Parameters<typeof bureau>[0];

function detailWith(patch: Record<string, unknown> = {}) {
  const detail = readyAgent({ id: 'researcher' });
  if (detail.definition === null) throw new Error('expected a definition');
  return {
    ...detail,
    definition: { ...detail.definition, tools: ['lookup-order', 'issue-refund'], ...patch },
  };
}

function serve(extra: Answers = {}, detail = detailWith(), skills: unknown[] = SKILLS) {
  const served = bureau({
    'bureau.agents.list': () => ({ agents: [FILE_AGENT] }),
    'bureau.agents.definitions.get': () => detail,
    'bureau.agents.catalog': () => catalogFixture({ tools: TOOLS }),
    'bureau.agents.versions.list': () => ({
      versions: [
        {
          revision: 5,
          hash: 'hash-2',
          savedAt: '2026-11-02T16:44:00.000Z',
          savedBy: null,
          definition: null,
          changedKeys: ['approvals'],
        },
      ],
    }),
    'bureau.guardrails.list': () => ({ guardrails: GUARDRAILS }),
    'bureau.skills.list': () => ({ revision: 1, skills, sources: [], trustLocked: null }),
    'bureau.contexts.list': () => ({ contexts: [], nextOffset: null }),
    'bureau.memory.list': () => ({ memories: [], nextOffset: null }),
    ...extra,
  });
  restore = served.restore;
  return served;
}

/** The row of one tool, once the table has drawn it. */
async function rowOf(container: HTMLElement, tool: string): Promise<HTMLElement> {
  return waitFor(() => {
    const found = container.querySelector<HTMLElement>(`[data-tool="${tool}"]`);
    if (found === null) throw new Error(`waiting for ${tool}`);
    return found;
  });
}

function selectOf(row: HTMLElement): HTMLSelectElement {
  const found = row.querySelector<HTMLSelectElement>('select');
  if (found === null) throw new Error('the row has no Asks select');
  return found;
}

describe('the tab', () => {
  test('is the Access tab, in the address, after Instructions', async () => {
    landAt('/agents/researcher/access');
    serve();
    const { findByRole, findByTestId } = mount();

    // A tab carries its count after its name once it is known ("Access 2"), so the names are read
    // as the first word of each tab.
    const tab = await findByRole('tab', { name: /^Access/ });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    await findByTestId('agent-access');
    const tabs = [...document.querySelectorAll('[role="tab"]')].map(
      (tab) => tab.textContent.trim().split(/\s+/)[0],
    );
    expect(tabs).toEqual(['Chats', 'Instructions', 'Access', 'Hooks', 'Memory', 'Settings']);
  });

  test('says how many tools are allowed, once, and nothing about saving at rest (row 38l)', async () => {
    landAt('/agents/researcher/access');
    serve();
    const { container, findByTestId, queryByTestId } = mount();

    await rowOf(container, 'lookup-order');
    const awaited230 = await findByTestId('agent-access-count');
    expect(awaited230.textContent).toContain(copy.toolCount(2, 4));
    expect(queryByTestId('agent-access-saved')).toBeNull();
    expect(container.querySelector('.ib-access-row__saving')).toBeNull();
  });

  test('groups the tools by source, each header counting what it allows (row 38m)', async () => {
    landAt('/agents/researcher/access');
    serve();
    const { container } = mount();

    await rowOf(container, 'lookup-order');
    const headers = [...container.querySelectorAll<HTMLElement>('[data-group]')].map((header) =>
      header.getAttribute('data-group'),
    );
    expect(headers).toEqual(['bureau:', 'host:github', 'skills']);
    const builtIn = container.querySelector('[data-group="bureau:"]');
    expect(builtIn?.textContent).toContain('Built in');
    expect(builtIn?.textContent).toContain(copy.groupCount(2, 3));
    expect(container.querySelector('[data-group="host:github"]')?.textContent).toContain(
      copy.groupCount(0, 1),
    );
  });

  test('folds a group and opens it again', async () => {
    landAt('/agents/researcher/access');
    serve();
    const { container } = mount();

    await rowOf(container, 'lookup-order');
    const toggle = container.querySelector<HTMLButtonElement>('[data-group="bureau:"] button');
    if (toggle === null) throw new Error('expected the group’s toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await fireEvent.click(toggle);
    await waitFor(() =>
      expect(container.querySelector('[data-tool="lookup-order"]')?.outerHTML ?? null).toBeNull(),
    );
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await fireEvent.click(toggle);
    await rowOf(container, 'lookup-order');
  });

  test('shows each tool’s name, identifier, line, risk word and Asks at its default (rows 38n to 38p)', async () => {
    landAt('/agents/researcher/access');
    serve();
    const { container, getByRole } = mount();

    const lookup = await rowOf(container, 'lookup-order');
    const refund = await rowOf(container, 'issue-refund');
    const triage = await rowOf(container, 'triage-refunds');
    expect(lookup.textContent).toContain('Lookup order');
    expect(lookup.querySelector('code')?.textContent).toBe('lookup-order');
    expect(lookup.textContent).toContain('Looks an order up by its ID');
    expect(lookup.querySelector('[data-testid="agent-access-risk"]')?.textContent).toBe('Reads');
    expect(refund.querySelector('[data-testid="agent-access-risk"]')?.textContent).toBe(
      'Dangerous',
    );
    // Risk is said in words, never in a coloured pill (sweep S32).
    expect(lookup.querySelector('.cinder-badge')).toBeNull();

    expect(selectOf(lookup).value).toBe('never');
    expect(selectOf(refund).value).toBe('always');
    expect(selectOf(triage).value).toBe('on-changes');
    const options = [...selectOf(refund).options].map((option) => option.text.trim());
    expect(options).toEqual(['Never', 'On changes', 'Always (default)', 'Blocked']);

    expect(getByRole('checkbox', { name: 'Allow Lookup order' })).toHaveProperty('checked', true);
    expect(getByRole('checkbox', { name: 'Allow Triage refunds' })).toHaveProperty(
      'checked',
      false,
    );
    // Asks is disabled while a tool is off.
    expect(selectOf(triage).disabled).toBe(true);
    expect(selectOf(lookup).disabled).toBe(false);
  });

  test('says an unclassified tool still asks under Never', async () => {
    landAt('/agents/researcher/access');
    serve(
      {},
      detailWith({
        tools: ['github__list_issues'],
        approvals: { github__list_issues: 'never' },
      }),
    );
    const { container } = mount();

    const issues = await rowOf(container, 'github__list_issues');
    expect(issues.textContent).toContain(copy.neverUnclassifiedHint);
  });
});

describe('a change', () => {
  test('saves at once as the whole definition, over the hash of the file as read (row 39j)', async () => {
    landAt('/agents/researcher/access');
    const served = serve({ [UPDATE]: () => ({ id: 'researcher', hash: 'hash-2' }) });
    const { container } = mount();

    await fireEvent.change(selectOf(await rowOf(container, 'issue-refund')), {
      target: { value: 'blocked' },
    });

    await waitFor(() => expect(updatesOf(served)).toHaveLength(1));
    expect(updatesOf(served)[0]?.params).toMatchObject({
      id: 'researcher',
      expectedHash: 'hash-1',
      definition: {
        name: 'Researcher',
        model: 'anthropic/sonnet',
        tools: ['lookup-order', 'issue-refund'],
        approvals: { 'issue-refund': 'blocked' },
        instructions: 'You are a careful researcher.',
      },
    });
  });

  test('says which version it made beside the count (row 39h)', async () => {
    landAt('/agents/researcher/access');
    serve({ [UPDATE]: () => ({ id: 'researcher', hash: 'hash-2' }) });
    const { container, findByTestId } = mount();

    const refundsRow = await rowOf(container, 'triage-refunds');
    await fireEvent.click(refundsRow.querySelector('input[type="checkbox"]') as HTMLInputElement);

    const saved = await findByTestId('agent-access-saved');
    expect(saved.textContent).toContain(copy.saved(5));
    const awaited358 = await findByTestId('agent-access-count');
    expect(awaited358.textContent).toContain(copy.toolCount(3, 4));
  });

  test('moved off its default, drops the (default) mark, and is written (row 39i)', async () => {
    landAt('/agents/researcher/access');
    const served = serve(
      { [UPDATE]: () => ({ id: 'researcher', hash: 'hash-2' }) },
      detailWith({ tools: ['issue-refund', 'triage-refunds'] }),
    );
    const { container } = mount();

    const triage = await rowOf(container, 'triage-refunds');
    await fireEvent.change(selectOf(triage), { target: { value: 'always' } });

    await waitFor(() => expect(updatesOf(served)).toHaveLength(1));
    expect(updatesOf(served)[0]?.params['definition']).toMatchObject({
      approvals: { 'triage-refunds': 'always' },
    });
    const shown = selectOf(container.querySelector('[data-tool="triage-refunds"]') as HTMLElement);
    expect(shown.value).toBe('always');
    expect(shown.options[shown.selectedIndex]?.text.trim()).toBe('Always');
  });

  test('writes nothing for On changes on a tool whose default it is, which a file says by saying nothing', async () => {
    landAt('/agents/researcher/access');
    const served = serve(
      { [UPDATE]: () => ({ id: 'researcher', hash: 'hash-2' }) },
      detailWith({
        tools: ['issue-refund', 'triage-refunds'],
        approvals: { 'triage-refunds': 'blocked' },
      }),
    );
    const { container } = mount();

    await fireEvent.change(selectOf(await rowOf(container, 'triage-refunds')), {
      target: { value: 'on-changes' },
    });

    await waitFor(() => expect(updatesOf(served)).toHaveLength(1));
    expect(updatesOf(served)[0]?.params['definition']).toMatchObject({ approvals: null });
  });

  test('leaves the default effort and the step limit out of its write', async () => {
    landAt('/agents/researcher/access');
    const served = serve(
      { [UPDATE]: () => ({ id: 'researcher', hash: 'hash-2' }) },
      detailWith({ effort: 'high', limits: { steps: 9, cost: null, tools: { calls: 3 } } }),
    );
    const { container } = mount();

    await fireEvent.change(selectOf(await rowOf(container, 'lookup-order')), {
      target: { value: 'always' },
    });

    await waitFor(() => expect(updatesOf(served)).toHaveLength(1));
    const definition = updatesOf(served)[0]?.params['definition'] as Record<string, unknown>;
    // An update that omits `effort` keeps the file's; the editor owns the field.
    expect(definition).not.toHaveProperty('effort');
    expect(definition['limits']).toEqual({ cost: null });
  });

  test('drops a tool’s approval in the same write that withdraws the tool', async () => {
    landAt('/agents/researcher/access');
    const served = serve(
      { [UPDATE]: () => ({ id: 'researcher', hash: 'hash-2' }) },
      detailWith({ tools: ['lookup-order'], approvals: { 'lookup-order': 'always' } }),
    );
    const { findByRole } = mount();

    await fireEvent.click(await findByRole('checkbox', { name: 'Allow Lookup order' }));

    await waitFor(() => expect(updatesOf(served)).toHaveLength(1));
    expect(updatesOf(served)[0]?.params['definition']).toMatchObject({
      tools: [],
      approvals: null,
    });
  });

  test('that fails puts the row back and says so under it, with Try again (row 39k)', async () => {
    landAt('/agents/researcher/access');
    let fail = true;
    const served = serve({
      [UPDATE]: () => {
        if (fail) throw new StubFault('Internal', 500, 'The disk is full.');
        return { id: 'researcher', hash: 'hash-2' };
      },
    });
    const { container, findByRole } = mount();

    const refund = await rowOf(container, 'issue-refund');
    await fireEvent.change(selectOf(refund), { target: { value: 'never' } });

    const line = await waitFor(() => {
      const found = container.querySelector<HTMLElement>('[data-failed="issue-refund"]');
      if (found === null) throw new Error('waiting for the failure line');
      return found;
    });
    expect(line.textContent).toContain(copy.failed('Issue refund', 'Always'));
    await waitFor(() =>
      expect(
        selectOf(container.querySelector('[data-tool="issue-refund"]') as HTMLElement).value,
      ).toBe('always'),
    );

    fail = false;
    await fireEvent.click(await findByRole('button', { name: copy.retry }));
    await waitFor(() => expect(updatesOf(served)).toHaveLength(2));
    expect(updatesOf(served)[1]?.params['definition']).toMatchObject({
      approvals: { 'issue-refund': 'never' },
    });
    await waitFor(() =>
      expect(container.querySelector('[data-failed="issue-refund"]')?.outerHTML ?? null).toBeNull(),
    );
  });

  test('that the Bureau refuses says why at its row', async () => {
    landAt('/agents/researcher/access');
    serve({
      [UPDATE]: () => {
        throw new StubFault('Unprocessable', 422, 'The definition is not valid.');
      },
    });
    const { findByRole, findByText } = mount();

    await fireEvent.click(await findByRole('checkbox', { name: 'Allow Triage refunds' }));

    const reason = await findByText(/The definition is not valid\./);
    expect(reason.closest('[data-failed]')?.getAttribute('data-failed')).toBe('triage-refunds');
    expect(reason.textContent).toContain(copy.retry);
  });

  test('that is refused to the caller says they may not change the agent', async () => {
    landAt('/agents/researcher/access');
    serve({
      [UPDATE]: () => {
        throw new StubFault('Forbidden', 403, 'No.');
      },
    });
    const { findByRole, findByText } = mount();

    await fireEvent.click(await findByRole('checkbox', { name: 'Allow Triage refunds' }));

    await findByText(copy.forbidden, { exact: false });
  });

  test('over a file that changed reads it again and shows it as it is now', async () => {
    landAt('/agents/researcher/access');
    let tools = ['lookup-order', 'issue-refund'];
    let hash = 'hash-1';
    serve({
      'bureau.agents.definitions.get': () => ({ ...detailWith({ tools }), hash }),
      [UPDATE]: () => {
        tools = ['lookup-order'];
        hash = 'hash-9';
        throw faults.stale('hash-9');
      },
    });
    const { findByRole, getByRole } = mount();

    await fireEvent.click(await findByRole('checkbox', { name: 'Allow Triage refunds' }));

    // The file someone else wrote has Issue refund off; the tab shows that, not what it held.
    const checked = (name: string): boolean =>
      (getByRole('checkbox', { name }) as HTMLInputElement).checked;
    await waitFor(() => expect(checked('Allow Issue refund')).toBe(false));
    expect(checked('Allow Triage refunds')).toBe(false);
  });
});

/**
 * Resolves once a press reaches the page again. Until a moment after a question that ended by itself
 * is gone none does, so that a press meant for the question hits nothing else.
 */
async function pressesArrive(): Promise<void> {
  const pressed = () =>
    document.body.dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true }));
  expect(pressed()).toBe(false);
  await waitFor(() => expect(pressed()).toBe(true));
}

describe('leaving the tab while a change is on its way', () => {
  /** A Bureau that holds every save until the test answers it, and how each was sent. */
  function holdingSaves(detail = detailWith()) {
    const answers: (() => void)[] = [];
    const served = serve(
      {
        [UPDATE]: () =>
          new Promise((resolve) => {
            const hash = `hash-${String(updatesOf(served).length + 1)}`;
            answers.push(() => resolve({ id: 'researcher', hash }));
          }),
      },
      detail,
    );
    const keptAlive: boolean[] = [];
    const answering = globalThis.fetch;
    const stopRecording = installFetchImplementation((input, init) => {
      if (typeof init?.body === 'string' && init.body.includes(UPDATE)) {
        keptAlive.push(init.keepalive === true);
      }
      return answering(input, init);
    });
    restore = () => {
      stopRecording();
      served.restore();
    };
    return { served, keptAlive, answer: () => answers.shift()?.() };
  }

  /** Whether the browser would ask before it closes or reloads the page. */
  function asksBeforeUnload(): boolean {
    const event = new window.Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }

  test('sends a lone change so that it arrives, and asks nothing', async () => {
    landAt('/agents/researcher/access');
    const { keptAlive, answer } = holdingSaves();
    const { findByRole, queryByRole } = mount();

    await fireEvent.click(await findByRole('checkbox', { name: 'Allow Issue refund' }));
    await waitFor(() => expect(keptAlive).toEqual([true]));

    expect(asksBeforeUnload()).toBe(false);
    await fireEvent.click(await findByRole('tab', { name: /^Instructions/ }));
    await waitFor(() => expect(router.pathname).toBe('/agents/researcher/instructions'));
    expect(queryByRole('dialog', { name: copy.leave.title })).toBeNull();
    answer();
  });

  test('asks while a change waits behind another, stays on Stay, and goes on Leave anyway', async () => {
    landAt('/agents/researcher/access');
    const { served, answer } = holdingSaves();
    const { findByRole } = mount();
    const box = await findByRole('checkbox', { name: 'Allow Triage refunds' });
    await fireEvent.click(box);
    await waitFor(() => expect(updatesOf(served)).toHaveLength(1));
    await fireEvent.click(box);

    expect(asksBeforeUnload()).toBe(true);
    await fireEvent.click(await findByRole('tab', { name: /^Instructions/ }));
    let dialog = await findByRole('dialog', { name: copy.leave.title });
    expect(dialog.textContent).toContain(copy.leave.description);
    await fireEvent.click(within(dialog).getByRole('button', { name: copy.leave.stay }));
    expect(router.pathname).toBe('/agents/researcher/access');

    await fireEvent.click(await findByRole('tab', { name: /^Instructions/ }));
    dialog = await findByRole('dialog', { name: copy.leave.title });
    await fireEvent.click(within(dialog).getByRole('button', { name: copy.leave.confirm }));
    await waitFor(() => expect(router.pathname).toBe('/agents/researcher/instructions'));

    // The page goes on, so the change that waited is still saved, over the first one's hash.
    answer();
    await waitFor(() => expect(updatesOf(served)).toHaveLength(2));
    expect(updatesOf(served).map((call) => call.params['expectedHash'])).toEqual([
      'hash-1',
      'hash-2',
    ]);
    answer();
  });

  test('asks no more once the last change that waited is sent', async () => {
    landAt('/agents/researcher/access');
    const { served, answer } = holdingSaves();
    const { findByRole } = mount();
    const box = await findByRole('checkbox', { name: 'Allow Triage refunds' });
    await fireEvent.click(box);
    await waitFor(() => expect(updatesOf(served)).toHaveLength(1));
    await fireEvent.click(box);
    expect(asksBeforeUnload()).toBe(true);

    answer();
    await waitFor(() => expect(updatesOf(served)).toHaveLength(2));

    expect(asksBeforeUnload()).toBe(false);
    answer();
  });

  test('asks while a save too large to outlive the page is unanswered', async () => {
    landAt('/agents/researcher/access');
    const { keptAlive, answer } = holdingSaves(detailWith({ instructions: 'x'.repeat(70 * 1024) }));
    const { findByRole } = mount();
    await fireEvent.click(await findByRole('checkbox', { name: 'Allow Issue refund' }));
    await waitFor(() => expect(keptAlive).toEqual([false]));

    expect(asksBeforeUnload()).toBe(true);
    answer();
    await waitFor(() => expect(asksBeforeUnload()).toBe(false));
  });

  /** The tab with one change sent and a second waiting behind it. */
  async function withOneWaiting() {
    landAt('/agents/researcher/access');
    const held = holdingSaves();
    const view = mount();
    const box = await view.findByRole('checkbox', { name: 'Allow Triage refunds' });
    await fireEvent.click(box);
    await waitFor(() => expect(updatesOf(held.served)).toHaveLength(1));
    await fireEvent.click(box);
    return { ...held, ...view };
  }

  test('goes on asking after Back to another tab, until the last change is sent', async () => {
    const { served, answer, unmount } = await withOneWaiting();
    // Back shows the other tab without a question, and this one is gone while its changes wait.
    unmount();
    expect(asksBeforeUnload()).toBe(true);

    answer();
    await waitFor(() => expect(updatesOf(served)).toHaveLength(2));
    expect(asksBeforeUnload()).toBe(false);
    answer();
  });

  test('ends the question and goes on once every change is saved', async () => {
    const { served, answer, findByRole, queryByRole } = await withOneWaiting();
    await fireEvent.click(await findByRole('tab', { name: /^Instructions/ }));
    await findByRole('dialog', { name: copy.leave.title });

    answer();
    await waitFor(() => expect(updatesOf(served)).toHaveLength(2));
    // The last change is on its way, and the question waits for its answer.
    expect(queryByRole('dialog', { name: copy.leave.title })).not.toBeNull();
    answer();

    await waitFor(() => expect(router.pathname).toBe('/agents/researcher/instructions'));
    expect(queryByRole('dialog', { name: copy.leave.title })).toBeNull();
    await pressesArrive();
  });

  test('ends the question and stays, with the failed change’s line, once one is not saved', async () => {
    landAt('/agents/researcher/access');
    const answers: PromiseWithResolvers<unknown>[] = [];
    const served = serve({
      [UPDATE]: () => {
        const held = Promise.withResolvers<unknown>();
        answers.push(held);
        return held.promise;
      },
    });
    const { findByRole, findByText, queryByRole } = mount();
    await fireEvent.click(await findByRole('checkbox', { name: 'Allow Triage refunds' }));
    await waitFor(() => expect(updatesOf(served)).toHaveLength(1));
    await fireEvent.click(await findByRole('checkbox', { name: 'Allow Issue refund' }));
    await fireEvent.click(await findByRole('tab', { name: /^Instructions/ }));
    await findByRole('dialog', { name: copy.leave.title });

    answers[0]?.resolve({ id: 'researcher', hash: 'hash-2' });
    await waitFor(() => expect(updatesOf(served)).toHaveLength(2));
    answers[1]?.reject(new Error('down'));

    await waitFor(() =>
      expect(queryByRole('dialog', { name: copy.leave.title }) === null).toBe(true),
    );
    await pressesArrive();
    await findByText(copy.failed('Issue refund', copy.restoredAllowed), { exact: false });
    expect(router.pathname).toBe('/agents/researcher/access');
  });
});

describe('a change over the revision the tab holds (COR-3748)', () => {
  const withRevision = (savedRevision: number, hash = 'hash-1', tools = ['lookup-order']) => ({
    ...detailWith({ tools }),
    hash,
    savedRevision,
  });

  test('names it beside the hash, and the next change names the one the save returned', async () => {
    landAt('/agents/researcher/access');
    const served = serve(
      { [UPDATE]: () => ({ id: 'researcher', hash: 'hash-2', savedRevision: 8 }) },
      withRevision(7),
    );
    const { findByRole } = mount();
    await fireEvent.click(await findByRole('checkbox', { name: 'Allow Triage refunds' }));
    await waitFor(() => expect(updatesOf(served)).toHaveLength(1));
    await fireEvent.click(await findByRole('checkbox', { name: 'Allow Issue refund' }));
    await waitFor(() => expect(updatesOf(served)).toHaveLength(2));
    expect(
      updatesOf(served).map(({ params }) => [params['expectedHash'], params['expectedRevision']]),
    ).toEqual([
      ['hash-1', 7],
      ['hash-2', 8],
    ]);
  });

  test('that is refused over the same content is not sent again either, and goes through when it is made again', async () => {
    landAt('/agents/researcher/access');
    let revision = 7;
    const served = serve({
      'bureau.agents.definitions.get': () => withRevision(revision),
      [UPDATE]: (params) => {
        if (params['expectedRevision'] === revision) {
          return { id: 'researcher', hash: 'hash-2', savedRevision: revision + 1 };
        }
        throw faults.stale('hash-1');
      },
    });
    const client = createQueryClient();
    const { container, findByRole, findByText, queryByText, getByRole } = mount(undefined, client);
    const box = await findByRole('checkbox', { name: 'Allow Triage refunds' });
    // A reference document of the agent was edited, which gives the same content a new revision.
    revision = 9;
    await fireEvent.click(box);

    await findByText(copy.changedElsewhere);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await tick();
    expect(updatesOf(served)).toHaveLength(1);
    expect(box).not.toBeChecked();
    const row = container.querySelector('[data-failed="triage-refunds"]');
    expect(row?.textContent?.trim()).toBe(copy.changedElsewhere);

    await fireEvent.click(getByRole('checkbox', { name: 'Allow Triage refunds' }));
    await waitFor(() => expect(updatesOf(served)).toHaveLength(2));
    expect(updatesOf(served).map(({ params }) => params['expectedRevision'])).toEqual([7, 9]);
    await waitFor(() => expect(queryByText(copy.changedElsewhere) === null).toBe(true));
    expect(getByRole('checkbox', { name: 'Allow Triage refunds' })).toBeChecked();
  });

  test('that is refused over other content is not sent again, and the page says so', async () => {
    landAt('/agents/researcher/access');
    let current = withRevision(7);
    const served = serve({
      'bureau.agents.definitions.get': () => current,
      [UPDATE]: () => {
        current = withRevision(8, 'hash-9', []);
        throw faults.stale('hash-9');
      },
    });
    const { container, findByRole, findByText, getByRole } = mount();
    await fireEvent.click(await findByRole('checkbox', { name: 'Allow Triage refunds' }));

    const reason = await findByText(copy.changedElsewhere);
    await waitFor(() =>
      expect(getByRole('checkbox', { name: 'Allow Lookup order' })).not.toBeChecked(),
    );
    expect(updatesOf(served)).toHaveLength(1);
    // The same line stands at the change's own row, also now that the table is filled again.
    expect(container.contains(reason)).toBe(true);
    expect(reason.closest('[data-failed]')?.getAttribute('data-failed')).toBe('triage-refunds');
  });

  /** Two changes of which the first is on its way, over an agent somebody else has saved meanwhile. */
  async function withTwoRefused() {
    landAt('/agents/researcher/access');
    let current = withRevision(7);
    const answer = Promise.withResolvers<void>();
    const served = serve({
      'bureau.agents.definitions.get': () => current,
      [UPDATE]: async () => {
        await answer.promise;
        current = withRevision(8, 'hash-9', []);
        throw faults.stale('hash-9');
      },
    });
    const view = mount();
    await fireEvent.click(await view.findByRole('checkbox', { name: 'Allow Triage refunds' }));
    await waitFor(() => expect(updatesOf(served)).toHaveLength(1));
    await fireEvent.click(await view.findByRole('checkbox', { name: 'Allow Issue refund' }));
    return { ...view, served, answer };
  }

  test('says at the last of several changes that went back that they did, until the next change', async () => {
    const { container, answer, findByText, findByRole, queryByText } = await withTwoRefused();
    answer.resolve();

    const reason = await findByText(copy.changesElsewhere);
    expect(reason.closest('[data-failed]')?.getAttribute('data-failed')).toBe('issue-refund');
    await waitFor(() => expect(container.querySelectorAll('[data-failed]')).toHaveLength(1));
    await fireEvent.click(await findByRole('checkbox', { name: 'Allow Lookup order' }));
    await waitFor(() => expect(queryByText(copy.changesElsewhere) === null).toBe(true));
  });

  test('says above the table why a change went back while its row is not shown', async () => {
    const { container, answer, findByRole, findByText } = await withTwoRefused();
    const search = await findByRole('searchbox');
    await fireEvent.input(search, { target: { value: 'lookup' } });
    await waitFor(() =>
      expect(container.querySelector('[data-tool="issue-refund"]') === null).toBe(true),
    );
    answer.resolve();

    const reason = await findByText(copy.changesElsewhere);
    expect(reason.closest('.cinder-alert')).not.toBeNull();
    // Shown again, the row says it itself, and the page says it once.
    await fireEvent.input(search, { target: { value: '' } });
    await waitFor(() =>
      expect(container.querySelector('[data-failed="issue-refund"]')?.textContent).toContain(
        copy.changesElsewhere,
      ),
    );
    await waitFor(() => expect(container.querySelectorAll('[data-refused]')).toHaveLength(1));
  });

  test('puts the focus on the reason once the question is gone, not on a control the same key presses', async () => {
    const { container, answer, findByRole, queryByRole } = await withTwoRefused();
    await fireEvent.click(await findByRole('tab', { name: /^Instructions/ }));
    await findByRole('dialog', { name: copy.leave.title });
    answer.resolve();

    await waitFor(() =>
      expect(queryByRole('dialog', { name: copy.leave.title }) === null).toBe(true),
    );
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('data-refused') ?? null).toBe(''),
    );
    expect(document.activeElement?.textContent).toContain(copy.changesElsewhere);
    expect(container.contains(document.activeElement)).toBe(true);
    expect(router.pathname).toBe('/agents/researcher/access');
    await pressesArrive();
  });
});

describe('two changes that both fail (COR-3748)', () => {
  const FAILURES: readonly (readonly [string, () => Error])[] = [
    ['a server error', () => new StubFault('Internal', 500, 'The disk is full.')],
    ['a dropped connection', () => new TypeError('Failed to fetch')],
  ];
  /** The two rows, the upper one first. */
  const ROWS = ['Lookup order', 'Issue refund'] as const;
  const ORDERS: readonly (readonly [string, readonly string[]])[] = [
    ['the lower row last', ROWS],
    ['the upper row last', [...ROWS].reverse()],
  ];

  /** Both changes made, in `order`, the first on its way and the second waiting for it. */
  async function twoChanges(order: readonly string[], detail = () => detailWith({ tools: [] })) {
    landAt('/agents/researcher/access');
    const answers: PromiseWithResolvers<unknown>[] = [];
    const served = serve({
      'bureau.agents.definitions.get': () => detail(),
      [UPDATE]: () => {
        const held = Promise.withResolvers<unknown>();
        answers.push(held);
        return held.promise;
      },
    });
    const client = createQueryClient();
    const view = mount(undefined, client);
    for (const name of order) {
      await fireEvent.click(await view.findByRole('checkbox', { name: `Allow ${name}` }));
      await waitFor(() => expect(updatesOf(served)).toHaveLength(1));
    }
    /** Answers the change made as number `index` with `error`, once it was sent. */
    const fail = async (index: number, error: Error): Promise<void> => {
      await waitFor(() => expect(answers.length).toBeGreaterThan(index));
      answers[index]?.reject(error);
    };
    const ask = async (): Promise<void> => {
      await fireEvent.click(await view.findByRole('tab', { name: /^Instructions/ }));
      await view.findByRole('dialog', { name: copy.leave.title });
    };
    const gone = () =>
      waitFor(() =>
        expect(view.queryByRole('dialog', { name: copy.leave.title }) === null).toBe(true),
      );
    return { ...view, client, fail, ask, gone };
  }

  for (const [failure, error] of FAILURES) {
    for (const [which, order] of ORDERS) {
      for (const asked of [false, true]) {
        test(`are said at their own rows only, with ${failure}, ${which}${asked ? ', over the question' : ''}`, async () => {
          const { container, ask, fail, gone } = await twoChanges(order);
          const alerts: string[] = [];
          const watching = new MutationObserver(() => {
            for (const alert of container.querySelectorAll('.cinder-alert')) {
              alerts.push(alert.textContent?.trim() ?? '');
            }
          });
          watching.observe(container, { childList: true, subtree: true });
          if (asked) await ask();
          await fail(0, error());
          await fail(1, error());

          await waitFor(() =>
            expect(container.querySelectorAll('[data-failed] .ib-access-failure')).toHaveLength(2),
          );
          if (asked) {
            await gone();
            await waitFor(() =>
              expect(document.activeElement?.closest('[data-failed]') === null).toBe(false),
            );
            expect(document.activeElement?.textContent).toContain(copy.retry);
            await pressesArrive();
          }
          await tick();
          watching.disconnect();
          expect(alerts).toEqual([]);
          expect(
            [...container.querySelectorAll('[data-failed]')].map((row) =>
              row.textContent?.replace(/\s+/gu, ' ').trim(),
            ),
          ).toEqual(
            ROWS.map((name) => `${copy.failed(name, copy.restoredNotAllowed)} ${copy.retry}`),
          );
          expect(router.pathname).toBe('/agents/researcher/access');
        });
      }
    }
  }

  test('give the focus to the failed row that is nearest to what the person sees', async () => {
    const { container, ask, fail, gone } = await twoChanges(['Issue refund', 'Lookup order']);
    // The upper row, which failed last, is scrolled out of view above; the lower one is in view.
    const places = spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        const top = this.closest('[data-failed="lookup-order"]') === null ? 300 : -300;
        return new DOMRect(0, top, 200, 20);
      },
    );
    try {
      await ask();
      await fail(0, new TypeError('Failed to fetch'));
      await fail(1, new TypeError('Failed to fetch'));
      await gone();
      await waitFor(() =>
        expect(
          document.activeElement?.closest('[data-failed]')?.getAttribute('data-failed') ?? null,
        ).toBe('issue-refund'),
      );
      expect(container.contains(document.activeElement)).toBe(true);
      await pressesArrive();
    } finally {
      places.mockRestore();
    }
  });

  test('say that the agent was saved somewhere else when that refused one and the server failed the other', async () => {
    let current: ReturnType<typeof detailWith> = detailWith({ tools: [] });
    const { container, ask, fail, gone } = await twoChanges(
      ['Lookup order', 'Issue refund'],
      () => current,
    );
    await ask();
    current = { ...detailWith({ tools: [] }), hash: 'hash-9' };
    await fail(0, faults.stale('hash-9'));
    await fail(1, new StubFault('Internal', 500, 'The disk is full.'));
    await gone();

    await waitFor(() => {
      const row = document.activeElement?.closest('[data-failed]');
      expect(row?.textContent?.trim() ?? null).toBe(copy.changesElsewhere);
    });
    expect(container.querySelectorAll('[data-failed]')).toHaveLength(1);
    await pressesArrive();
  });

  test('that the server failed are still told once the table is filled from a later save', async () => {
    let current: ReturnType<typeof detailWith> = detailWith({ tools: [] });
    const { container, client, fail } = await twoChanges(
      ['Lookup order', 'Issue refund'],
      () => current,
    );
    await fail(0, new StubFault('Internal', 500, 'The disk is full.'));
    await fail(1, new StubFault('Internal', 500, 'The disk is full.'));
    await waitFor(() => expect(container.querySelectorAll('[data-failed]')).toHaveLength(2));

    current = { ...detailWith({ tools: ['triage-refunds'] }), hash: 'hash-9' };
    await client.invalidateQueries({ queryKey: queryKeys.agents.definition('researcher') });
    await waitFor(() => expect(container.querySelectorAll('[data-failed]')).toHaveLength(1));
    expect(container.querySelector('[data-failed]')?.textContent?.trim()).toBe(copy.notSaved(true));
  });
});

describe('guardrails and spend', () => {
  test('lists the plugin guardrails once each as boxes, and saves one turned on (row 38r)', async () => {
    landAt('/agents/researcher/access');
    const served = serve({ [UPDATE]: () => ({ id: 'researcher', hash: 'hash-2' }) });
    const { container, findByRole, findByText } = mount();

    const pii = await findByRole('checkbox', { name: 'Pii redaction' });
    expect(container.querySelectorAll('[data-guardrail="acme:pii-redaction"]')).toHaveLength(1);
    expect(container.querySelector('[data-guardrail="acme:memory-scrub"]')).toBeNull();
    await findByText(copy.guardrailsNote);

    await fireEvent.click(pii);

    await waitFor(() => expect(updatesOf(served)).toHaveLength(1));
    expect(updatesOf(served)[0]?.params['definition']).toMatchObject({
      guardrails: ['acme:pii-redaction'],
    });
  });

  test('keeps a guardrail the file lists that no plugin offers now, and lets it be turned off', async () => {
    landAt('/agents/researcher/access');
    serve({}, detailWith({ guardrails: ['gone:tripwire'] }));
    const { container, findByRole } = mount();

    const box = await findByRole('checkbox', { name: 'Tripwire' });
    expect(box).toHaveProperty('checked', true);
    expect(box).toHaveProperty('disabled', false);
    expect(container.querySelector('[data-guardrail="gone:tripwire"]')?.textContent).toContain(
      copy.guardrailMissing,
    );
  });

  test('saves a spend limit per chat when the field is left, on a run limit at the same amount', async () => {
    landAt('/agents/researcher/access');
    const served = serve({ [UPDATE]: () => ({ id: 'researcher', hash: 'hash-2' }) });
    const { findByLabelText } = mount();

    const spend = await findByLabelText(copy.spendLabel);
    expect(spend.getAttribute('placeholder')).toBe(copy.spendPlaceholder);
    await fireEvent.input(spend, { target: { value: '5' } });
    await fireEvent.blur(spend);

    await waitFor(() => expect(updatesOf(served)).toHaveLength(1));
    expect(updatesOf(served)[0]?.params['definition']).toMatchObject({
      limits: { cost: { run: 5, chat: 5 } },
    });
  });

  test('renders distinct numeric controls for the chat and run spend limits', async () => {
    landAt('/agents/researcher/access');
    serve(
      {},
      detailWith({ limits: { steps: null, cost: { run: 7, chat: 21, warn: [0.5] }, tools: null } }),
    );
    const { findByLabelText } = mount();

    const chatLimit = await findByLabelText(copy.spendLabel);
    const runLimit = await findByLabelText(copy.spendRunLabel);
    expect(chatLimit.getAttribute('role')).toBe('spinbutton');
    expect(runLimit.getAttribute('role')).toBe('spinbutton');
  });

  test('leaves precise stored spend limits untouched until a deliberate edit', async () => {
    landAt('/agents/researcher/access');
    const served = serve(
      { [UPDATE]: () => ({ id: 'researcher', hash: 'hash-2' }) },
      detailWith({
        limits: { steps: null, cost: { run: 0.0005, chat: 0.0006, warn: [0.5] }, tools: null },
      }),
    );
    const { findByLabelText } = mount();

    const chat = await findByLabelText(copy.spendLabel);
    const run = await findByLabelText(copy.spendRunLabel);
    expect(chat).toHaveValue('0.0006');
    expect(run).toHaveValue('0.0005');

    await fireEvent.focus(chat);
    await fireEvent.blur(chat);
    await fireEvent.focus(run);
    await fireEvent.blur(run);

    expect(updatesOf(served)).toHaveLength(0);
    expect(chat).toHaveValue('0.0006');
    expect(run).toHaveValue('0.0005');

    await fireEvent.input(run, { target: { value: '0.0007' } });
    await fireEvent.blur(run);

    await waitFor(() => expect(updatesOf(served)).toHaveLength(1));
    expect(updatesOf(served)[0]?.params).toMatchObject({
      expectedHash: 'hash-1',
      definition: { limits: { cost: { run: 0.0007, chat: 0.0006, warn: [0.5] } } },
    });
  });

  test('commits a German decimal amount after its separator is typed without writing an interim value', async () => {
    const originalLanguage = Object.getOwnPropertyDescriptor(navigator, 'language');
    Object.defineProperty(navigator, 'language', { configurable: true, value: 'de-DE' });
    try {
      landAt('/agents/researcher/access');
      const served = serve(
        { [UPDATE]: () => ({ id: 'researcher', hash: 'hash-2' }) },
        detailWith({ limits: { steps: null, cost: { run: 7, chat: 7 }, tools: null } }),
      );
      const { findByLabelText } = mount();

      const chat = await findByLabelText(copy.spendLabel);
      await fireEvent.input(chat, { target: { value: '0,' } });
      await tick();
      expect(chat).toHaveValue('0,');
      expect(updatesOf(served)).toHaveLength(0);

      await fireEvent.input(chat, { target: { value: '0,5' } });
      await fireEvent.blur(chat);

      await waitFor(() => expect(updatesOf(served)).toHaveLength(1));
      expect(updatesOf(served)[0]?.params).toMatchObject({
        expectedHash: 'hash-1',
        definition: { limits: { cost: { run: 7, chat: 0.5 } } },
      });
    } finally {
      if (originalLanguage === undefined) delete (navigator as { language?: string }).language;
      else Object.defineProperty(navigator, 'language', originalLanguage);
    }
  });

  test('drops a German decimal draft when an authoritative refresh clears its spend limit', async () => {
    const originalLanguage = Object.getOwnPropertyDescriptor(navigator, 'language');
    Object.defineProperty(navigator, 'language', { configurable: true, value: 'de-DE' });
    try {
      landAt('/agents/researcher/access');
      let current = detailWith({ limits: { steps: null, cost: { run: 7, chat: 7 }, tools: null } });
      const served = serve({ 'bureau.agents.definitions.get': () => current });
      const client = createQueryClient();
      const { findByLabelText, queryByText } = mount(undefined, client);

      const chat = await findByLabelText(copy.spendLabel);
      expect(chat).toHaveValue('7');
      await fireEvent.focus(chat);
      await fireEvent.input(chat, { target: { value: '0,' } });
      await tick();
      expect(chat).toHaveValue('0,');
      current = {
        ...detailWith({ limits: { steps: null, cost: null, tools: null } }),
        hash: 'hash-2',
      };
      await client.refetchQueries({ queryKey: queryKeys.agents.definition('researcher') });
      await tick();
      expect(chat).toHaveValue('');

      await fireEvent.blur(chat);
      expect(chat).toHaveValue('');
      expect(chat.getAttribute('aria-invalid')).not.toBe('true');
      expect(queryByText(AGENT_EDITOR_COPY.limits.errors.spend(LIMIT_BOUNDS.spendUsd))).toBeNull();
      expect(updatesOf(served)).toHaveLength(0);
    } finally {
      if (originalLanguage === undefined) delete (navigator as { language?: string }).language;
      else Object.defineProperty(navigator, 'language', originalLanguage);
    }
  });

  test('saves an independent run limit without changing the chat limit or warnings', async () => {
    landAt('/agents/researcher/access');
    const served = serve(
      { [UPDATE]: () => ({ id: 'researcher', hash: 'hash-2' }) },
      detailWith({ limits: { steps: null, cost: { run: 7, chat: 21, warn: [0.5] }, tools: null } }),
    );
    const { findByLabelText } = mount();

    const run = await findByLabelText(copy.spendRunLabel);
    await fireEvent.input(run, { target: { value: '7.25' } });
    await fireEvent.blur(run);

    await waitFor(() => expect(updatesOf(served)).toHaveLength(1));
    expect(updatesOf(served)[0]?.params['definition']).toMatchObject({
      limits: { cost: { run: 7.25, chat: 21, warn: [0.5] } },
    });
  });

  test('does not clear the run limit while the chat limit remains', async () => {
    landAt('/agents/researcher/access');
    const served = serve(
      { [UPDATE]: () => ({ id: 'researcher', hash: 'hash-2' }) },
      detailWith({ limits: { steps: null, cost: { run: 7, chat: 21, warn: [0.5] }, tools: null } }),
    );
    const { findByLabelText, findByText } = mount();

    const run = await findByLabelText(copy.spendRunLabel);
    await fireEvent.input(run, { target: { value: '' } });
    await fireEvent.blur(run);

    await findByText(copy.spendRunRequiresChatClear);
    expect(updatesOf(served)).toHaveLength(0);
  });

  test('refuses an amount the Bureau would refuse, and sends nothing', async () => {
    landAt('/agents/researcher/access');
    const served = serve({ [UPDATE]: () => ({ id: 'researcher', hash: 'hash-2' }) });
    const { findByLabelText, findByText } = mount();

    const spend = await findByLabelText(copy.spendLabel);
    await fireEvent.input(spend, { target: { value: 'lots' } });
    await fireEvent.blur(spend);

    await findByText(/Use an amount above 0/);
    expect(updatesOf(served)).toHaveLength(0);
  });
});

describe('the skills', () => {
  test('heads the group with the count and lists the file’s own skills first (row 38q, sweep S65)', async () => {
    landAt('/agents/researcher/access');
    serve();
    const { container, findByTestId } = mount();

    const skills = await findByTestId('agent-access-skills');
    await waitFor(() => expect(skills.querySelector('[data-skill="summarize"]')).not.toBeNull());
    // The file's card skill, then the two the host found.
    expect(skills.querySelector('[data-group="skills"]')?.textContent).toContain(
      copy.skillsTitle(3),
    );
    const rows = [...skills.querySelectorAll('[data-skill]')].map((row) =>
      row.getAttribute('data-skill'),
    );
    expect(rows).toEqual(['cite', 'summarize', 'deploy']);
    const own = skills.querySelector('[data-skill="cite"]');
    expect(own?.textContent).toContain(copy.definedInFile);
    expect(own?.querySelector('input[type="checkbox"]')).toHaveProperty('checked', true);
    expect(skills.querySelector('[data-skill="summarize"]')?.textContent).toContain(copy.skillAsks);
    // Skills are not counted with the tools.
    expect(container.querySelector('[data-testid="agent-access-count"]')?.textContent).toContain(
      copy.toolCount(2, 4),
    );
  });

  test('disables an untrusted skill and says why, so it cannot be granted', async () => {
    landAt('/agents/researcher/access');
    serve();
    const { container, findByRole } = mount();

    const box = await findByRole('checkbox', { name: 'Grant Deploy' });
    expect(box).toHaveProperty('disabled', true);
    expect(box).toHaveProperty('checked', false);
    const deploy = container.querySelector('[data-skill="deploy"]');
    expect(deploy?.getAttribute('data-trust')).toBe('untrusted');
    expect(deploy?.textContent).toContain('Its source is not trusted');
    expect(await findByRole('checkbox', { name: 'Grant Summarize' })).toHaveProperty(
      'disabled',
      false,
    );
  });

  test('grants a skill at once, and keeps the file with no list until then', async () => {
    landAt('/agents/researcher/access');
    const served = serve({ [UPDATE]: () => ({ id: 'researcher', hash: 'hash-2' }) });
    const { findByRole } = mount();

    await fireEvent.click(await findByRole('checkbox', { name: 'Grant Summarize' }));

    await waitFor(() => expect(updatesOf(served)).toHaveLength(1));
    expect(updatesOf(served)[0]?.params['definition']).toMatchObject({ skills: ['summarize'] });
  });

  test('keeps a skill the host no longer lists, marked, until it is withdrawn', async () => {
    landAt('/agents/researcher/access');
    const served = serve(
      { [UPDATE]: () => ({ id: 'researcher', hash: 'hash-2' }) },
      detailWith({ skills: ['gone', 'summarize'] }),
      [],
    );
    const { container, findByRole } = mount();

    const gone = await findByRole('checkbox', { name: 'Grant gone' });
    expect(gone).toHaveProperty('checked', true);
    expect(container.querySelector('[data-skill="gone"]')?.textContent).toContain(
      copy.notInCatalog,
    );

    await fireEvent.click(gone);
    await waitFor(() => expect(updatesOf(served)).toHaveLength(1));
    expect(updatesOf(served)[0]?.params['definition']).toMatchObject({ skills: ['summarize'] });
  });

  test('a shadowed twin of an available skill has no box of its own to change', () => {
    const available = SKILLS[0] as unknown as Skill;
    const twin = { ...available, available: false, unavailableReason: 'shadowed' } as Skill;
    expect(skillGrantLocked(twin, [available, twin], true)).toBe(true);
    expect(skillGrantLocked(twin, [twin], true)).toBe(false);
    expect(skillGrantLocked(twin, [twin], false)).toBe(true);
    expect(skillGrantLocked(available, [available, twin], false)).toBe(false);
    // Whichever the catalog lists first, the available record keeps the box and its twin is the report.
    expect(skillGrantLocked(twin, [twin, available], true)).toBe(true);
    expect(skillGrantLocked(available, [twin, available], false)).toBe(false);
  });

  test('says the skills could not be loaded, with a retry', async () => {
    landAt('/agents/researcher/access');
    let fail = true;
    serve({
      'bureau.skills.list': () => {
        if (fail) throw new Error('down');
        return { revision: 1, skills: SKILLS, sources: [], trustLocked: null };
      },
    });
    const { findByRole, findByText } = mount();

    await findByText(copy.skillsLoadFailed);
    fail = false;
    await fireEvent.click(await findByRole('button', { name: 'Try again' }));
    await findByRole('checkbox', { name: 'Grant Summarize' });
  });
});

describe('the states', () => {
  test('says the host offers no tools, with the first-use kind', async () => {
    landAt('/agents/researcher/access');
    serve(
      { 'bureau.agents.catalog': () => catalogFixture({ tools: [] }) },
      detailWith({ tools: [] }),
    );
    const { container, findByText } = mount();

    await findByText(copy.noToolsTitle);
    expect(container.querySelector('[data-cinder-kind="first-use"]')).not.toBeNull();
  });

  test('puts a tool the file lists and the host no longer offers in a group of its own', async () => {
    landAt('/agents/researcher/access');
    serve({}, detailWith({ tools: ['lookup-order', 'retired-tool'] }));
    const { container } = mount();

    const retired = await rowOf(container, 'retired-tool');
    expect(retired.querySelector('input[type="checkbox"]')).toHaveProperty('checked', true);
    expect(container.querySelector(`[data-group="${RETIRED_GROUP}"]`)?.textContent).toContain(
      copy.notInCatalogGroup,
    );
  });

  test('says the tab could not be loaded, with a retry that asks again', async () => {
    landAt('/agents/researcher/access');
    let fail = true;
    serve({
      'bureau.agents.catalog': () => {
        if (fail) throw new Error('down');
        return catalogFixture({ tools: TOOLS });
      },
    });
    const { container, findByText, findByRole } = mount();

    await findByText(copy.loadFailed);
    fail = false;
    await fireEvent.click(await findByRole('button', { name: 'Try again' }));

    await rowOf(container, 'lookup-order');
  });

  test('says an agent whose file has a problem cannot have its access changed', async () => {
    landAt('/agents/researcher/access');
    serve({}, { ...detailWith(), state: 'invalid', definition: null } as never);
    const { findByText, queryByRole } = mount();

    await findByText(copy.invalid);
    expect(queryByRole('checkbox', { name: 'Allow Lookup order' })).toBeNull();
  });

  /** A built-in agent that states one tool, with `overrides` in force over it. */
  type OverrideWrite = { id: string; hash: string; version: number };
  function serveBuiltIn(
    overrides: Record<string, unknown>,
    write: () => OverrideWrite | Promise<OverrideWrite> = () => ({
      id: 'assistant',
      hash: 'hash-1',
      version: 1,
    }),
  ) {
    let stored = overrides;
    let hash = 'hash-0';
    let version: number | null = null;
    return serve({
      'bureau.agents.list': () => ({ agents: [{ ...AGENT, name: 'assistant', kind: 'code' }] }),
      'bureau.agents.definitions.get': () => ({
        ...readyAgent({ id: 'assistant' }),
        source: 'code',
        hash: null,
        definition: null,
        codeDefinition: {
          name: 'assistant',
          description: null,
          model: null,
          models: [],
          tools: ['lookup-order'],
          skills: [],
          card: [],
          instructions: null,
        },
        // A built-in agent reports nothing it would drop: its own policy is not on the wire.
        dropped: [],
      }),
      'bureau.agents.overrides.get': () => ({
        id: 'assistant',
        hash,
        version,
        overrides: stored,
        ownTools: ['lookup-order'],
      }),
      'bureau.agents.overrides.update': async (parameters) => {
        const written = await write();
        stored = parameters['overrides'] as Record<string, unknown>;
        hash = written.hash;
        version = written.version;
        return written;
      },
    });
  }

  test('shows a built-in agent’s tools and holds them, with the Asks, because its own policy cannot be read (COR-2229)', async () => {
    landAt('/agents/assistant/access');
    const write = Promise.withResolvers<OverrideWrite>();
    const served = serveBuiltIn({}, () => write.promise);
    const { container, findByTestId } = mount();

    await findByTestId('agent-built-in');
    const lookup = await rowOf(container, 'lookup-order');
    const box = lookup.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(box?.checked).toBe(true);
    // An override of the tools rebuilds the run's toolbox with only the Asks it states, so a change
    // to the tools would drop the agent's own policy: the box is held as the select is.
    expect(box?.disabled).toBe(true);
    expect(selectOf(lookup).disabled).toBe(true);

    await fireEvent.click(
      within(container).getByRole('button', { name: AGENT_PAGE_COPY.plugin.replaceAsks }),
    );
    const overridesWrites = () =>
      served.calls.filter((call) => call.method === 'bureau.agents.overrides.update');
    try {
      await waitFor(() => expect(overridesWrites()).toHaveLength(1));
      expect(box?.disabled).toBe(true);
      expect(selectOf(lookup).disabled).toBe(true);
      expect(overridesWrites()[0]?.params).toMatchObject({ overrides: { approvals: {} } });
    } finally {
      write.resolve({ id: 'assistant', hash: 'hash-1', version: 1 });
    }
    await waitFor(() => expect(selectOf(lookup).disabled).toBe(false));
    await fireEvent.click(box!);
    await waitFor(() => expect(overridesWrites()).toHaveLength(2));
    expect(overridesWrites()[1]?.params).toMatchObject({ overrides: { approvals: {} } });
  });

  test('saves a change to a built-in agent’s tools as a version of its overrides once its Asks are overridden, not to a file (COR-2229)', async () => {
    landAt('/agents/assistant/access');
    const served = serveBuiltIn({ approvals: { 'lookup-order': 'always' } });
    const { container, findByTestId } = mount();

    await findByTestId('agent-built-in');
    const lookup = await rowOf(container, 'lookup-order');
    const box = lookup.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(box?.checked).toBe(true);
    expect(box?.disabled).toBe(false);
    expect(selectOf(lookup).disabled).toBe(false);

    await fireEvent.click(box!);

    await waitFor(() =>
      expect(
        served.calls.filter((call) => call.method === 'bureau.agents.overrides.update'),
      ).toHaveLength(1),
    );
    const [call] = served.calls.filter(
      (entry) => entry.method === 'bureau.agents.overrides.update',
    );
    expect(call?.params).toEqual({
      id: 'assistant',
      expectedHash: 'hash-0',
      expectedVersion: null,
      // The withdrawn tool's Asks are left out of the write: the Bureau refuses one for a tool the agent may not use.
      overrides: { tools: [] },
    });
    expect(updatesOf(served)).toHaveLength(0);
  });

  test('shows an agent a disabled plugin ships read-only, with every tool off (row 39n)', async () => {
    landAt('/agents/demo%3Arelease-helper/access');
    serve({
      // The list holds what can run, so it leaves the agent out.
      'bureau.agents.list': () => ({ agents: [FILE_AGENT] }),
      'bureau.agents.definitions.get': () =>
        readyAgent({
          id: 'demo:release-helper',
          name: 'Release helper',
          source: 'code',
          state: 'unavailable',
          unavailable: { code: 'plugin-disabled', message: 'Plugin Demo is disabled' },
          hash: null,
          definition: null,
        }),
      'bureau.hooks.list': () => ({ hooks: [] }),
    });
    const { container } = mount();

    const lookup = await rowOf(container, 'lookup-order');
    const box = lookup.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(box?.checked).toBe(false);
    expect(box?.disabled).toBe(true);
    expect(selectOf(lookup).disabled).toBe(true);
    expect(container.querySelector('[data-group="bureau:"]')?.textContent).toContain(
      copy.groupCount(0, 3),
    );
  });

  test('while the server does not answer, says so and holds every change (rows 40b, 40c)', async () => {
    landAt('/agents/researcher/access');
    serve();
    const monitor = new ConnectionMonitor({
      probe: async () => {
        throw new TypeError('Failed to fetch');
      },
      probeDelayMs: () => 60_000,
      browserOffline: false,
    });
    monitors.push(monitor);
    const { container, findByRole } = mount(monitor);

    const lookup = await rowOf(container, 'lookup-order');
    monitor.reportUnreachable();

    await waitFor(() =>
      expect(container.textContent).toContain('Can’t reach the Interborough server.'),
    );
    const box = await findByRole('checkbox', { name: 'Allow Lookup order' });
    await waitFor(() => expect(box.getAttribute('aria-disabled')).toBe('true'));
    // The old table stays: the row is still there, with its value.
    expect(selectOf(lookup).value).toBe('never');
    expect(selectOf(lookup).getAttribute('aria-disabled')).toBe('true');
  });
});

describe('the state', () => {
  const catalog = catalogFixture({ tools: TOOLS });

  /** A state over a writer the test answers by hand, one write at a time. */
  function stateWith(patch: Record<string, unknown> = {}) {
    const writes: {
      hash: string;
      definition: AgentDefinitionInput;
      answer: (hash: string) => void;
      fail: (error: unknown) => void;
    }[] = [];
    const state = AgentAccessState.from(
      detailWith(patch),
      catalog,
      (hash, definition) =>
        new Promise((resolve, reject) => {
          writes.push({
            hash,
            definition,
            answer: (next) => resolve({ hash: next }),
            fail: reject,
          });
        }),
    );
    if (state === undefined) throw new Error('expected a state');
    return { state, writes };
  }

  function allow(state: AgentAccessState, name: string, next: boolean) {
    return state.change({
      key: `tool:${name}`,
      subject: name,
      restored: next ? 'not allowed' : 'allowed',
      apply: () => state.setAllowed(name, next),
      undo: () => state.setAllowed(name, !next),
    });
  }

  /** Picks a tool's Asks level, as the row's select does. */
  function ask(state: AgentAccessState, name: string, next: ToolApproval) {
    const before = state.approvalOf(name);
    return state.change({
      key: `tool:${name}`,
      subject: name,
      restored: before,
      apply: () => state.setApproval(name, next),
      undo: () => state.setApproval(name, before),
    });
  }

  /** Applies a typed spend limit, as leaving the field does. */
  function spend(state: AgentAccessState, next: string) {
    const before = state.spendApplied;
    state.spendPerChat = next;
    return state.change({
      key: 'spend',
      subject: 'the spend limit',
      restored: before,
      apply: () => {
        state.spendPerChat = next;
        state.spendApplied = next;
      },
      undo: () => {
        state.spendPerChat = before;
        state.spendApplied = before;
      },
    });
  }

  /** Applies a typed per-run spend limit, as leaving its field does. */
  function spendRun(state: AgentAccessState, next: string) {
    const before = state.spendRunApplied;
    state.spendPerRun = next;
    return state.change({
      key: 'spend-run',
      subject: 'the per-run spend limit',
      restored: before,
      apply: () => {
        state.spendPerRun = next;
        state.spendRunApplied = next;
      },
      undo: () => {
        state.spendPerRun = before;
        state.spendRunApplied = before;
      },
    });
  }

  test('marks a row saving until its write answers, and names the hash the last write returned', async () => {
    const { state, writes } = stateWith();
    const first = allow(state, 'triage-refunds', true);
    expect(state.saves.get('tool:triage-refunds')).toEqual({ kind: 'saving' });
    expect(state.busy).toBe(true);
    const second = allow(state, 'github__list_issues', true);

    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.hash).toBe('hash-1');
    writes[0]?.answer('hash-2');
    expect(await first).toEqual({ kind: 'saved', hash: 'hash-2' });
    // The first write already carried the second change, so nothing is written again.
    expect(await second).toEqual({ kind: 'unchanged' });
    expect(writes).toHaveLength(1);
    expect(state.hash).toBe('hash-2');
    expect(state.wrote('hash-2')).toBe(true);
    expect(state.wrote('hash-1')).toBe(true);
    expect(state.wrote('hash-3')).toBe(false);
    expect(state.saves.size).toBe(0);
    expect(state.busy).toBe(false);
  });

  test('is behind a later revision, also of content it once wrote, and not behind an earlier one (COR-3748)', async () => {
    const detail = { ...detailWith(), savedRevision: 1 };
    const named: (number | null | undefined)[] = [];
    const answers = [
      { hash: 'hash-2', savedRevision: 2 },
      { hash: 'hash-1', savedRevision: 3 },
      { hash: 'hash-2', savedRevision: 6 },
    ];
    const state = AgentAccessState.from(
      detail,
      catalog,
      async (_hash, _definition, _, revision) => {
        named.push(revision);
        return answers.shift()!;
      },
    );
    if (state === undefined) throw new Error('expected a state');
    await allow(state, 'triage-refunds', true);
    await allow(state, 'triage-refunds', false);

    expect(state.isBehind({ hash: 'hash-2', savedRevision: 2 })).toBe(false);
    expect(state.isBehind({ hash: 'hash-2', savedRevision: 4 })).toBe(true);
    // Without a revision the hashes decide.
    expect(state.isBehind({ hash: 'hash-2' })).toBe(false);
    expect(state.isBehind({ hash: 'hash-5' })).toBe(true);
    // The same content at a later revision is taken over, and an older read of it is not.
    expect(state.isBehind({ hash: 'hash-1', savedRevision: 5 })).toBe(false);
    expect(state.isBehind({ hash: 'hash-1', savedRevision: 1 })).toBe(false);
    await allow(state, 'triage-refunds', true);
    expect(named).toEqual([1, 2, 5]);
  });

  test('writes a later change over the hash the earlier write returned', async () => {
    const { state, writes } = stateWith();
    const first = allow(state, 'triage-refunds', true);
    await waitFor(() => expect(writes).toHaveLength(1));
    const second = allow(state, 'github__list_issues', true);
    writes[0]?.answer('hash-2');
    await first;

    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]?.hash).toBe('hash-2');
    expect(writes[1]?.definition.tools).toEqual([
      'lookup-order',
      'issue-refund',
      'triage-refunds',
      'github__list_issues',
    ]);
    writes[1]?.answer('hash-3');
    expect(await second).toEqual({ kind: 'saved', hash: 'hash-3' });
  });

  test('undoes a failed change, says what it went back to, and saves it again on retry', async () => {
    const { state, writes } = stateWith();
    const failed = allow(state, 'triage-refunds', true);
    await waitFor(() => expect(writes).toHaveLength(1));
    writes[0]?.fail(new Error('down'));

    const awaited948 = await failed;
    expect(awaited948.kind).toBe('failed');
    expect(state.isAllowed('triage-refunds')).toBe(false);
    const save = state.saves.get('tool:triage-refunds');
    if (save?.kind !== 'failed') throw new Error('expected a failed row');
    expect(save.restored).toBe('not allowed');

    save.retry();
    expect(state.isAllowed('triage-refunds')).toBe(true);
    await waitFor(() => expect(writes).toHaveLength(2));
    writes[1]?.answer('hash-2');
    await waitFor(() => expect(state.saves.size).toBe(0));
  });

  test('restores a tool’s approval when it is withdrawn and allowed again', () => {
    const { state } = stateWith({ approvals: { 'lookup-order': 'blocked' } });
    state.setAllowed('lookup-order', false);
    expect(state.toDefinition().approvals).toBeNull();
    state.setAllowed('lookup-order', true);
    expect(state.approvalOf('lookup-order')).toBe('blocked');
    expect(state.toDefinition().approvals).toEqual({ 'lookup-order': 'blocked' });
  });

  test('reads a level the file leaves out as the tool’s own default', () => {
    const { state } = stateWith();
    expect(state.approvalOf('lookup-order')).toBe('never');
    expect(state.approvalOf('issue-refund')).toBe('always');
    expect(state.approvalOf('triage-refunds')).toBe('on-changes');
    // A file that says nothing runs a tool On changes, which Allow all and a remembered tool can
    // skip, so a dangerous tool's Always is written, and only On changes is left out.
    state.setApproval('issue-refund', 'always');
    expect(state.approvals.get('issue-refund')).toBe('always');
    state.setApproval('triage-refunds', 'always');
    state.setApproval('triage-refunds', 'on-changes');
    expect(state.approvals.has('triage-refunds')).toBe(false);
    state.setApproval('issue-refund', 'on-changes');
    expect(state.approvals.get('issue-refund')).toBe('on-changes');
  });

  test('writes the keys it does not edit as they were, and leaves out the ones it must not touch', () => {
    const { state } = stateWith({
      models: ['anthropic/haiku'],
      limits: { steps: 9, cost: { run: 2, warn: [0.5] }, tools: null },
    });
    state.spendApplied = '5';
    const written = state.toDefinition();
    expect(written).toMatchObject({
      models: ['anthropic/haiku'],
      limits: { cost: { run: 2, chat: 5, warn: [0.5] } },
    });
    // Left out, the Bureau keeps the file’s step limit and tool limits.
    expect(written.limits).not.toHaveProperty('steps');
    expect(written.limits).not.toHaveProperty('tools');
    state.spendApplied = '';
    expect(state.toDefinition().limits).toEqual({ cost: { run: 2, warn: [0.5] } });
    state.spendPerChat = 'lots';
    expect(state.spendLimit).toBeUndefined();
  });

  test('preserves independent per-run and per-chat spend limits, warnings, and an unlimited cost record', () => {
    const { state } = stateWith({
      limits: { steps: null, cost: { run: 7, chat: 21, warn: [0.5] }, tools: null },
    });
    expect(state.spendPerRun).toBe('7');
    expect(state.spendPerChat).toBe('21');
    state.spendRunApplied = '7.25';
    expect(state.toDefinition().limits).toEqual({ cost: { run: 7.25, chat: 21, warn: [0.5] } });
    state.spendApplied = '';
    expect(state.toDefinition().limits).toEqual({ cost: { run: 7.25, warn: [0.5] } });
    state.spendRunApplied = '';
    expect(state.toDefinition().limits).toEqual({ cost: null });
  });

  test('writes the spend limit as last applied, never an amount typed and refused', async () => {
    const { state, writes } = stateWith({
      limits: { steps: null, cost: { run: 10, chat: 5 }, tools: null },
    });
    // The field holds an amount the Bureau would refuse, which the tab does not apply.
    state.spendPerChat = 'abc';
    expect(state.spendLimit).toBeUndefined();
    const toggled = allow(state, 'triage-refunds', true);

    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.definition.limits).toEqual({ cost: { run: 10, chat: 5 } });
    writes[0]?.answer('hash-2');
    expect(await toggled).toEqual({ kind: 'saved', hash: 'hash-2' });
    expect(state.spendApplied).toBe('5');
  });

  test('a failed write leaves a later change of the same row in place, for its own write to carry', async () => {
    const { state, writes } = stateWith();
    expect(state.approvalOf('lookup-order')).toBe('never');
    const first = ask(state, 'lookup-order', 'always');
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.definition.approvals).toEqual({ 'lookup-order': 'always' });
    const second = ask(state, 'lookup-order', 'blocked');

    writes[0]?.fail(new Error('down'));
    const awaited1031 = await first;
    expect(awaited1031.kind).toBe('failed');
    // The later choice stands and still waits on its write: no failure line, no undo.
    expect(state.approvalOf('lookup-order')).toBe('blocked');
    expect(state.saves.get('tool:lookup-order')).toEqual({ kind: 'saving' });

    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]?.definition.approvals).toEqual({ 'lookup-order': 'blocked' });
    writes[1]?.answer('hash-2');
    expect(await second).toEqual({ kind: 'saved', hash: 'hash-2' });
    expect(state.approvalOf('lookup-order')).toBe('blocked');
    expect(state.saves.size).toBe(0);
  });

  test('when both writes of one row fail, goes back to the value on disk and says so', async () => {
    const { state, writes } = stateWith();
    const first = ask(state, 'lookup-order', 'always');
    await waitFor(() => expect(writes).toHaveLength(1));
    const second = ask(state, 'lookup-order', 'blocked');

    writes[0]?.fail(new Error('down'));
    const awaited1051 = await first;
    expect(awaited1051.kind).toBe('failed');
    await waitFor(() => expect(writes).toHaveLength(2));
    writes[1]?.fail(new Error('down'));
    const awaited1054 = await second;
    expect(awaited1054.kind).toBe('failed');

    // Not Always, which the first change chose and no write saved.
    expect(state.approvalOf('lookup-order')).toBe('never');
    const save = state.saves.get('tool:lookup-order');
    if (save?.kind !== 'failed') throw new Error('expected a failed row');
    expect(save.restored).toBe('never');

    // A retry applies the latest choice; failing again, it goes back to the value on disk too.
    save.retry();
    expect(state.approvalOf('lookup-order')).toBe('blocked');
    await waitFor(() => expect(writes).toHaveLength(3));
    writes[2]?.fail(new Error('down'));
    await waitFor(() => expect(state.saves.get('tool:lookup-order')?.kind).toBe('failed'));
    expect(state.approvalOf('lookup-order')).toBe('never');
  });

  test('a failed spend limit leaves a later amount in place, and both failing go back to the first', async () => {
    const { state, writes } = stateWith({
      limits: { steps: null, cost: { run: 10, chat: 5 }, tools: null },
    });
    const first = spend(state, '7');
    await waitFor(() => expect(writes).toHaveLength(1));
    const second = spend(state, '9');

    writes[0]?.fail(new Error('down'));
    const awaited1080 = await first;
    expect(awaited1080.kind).toBe('failed');
    expect(state.spendApplied).toBe('9');
    expect(state.spendPerChat).toBe('9');

    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]?.definition.limits).toEqual({ cost: { run: 10, chat: 9 } });
    writes[1]?.fail(new Error('down'));
    const awaited1087 = await second;
    expect(awaited1087.kind).toBe('failed');
    expect(state.spendApplied).toBe('5');
    expect(state.spendPerChat).toBe('5');
    const save = state.saves.get('spend');
    if (save?.kind !== 'failed') throw new Error('expected a failed row');
    expect(save.restored).toBe('5');
  });

  test('rolls back a failed run limit without overwriting a later chat limit, preserving hash order', async () => {
    const { state, writes } = stateWith({
      limits: { steps: null, cost: { run: 7, chat: 21, warn: [0.5] }, tools: null },
    });
    const first = spendRun(state, '8');
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({
      hash: 'hash-1',
      definition: { limits: { cost: { run: 8, chat: 21, warn: [0.5] } } },
    });
    const second = spend(state, '26');

    writes[0]?.fail(new Error('down'));
    const failedRunSave = await first;
    expect(failedRunSave.kind).toBe('failed');
    expect(state.spendPerRun).toBe('7');
    expect(state.spendPerChat).toBe('26');

    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toMatchObject({
      hash: 'hash-1',
      definition: { limits: { cost: { run: 7, chat: 26, warn: [0.5] } } },
    });
    writes[1]?.answer('hash-2');
    expect(await second).toEqual({ kind: 'saved', hash: 'hash-2' });

    const followUp = allow(state, 'triage-refunds', true);
    await waitFor(() => expect(writes).toHaveLength(3));
    expect(writes[2]).toMatchObject({
      hash: 'hash-2',
      definition: { limits: { cost: { run: 7, chat: 26, warn: [0.5] } } },
    });
    writes[2]?.answer('hash-3');
    expect(await followUp).toEqual({ kind: 'saved', hash: 'hash-3' });
  });

  test('keeps a configured guardrail’s configuration (COR-2118)', () => {
    const configured = { id: 'acme:grounding', configuration: { threshold: 0.95 } };
    const { state } = stateWith({ guardrails: ['acme:pii', configured] });
    expect(state.guardrails).toEqual(['acme:pii', 'acme:grounding']);
    expect(state.toDefinition().guardrails).toEqual(['acme:pii', configured]);
    state.setGuardrail('acme:pii', false);
    expect(state.toDefinition().guardrails).toEqual([configured]);
  });

  test('is read-only for an agent with no file, and saves nothing', async () => {
    const state = AgentAccessState.from(
      {
        ...readyAgent(),
        source: 'code',
        hash: null,
        definition: null,
        codeDefinition: {
          name: 'assistant',
          description: null,
          model: null,
          models: [],
          tools: ['lookup-order'],
          skills: ['summarize'],
          card: [],
          instructions: null,
        },
      },
      catalog,
    );
    if (state === undefined) throw new Error('expected a state');
    expect(state.editable).toBe(false);
    expect(state.isAllowed('lookup-order')).toBe(true);
    expect(state.isGranted('summarize')).toBe(true);
    expect(await allow(state, 'issue-refund', true)).toEqual({ kind: 'unchanged' });
    expect(state.saves.size).toBe(0);
  });

  test('groups the rows Built in first, the other sources by name, and the retired last', () => {
    const state = AgentAccessState.from(detailWith({ tools: ['retired-tool'] }), catalog);
    if (state === undefined) throw new Error('expected a state');
    const groups = groupAccessRows(state.rows);
    expect(groups.map((group) => group.key)).toEqual(['bureau:', 'host:github', RETIRED_GROUP]);
    expect(groups[0]?.rows.map((row) => row.name)).toEqual([
      'lookup-order',
      'issue-refund',
      'triage-refunds',
    ]);
    const issues = groups[1]?.rows[0];
    if (issues === undefined) throw new Error('expected a row');
    expect(matchesAccessRow(issues, 'list iss')).toBe(true);
    expect(matchesAccessRow(issues, 'github__list')).toBe(true);
    expect(matchesAccessRow(issues, 'refund')).toBe(false);
  });
});
