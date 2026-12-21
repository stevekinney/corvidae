/// <reference lib="dom" />
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { flushSync } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';
import type {
  ModelConnectionPresentation,
  ModelConnectionStatus,
} from './model-connection-picker.types.ts';

setupHappyDom();

const { cleanup, fireEvent, render } = await import('@testing-library/svelte');
const { default: ModelConnectionPicker } = await import('./model-connection-picker.svelte');

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function connection(
  id: string,
  status: ModelConnectionStatus,
  overrides: Partial<ModelConnectionPresentation> = {},
): ModelConnectionPresentation {
  return {
    id,
    providerName: 'Provider',
    accountLabel: `${id}@example.com`,
    status,
    models: [
      { id: `${id}-large`, label: 'Large' },
      { id: `${id}-small`, label: 'Small' },
    ],
    ...overrides,
  };
}

const connected = { kind: 'connected' } as const;

function radios(container: Element): HTMLInputElement[] {
  return [...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
}

describe('model connection picker', () => {
  test('gives every state its own name and says why its models are unavailable', () => {
    const states: ModelConnectionStatus[] = [
      connected,
      { kind: 'disconnected' },
      { kind: 'pending' },
      { kind: 'denied', reason: 'not-granted' },
      { kind: 'refresh-failed', failure: 'unreachable' },
    ];
    const connections = [
      ...states.map((status) => connection(status.kind, status)),
      connection('empty', connected, { models: [] }),
    ];
    const { container } = render(ModelConnectionPicker, {
      label: 'Models',
      connections,
      onSelect: () => {},
    });

    const groups = [...container.querySelectorAll('[data-connection]')];
    expect(new Set(groups.map((group) => group.getAttribute('aria-label'))).size).toBe(6);
    for (const status of states.slice(1)) {
      const group = container.querySelector(`[data-connection="${status.kind}"]`)!;
      expect(radios(group).every((radio) => radio.disabled)).toBe(true);
      expect(group.textContent).toContain('can’t be chosen until');
    }
    expect(container.querySelector('[data-connection="empty"]')!.textContent).toContain(
      'This account offers no models.',
    );
  });

  test('reports one selection per activation, with the account that was chosen', async () => {
    const onSelect = mock();
    const { container } = render(ModelConnectionPicker, {
      label: 'Models',
      connections: [connection('work', connected), connection('home', connected)],
      onSelect,
    });
    const [, , homeLarge] = radios(container);

    await fireEvent.click(homeLarge!);

    expect(onSelect.mock.calls).toEqual([[{ connectionId: 'home', modelId: 'home-large' }]]);
  });

  test('keeps the host’s selection checked when the host does not accept a new one', async () => {
    const { container } = render(ModelConnectionPicker, {
      label: 'Models',
      connections: [connection('work', connected), connection('home', connected)],
      selected: { connectionId: 'work', modelId: 'work-small' },
      onSelect: () => {},
    });

    await fireEvent.click(radios(container)[2]!);
    await Promise.resolve();
    flushSync();

    expect(radios(container).map((radio) => radio.checked)).toEqual([false, true, false, false]);
  });

  test('keeps an unavailable or unlisted selection in sight without choosing another', () => {
    const onSelect = mock();
    const { container, rerender } = render(ModelConnectionPicker, {
      label: 'Models',
      connections: [connection('work', connected)],
      selected: { connectionId: 'work', modelId: 'gone', label: 'Retired model' },
      onSelect,
    });

    const checked = radios(container).filter((radio) => radio.checked);
    expect(checked.map((radio) => [radio.value, radio.disabled])).toEqual([['gone', true]]);
    expect(container.textContent).toContain('Retired model');
    expect(container.textContent).toContain('no longer offered');

    void rerender({ selected: { connectionId: 'removed', modelId: 'gone' } });
    flushSync();

    expect(radios(container).some((radio) => radio.checked)).toBe(false);
    expect(container.textContent).toContain('connection that is no longer listed');
    expect(onSelect).not.toHaveBeenCalled();
  });

  test('cannot emit a selection from an unavailable row or a read-only picker', async () => {
    const onSelect = mock();
    const unavailable = render(ModelConnectionPicker, {
      label: 'Models',
      connections: [
        connection('work', connected, {
          models: [{ id: 'off', label: 'Off', unavailableReason: 'Turned off by your team.' }],
        }),
      ],
      onSelect,
    });
    await fireEvent.click(radios(unavailable.container)[0]!);
    expect(unavailable.container.textContent).toContain('Turned off by your team.');
    expect(onSelect).not.toHaveBeenCalled();
    cleanup();

    const readOnly = render(ModelConnectionPicker, {
      label: 'Models',
      connections: [connection('work', connected)],
    });
    expect(radios(readOnly.container).every((radio) => radio.disabled)).toBe(true);
    expect(readOnly.container.textContent).toContain('not change the choice');
  });

  test('offers only the permitted actions, and only to a host that takes them', async () => {
    const onAction = mock();
    const connections = [
      connection('work', connected, { actions: [{ id: 'sign-out', label: 'Sign out' }] }),
    ];
    const { container, getByRole } = render(ModelConnectionPicker, {
      label: 'Models',
      connections,
      onAction,
    });

    await fireEvent.click(
      getByRole('button', { name: 'Sign out, Provider, work@example.com' }),
    );
    expect(onAction.mock.calls).toEqual([['work', 'sign-out']]);
    expect(container.querySelectorAll('button')).toHaveLength(1);
    cleanup();

    const readOnly = render(ModelConnectionPicker, { label: 'Models', connections });
    expect(readOnly.container.querySelector('button')).toBeNull();
  });

  test('renders an untrusted label as text', () => {
    const hostile = '<img src="x" onerror="alert(1)">';
    const { container } = render(ModelConnectionPicker, {
      label: 'Models',
      connections: [
        connection('work', connected, {
          accountLabel: hostile,
          models: [{ id: 'one', label: hostile }],
        }),
      ],
    });

    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain(hostile);
  });
});
