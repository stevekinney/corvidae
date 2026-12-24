/**
 * The agent section: moving between the tabs of one agent keeps the header and the tab bar, asks for
 * nothing twice, and a tab body that fails to render leaves both working. Mounted through the route
 * outlet, which decides what stays mounted.
 */
import { HttpClient } from '@lostgradient/weft';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test';

import { quietFor } from '@lostgradient/testing/wait-until';
import { AGENT_PAGE_COPY } from '~/src/application/copy/agents.ts';
import Harness from '~/src/application/shell/route-outlet.test-harness.svelte';
import {
  installBureauStub,
  readyAgent,
  type BureauStub,
} from '~/src/lib/bureau-stub.test-support.ts';
import { UNKNOWN_FAULT_TREATMENT } from '~/src/lib/faults.ts';
import { AGENT, landAt } from '~/src/lib/route-component.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import { AUTHORIZATION_SCOPES } from '~/src/lib/scopes.svelte.ts';
import { HOOKS_COPY } from '~/src/routes/hooks/hook-copy.ts';

let stub: BureauStub | undefined;
afterEach(() => {
  setSystemTime();
  cleanup();
  stub?.restore();
  stub = undefined;
});

const settings = AGENT_PAGE_COPY.settings;

const agent = (name: string, displayName: string) => ({
  ...AGENT,
  name,
  displayName,
  kind: 'file',
  description: `${displayName} description.`,
});

function serve(): BureauStub {
  stub = installBureauStub(
    {
      'bureau.agents.list': () => ({
        agents: [agent('researcher', 'Researcher'), agent('writer', 'Writer')],
      }),
      'bureau.agents.definitions.get': (params) =>
        readyAgent({ id: typeof params['id'] === 'string' ? params['id'] : 'researcher' }),
      'bureau.contexts.list': () => ({ contexts: [], nextOffset: null }),
      'bureau.memory.list': () => ({ memories: [], nextOffset: null }),
      'bureau.hooks.list': () => ({ hooks: [] }),
      'bureau.agents.versions.list': () => ({ versions: [] }),
      'bureau.agents.definitions.revisions': () => ({ revisions: [] }),
    },
    { hostProviders: [{ name: 'anthropic', hasKey: true, connected: true }] },
  );
  return stub;
}

function mount() {
  return render(Harness, {
    props: {
      client: new HttpClient({ baseUrl: 'http://localhost/api' }),
      scopes: AUTHORIZATION_SCOPES,
    },
  });
}

type View = ReturnType<typeof mount>;

/** The header and the tab bar as they are on screen now, to compare by identity. */
async function frame(view: View): Promise<{ header: HTMLElement; tabs: HTMLElement }> {
  return {
    header: await view.findByTestId('agent-header'),
    tabs: await view.findByRole('tablist', { name: AGENT_PAGE_COPY.tabsLabel }),
  };
}

function expectSameFrame(view: View, before: { header: HTMLElement; tabs: HTMLElement }): void {
  expect(view.queryByTestId('agent-header')).toBe(before.header);
  expect(view.queryByRole('tablist', { name: AGENT_PAGE_COPY.tabsLabel })).toBe(before.tabs);
}

const tab = (view: View, name: RegExp) => view.getByRole('tab', { name });

async function selected(view: View, name: RegExp): Promise<void> {
  await waitFor(() => expect(tab(view, name)).toHaveAttribute('aria-selected', 'true'));
}

describe('moving between the tabs of one agent', () => {
  test('keeps the header and the tab bar when a tab is chosen', async () => {
    landAt('/agents/researcher');
    serve();
    const view = mount();
    const before = await frame(view);

    await fireEvent.click(tab(view, /^Hooks/));
    await selected(view, /^Hooks/);

    expectSameFrame(view, before);
  });

  test('keeps them when a link or a control opens another tab', async () => {
    landAt('/agents/researcher/instructions');
    serve();
    const view = mount();
    const before = await frame(view);

    // A full navigation, as a link inside a tab or a toast's "View versions" makes, not a tab choice.
    router.navigate('/agents/researcher/settings');
    await view.findByLabelText('Step limit');

    expectSameFrame(view, before);
  });

  test('keeps them when a link returns to the address first opened after tabs were chosen', async () => {
    landAt('/agents/researcher');
    serve();
    const view = mount();
    const before = await frame(view);

    await fireEvent.click(tab(view, /^Memory/));
    await selected(view, /^Memory/);
    router.navigate('/agents/researcher');
    await selected(view, /^Chats/);

    expectSameFrame(view, before);
  });

  test('does not ask for the agent list again', async () => {
    landAt('/agents/researcher');
    const served = serve();
    const view = mount();
    const before = await frame(view);
    await waitFor(() => expect(served.callsTo('bureau.agents.list').length).toBeGreaterThan(0));
    await quietFor(50);
    const asked = served.callsTo('bureau.agents.list').length;
    // Past the time the list stays fresh, so a page that mounted again would read it again.
    setSystemTime(new Date(Date.now() + 60_000));

    router.navigate('/agents/researcher/hooks');
    await selected(view, /^Hooks/);
    await quietFor(50);

    expect(served.callsTo('bureau.agents.list').length).toBe(asked);
    expectSameFrame(view, before);
  });
});

