/**
 * The "Or chat with" row of a new chat leaves out the agent the chat is with and an agent a plugin
 * hides from Chat (COR-2233).
 */
import { cleanup, render } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { AgentSummary } from '~/src/lib/bureau-client.ts';
import { AGENT } from '~/src/lib/route-component.test-support.ts';
import NewChatChoices from './new-chat-choices.svelte';

afterEach(cleanup);

const agents = [
  { ...AGENT, name: 'tool-runner', displayName: 'Tool runner' },
  { ...AGENT, name: 'bookkeeper', displayName: 'Bookkeeper' },
  { ...AGENT, name: 'demo:internal', displayName: 'Internal', visibility: 'hidden' },
] as unknown as AgentSummary[];

describe('a list of agents that continues past the scroll box', () => {
  type Callback = (entries: Partial<IntersectionObserverEntry>[]) => void;
  const observers: { callback: Callback; observed: Element[]; disconnected: boolean }[] = [];
  const original = globalThis.IntersectionObserver;

  beforeEach(() => {
    observers.length = 0;
    globalThis.IntersectionObserver = class {
      readonly record: (typeof observers)[number];
      constructor(callback: Callback) {
        this.record = { callback, observed: [], disconnected: false };
        observers.push(this.record);
      }
      observe(element: Element) {
        this.record.observed.push(element);
      }
      unobserve() {}
      disconnect() {
        this.record.disconnected = true;
      }
      takeRecords() {
        return [];
      }
    } as unknown as typeof IntersectionObserver;
  });

  afterEach(() => {
    globalThis.IntersectionObserver = original;
  });

  const props = {
    agents,
    selected: 'tool-runner',
    blocked: false,
    onChoose: () => {},
    onExample: () => {},
  };

  test('tells the page while the last agent is cut off, and draws no cue over the choices itself', async () => {
    const said: boolean[] = [];
    const { getByTestId, queryByRole } = render(NewChatChoices, {
      props: { ...props, onMoreChange: (more: boolean) => said.push(more) },
    } as never);
    const last = getByTestId('other-agents').querySelector('[data-agent]:last-of-type')!;

    // The last agent is watched.
    const live = observers.filter((record) => !record.disconnected);
    expect(live.some((record) => record.observed.includes(last))).toBe(true);

    // Cut off by the end of the scroll box: the page is told, so it can say so outside the box.
    for (const record of live) record.callback([{ isIntersecting: true, intersectionRatio: 0.4 }]);
    expect(said.at(-1)).toBe(true);
    // Whole in view again: the page is told that too.
    for (const record of live) record.callback([{ isIntersecting: true, intersectionRatio: 1 }]);
    expect(said.at(-1)).toBe(false);
    // The cue is never drawn among the choices, where it covered them.
    expect(queryByRole('button', { name: 'More agents' })).toBeNull();
  });

  test('marks an agent the end of the box cuts in half, and clears it once it is whole', () => {
    const { getByTestId } = render(NewChatChoices, {
      props: { ...props, selected: undefined },
    } as never);
    const last = getByTestId('other-agents').querySelector<HTMLElement>(
      '[data-agent]:last-of-type',
    )!;
    const watcher = observers.find((record) => record.observed.length > 1 && !record.disconnected)!;
    const entry = (
      bottom: number,
      intersectionRatio: number,
    ): Partial<IntersectionObserverEntry> => ({
      target: last,
      rootBounds: new DOMRectReadOnly(0, 0, 320, 100),
      boundingClientRect: new DOMRectReadOnly(0, bottom - 20, 100, 20),
      intersectionRatio,
    });

    watcher.callback([entry(110, 0.5)]);
    expect(last.hasAttribute('data-clipped')).toBe(true);
    watcher.callback([entry(90, 1)]);
    expect(last.hasAttribute('data-clipped')).toBe(false);
  });
});

describe('the other agents a new chat offers', () => {
  test('are not a hidden agent', () => {
    const { getByTestId } = render(NewChatChoices, {
      props: {
        agents,
        selected: 'tool-runner',
        blocked: false,
        onChoose: () => {},
        onExample: () => {},
      },
    } as never);

    const row = getByTestId('other-agents').textContent ?? '';
    expect(row).toContain('Bookkeeper');
    expect(row).not.toContain('Internal');
  });

  test('are every agent Chat offers when none is selected, still without a hidden one', () => {
    const { getByTestId } = render(NewChatChoices, {
      props: {
        agents,
        selected: undefined,
        blocked: false,
        onChoose: () => {},
        onExample: () => {},
      },
    } as never);

    const row = getByTestId('other-agents').textContent ?? '';
    expect(row).toContain('Tool runner');
    expect(row).toContain('Bookkeeper');
    expect(row).not.toContain('Internal');
  });
});
