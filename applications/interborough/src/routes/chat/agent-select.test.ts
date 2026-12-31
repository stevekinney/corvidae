/**
 * The agent picker at the top of a new chat's composer (design row 24v): an agent with no
 * description shows its name and, muted beside it, that it has none.
 */
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import type { AgentSummary } from '~/src/lib/bureau-client.ts';
import { openListbox } from '~/src/lib/listbox.test-support.ts';
import { AGENT } from '~/src/lib/route-component.test-support.ts';
import AgentSelect from './agent-select.svelte';

afterEach(cleanup);

describe('the agent picker', () => {
  test('says "no description" beside the name of an agent that has none, and shows the sentence of one that has', async () => {
    const agents = [
      {
        ...AGENT,
        name: 'tool-runner',
        displayName: 'Tool runner',
        description: 'Looks orders up.',
      },
      { ...AGENT, name: 'nightly-archiver', displayName: 'Nightly archiver', description: null },
    ] as unknown as AgentSummary[];
    const { container } = render(AgentSelect, {
      props: { agents, value: 'tool-runner', providerConnected: true, onChange: () => {} },
    } as never);

    const rows = await openListbox(container, 'weft-chat-agent');

    const text = (name: string) =>
      rows.find((row) => row.textContent?.includes(name))?.textContent?.replaceAll(/\s+/g, ' ');
    expect(text('Tool runner')).toContain('Looks orders up.');
    expect(text('Nightly archiver')).toContain('no description');
  });

  test('says which agents wait for a provider, and one on a paired Worker is none of them', async () => {
    const agents = [
      { ...AGENT, name: 'runner', displayName: 'Runner', media: {} },
      { ...AGENT, name: 'reader', displayName: 'Reader', media: {}, worker: true },
      { ...AGENT, name: 'script', displayName: 'Script', media: null },
    ] as unknown as AgentSummary[];
    const { container } = render(AgentSelect, {
      props: { agents, value: 'reader', providerConnected: false, onChange: () => {} },
    } as never);
    const rows = await openListbox(container, 'weft-chat-agent');
    const noted = rows.filter((row) => row.querySelector('.cinder-select__option-note') !== null);
    expect(noted.map((row) => row.textContent?.includes('Runner'))).toEqual([true]);
  });

  test('leaves out an agent a plugin hides from Chat, unless the chat is already with it (COR-2233)', async () => {
    const agents = [
      { ...AGENT, name: 'tool-runner', displayName: 'Tool runner', description: 'Looks.' },
      { ...AGENT, name: 'bookkeeper', displayName: 'Bookkeeper', visibility: 'hidden' },
    ] as unknown as AgentSummary[];
    const names = async (value: string) => {
      cleanup();
      const { container } = render(AgentSelect, {
        props: { agents, value, providerConnected: true, onChange: () => {} },
      } as never);
      const rows = await openListbox(container, 'weft-chat-agent');
      return rows.map((row) => row.textContent?.replaceAll(/\s+/g, ' ') ?? '');
    };

    const fresh = await names('tool-runner');
    expect(fresh.some((row) => row.includes('Tool runner'))).toBe(true);
    expect(fresh.some((row) => row.includes('Bookkeeper'))).toBe(false);

    const withHidden = await names('bookkeeper');
    expect(withHidden.some((row) => row.includes('Bookkeeper'))).toBe(true);
  });

  test('shows disabled plugin agents under Unavailable and keeps their one confirmed recovery link outside the listbox (COR-2023 rows 23v–w)', async () => {
    const changes: string[] = [];
    const enabled: string[] = [];
    const unavailable = [
      {
        id: 'demo:release-helper',
        source: 'code',
        state: 'unavailable',
        unavailable: { code: 'plugin-disabled', message: 'Plugin Demo is disabled' },
        name: 'release-helper',
        description: 'Drafts release notes.',
        a2a: false,
        hash: null,
        problem: null,
      },
      {
        id: 'demo:changelog-writer',
        source: 'code',
        state: 'unavailable',
        unavailable: { code: 'plugin-disabled', message: 'Plugin Demo is disabled' },
        name: 'changelog-writer',
        description: 'Writes customer changelogs.',
        a2a: false,
        hash: null,
        problem: null,
      },
      {
        id: 'demo:internal',
        source: 'code',
        state: 'unavailable',
        unavailable: { code: 'plugin-disabled', message: 'Plugin Demo is disabled' },
        visibility: 'hidden',
        name: 'internal',
        description: 'Runs only from a workflow.',
        a2a: false,
        hash: null,
        problem: null,
      },
    ] as const;
    const { container } = render(AgentSelect, {
      props: {
        agents: [{ ...AGENT, name: 'tool-runner', displayName: 'Tool runner' }],
        value: 'tool-runner',
        providerConnected: true,
        unavailableAgents: unavailable,
        onEnablePlugin: (plugin: string) => enabled.push(plugin),
        onChange: (agent: string) => changes.push(agent),
      },
    } as never);

    const rows = await openListbox(container, 'weft-chat-agent');
    expect(rows.map((row) => row.textContent?.replaceAll(/\s+/g, ' '))).toEqual([
      expect.stringContaining('Tool runner'),
      expect.stringContaining('Release helper Plugin Demo is disabled'),
      expect.stringContaining('Changelog writer Plugin Demo is disabled'),
    ]);
    expect(rows.slice(1).every((row) => row.getAttribute('aria-disabled') === 'true')).toBe(true);
    expect(rows.some((row) => row.textContent?.includes('Internal'))).toBe(false);
    expect(document.body.querySelector('.cinder-_option-group__label')?.textContent).toBe(
      'Unavailable',
    );

    // Disabled rows can receive the active cursor for their reason, but neither pointer nor Enter
    // can choose them.
    await fireEvent.click(rows[1]!);
    await fireEvent.keyDown(container.querySelector('#weft-chat-agent')!, { key: 'ArrowDown' });
    await fireEvent.keyDown(container.querySelector('#weft-chat-agent')!, { key: 'Enter' });
    expect(changes).toEqual([]);

    const link = document.body.querySelector<HTMLAnchorElement>('.cinder-select__footer a')!;
    expect(link.textContent).toBe('Enable the Demo plugin and restart');
    expect(document.body.querySelector('[role="listbox"]')?.contains(link)).toBe(false);
    await fireEvent.click(link);
    expect(enabled).toEqual(['demo']);
  });
});
