/**
 * The start picker reads the engine's workflows, so `/runs` tells a caller without
 * `workflows:read` so, in the words copy.ts holds, instead of sending them to a form the engine
 * would refuse.
 */
import { HttpClient } from '@lostgradient/weft';
import { cleanup, render } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';

import { VIEW_COPY } from '~/src/application/copy/view-pages.ts';
import RouteOutletHarness from '~/src/application/shell/route-outlet.test-harness.svelte';
import {
  emptyBureauWorld,
  installBureauWorld,
  type BureauWorldStub,
} from '~/src/lib/bureau-world.test-support.ts';
import { landAt } from '~/src/lib/route-component.test-support.ts';

let stub: BureauWorldStub | undefined;
afterEach(() => {
  cleanup();
  stub?.restore();
  stub = undefined;
});

function open(path: string) {
  stub = installBureauWorld(emptyBureauWorld());
  stub.on('bureau.goals.list', () => ({ goals: [], nextOffset: null }));
  stub.on('bureau.contexts.list', () => ({ contexts: [], nextOffset: null }));
  stub.on('bureau.agents.list', () => ({ agents: [] }));
  landAt(path);
  return render(RouteOutletHarness, {
    props: { client: new HttpClient({ baseUrl: 'http://localhost/api' }), scopes: [] },
  } as never);
}

describe('the start picker for a caller who may not read the engine', () => {
  test('/runs/new links to the current scopes', async () => {
    const view = open('/runs/new');

    await view.findByRole('heading', { level: 1, name: VIEW_COPY.runs.forbidden.title });
    expect(view.getByRole('link', { name: 'Back to Home' })).not.toBeNull();
    expect(view.queryByText(/workflows:read/)).toBeNull();
  });
});