describe('a tab body that fails to render', () => {
  test('keeps the header and tabs, and another tab can be chosen and left again', async () => {
    landAt('/agents/researcher');
    serve();
    const view = mount();
    const before = await frame(view);
    const broken = spyOn(HOOKS_COPY.agentTab, 'emptyTitle').mockImplementation(() => {
      throw new Error('the hooks tab broke');
    });
    const reported = spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      await fireEvent.click(tab(view, /^Hooks/));
      await view.findByText(UNKNOWN_FAULT_TREATMENT.message);
      expectSameFrame(view, before);

      await fireEvent.click(tab(view, /^Chats/));
      await selected(view, /^Chats/);
      expect(view.queryByText(UNKNOWN_FAULT_TREATMENT.message)).toBeNull();
      expectSameFrame(view, before);

      broken.mockRestore();
      await fireEvent.click(tab(view, /^Hooks/));
      await view.findByText(HOOKS_COPY.agentTab.emptyTitle('Researcher'));
      expectSameFrame(view, before);
    } finally {
      broken.mockRestore();
      reported.mockRestore();
    }
  });
});

describe('moving from one agent to another', () => {
  test('shows nothing of the previous agent, in the header or in a tab', async () => {
    landAt('/agents/researcher/settings');
    serve();
    const view = mount();
    const before = await frame(view);
    const steps = await view.findByLabelText('Step limit');
    steps.focus();
    await fireEvent.input(steps, { target: { value: '20' } });
    await fireEvent.blur(steps);

    router.navigate('/agents/writer/settings');
    // The form holds a change, so leaving the agent asks first.
    const dialog = await view.findByRole('dialog', { name: settings.leave.title });
    await fireEvent.click(within(dialog).getByRole('button', { name: settings.leave.confirm }));

    await waitFor(() => expect(view.getByTestId('agent-header')).toHaveTextContent('Writer'));
    expect(view.getByTestId('agent-header')).not.toHaveTextContent('Researcher');
    expect(view.getByTestId('agent-header')).not.toBe(before.header);
    const next = (await view.findByLabelText('Step limit')) as HTMLInputElement;
    expect(next).not.toBe(steps);
    expect(next.value).toBe('');
    expect(document.activeElement).not.toBe(steps);
  });
});

describe('a Settings tab with changes', () => {
  test('keeps what was typed when a link to another tab is declined', async () => {
    landAt('/agents/researcher/settings');
    serve();
    const view = mount();
    const before = await frame(view);
    const steps = (await view.findByLabelText('Step limit')) as HTMLInputElement;
    await fireEvent.input(steps, { target: { value: '20' } });
    await fireEvent.blur(steps);

    router.navigate('/agents/researcher/hooks');
    const dialog = await view.findByRole('dialog', { name: settings.leave.title });
    await fireEvent.click(within(dialog).getByRole('button', { name: settings.leave.stay }));

    expect(view.queryByLabelText('Step limit')).toBe(steps);
    expect(steps.value).toBe('20');
    expectSameFrame(view, before);
  });

  test('keeps the header and tabs when the change is discarded for another tab', async () => {
    landAt('/agents/researcher/settings');
    serve();
    const view = mount();
    const before = await frame(view);
    const steps = await view.findByLabelText('Step limit');
    await fireEvent.input(steps, { target: { value: '20' } });
    await fireEvent.blur(steps);

    router.navigate('/agents/researcher/hooks');
    const dialog = await view.findByRole('dialog', { name: settings.leave.title });
    await fireEvent.click(within(dialog).getByRole('button', { name: settings.leave.confirm }));
    await selected(view, /^Hooks/);

    expectSameFrame(view, before);
  });
});
