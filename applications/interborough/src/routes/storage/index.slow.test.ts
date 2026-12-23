import { HttpClient } from '@lostgradient/weft';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { STORAGE_COPY } from '~/src/application/copy/settings.ts';
import ToastHost from '~/src/application/toast-host.svelte';
import StorageRouteHarness from './storage-route-test-harness.test-harness.svelte';
import { serveStorage } from './storage-server.test-support.ts';

const BUREAU = ['settings', 'skill:'];

let server: ReturnType<typeof serveStorage> | undefined;

beforeEach(() => {
  render(ToastHost);
});

afterEach(() => {
  cleanup();
  server?.restore();
  server = undefined;
});

const client = () => new HttpClient({ baseUrl: 'http://localhost:7233' });

const KEYS = {
  'app:config': '{"theme":"dark","retries":3,"nested":{"a":1}}',
  'app:notes': 'plain text note',
  'cache:rates': '{"usd":1}',
  'skill:summarize': '{"name":"summarize"}',
  'wf:order-1': '{"state":"running"}',
  settings: '{"locked":false}',
};

/** Opens the page over `keys` and waits for the table. */
async function open(
  options: Partial<Parameters<typeof serveStorage>[0]> = {},
  scopes?: readonly string[],
  watchInterval?: number,
) {
  server = serveStorage({ keys: KEYS, bureauPrefixes: BUREAU, ...options });
  const view = render(StorageRouteHarness, {
    props: {
      client: client(),
      ...(scopes === undefined ? {} : { scopes }),
      ...(watchInterval === undefined ? {} : { watchInterval }),
    },
  } as never);
  return view;
}

/** What `open` hands back: the rendered page and its queries. */
type View = Awaited<ReturnType<typeof open>>;

/** The table row of `key`: a row is named by the whole key, though it may show the key shortened. */
const rowOf = (view: View, key: string): HTMLElement => {
  const row = [...view.container.querySelectorAll<HTMLElement>('[data-cinder-row-id]')].find(
    (candidate) => candidate.getAttribute('data-cinder-row-id') === key,
  );
  if (!row) throw new Error(`No row for ${key}`);
  return row;
};

async function select(view: View, key: string): Promise<HTMLElement> {
  await waitFor(() => expect(rowOf(view, key)).toBeDefined());
  await fireEvent.click(rowOf(view, key));
  return view.findByTestId('storage-key');
}

describe('the selected key', () => {
  test('shows a very large value as its first 64 KB, and Copy value still copies all of it', async () => {
    const line = '2026-11-02 09:00:02 server started\n';
    const log = line.repeat(70_000);
    const view = await open({ keys: { ...KEYS, 'log:server': log } });
    const pane = within(await select(view, 'log:server'));
    await pane.findByText('Value, text, 2.3 MB');

    expect(pane.getByTestId('storage-text-note').textContent).toBe(
      'Showing the first 64\u00a0KB. Copy value copies all 2.3\u00a0MB. This value isn’t JSON, so there is no Fields or JSON switch.',
    );
    expect(pane.queryByRole('radio', { name: STORAGE_COPY.detail.jsonSwitch })).toBeNull();
    const written: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          written.push(text);
        },
      },
    });
    await fireEvent.click(pane.getByRole('button', { name: STORAGE_COPY.detail.copyValue }));
    await waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]).toBe(log);
  });
});
