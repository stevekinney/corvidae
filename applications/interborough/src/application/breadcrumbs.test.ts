/**
 * The top bar's breadcrumb trail (COR-1834, design row 06a) is built from the route table: each
 * leading part of the address a route matches gives that route's crumb, a parameter shows until
 * the page supplies its label, and the page itself is the last entry, without a link.
 */
import { render } from '@testing-library/svelte';
import { describe, expect, test } from 'bun:test';
import { createRawSnippet, tick } from 'svelte';

import { breadcrumbTrail } from './breadcrumbs.svelte.ts';
import Harness from './breadcrumbs.test-harness.svelte';
import { VIEW_COPY } from './copy/view-pages.ts';
import { routes } from './routes.ts';

const NONE = new Map<string, string>();

describe('the breadcrumb trail', () => {
  test('a page’s details are the popover its own entry opens, and no other entry has one (COR-2016)', () => {
    const popover = createRawSnippet(() => ({ render: () => '<p>Details</p>' }));
    const details = new Map([['/chats/chat-1', popover]]);
    const labels = new Map([['/chats/chat-1', 'Please refund order 4471']]);

    expect(breadcrumbTrail('/chats/chat-1', labels, routes, true, details)).toEqual([
      { label: 'Chat', href: '/chats' },
      { label: 'Please refund order 4471', popover },
    ]);
    // A page that is not the last entry, or has none, stays a plain label.
    expect(breadcrumbTrail('/chats/chat-1', labels, routes, true, new Map())).toEqual([
      { label: 'Chat', href: '/chats' },
      { label: 'Please refund order 4471' },
    ]);
    expect(
      breadcrumbTrail('/chats', labels, routes, true, new Map([['/chats/chat-1', popover]])),
    ).toEqual([{ label: 'Chat' }]);
  });

  test('an address no route owns links every part it does match, so “Not found” can follow', () => {
    expect(breadcrumbTrail('/runs', NONE, routes, false)).toEqual([
      { label: 'Runs', href: '/runs' },
    ]);
    expect(breadcrumbTrail('/nowhere', NONE, routes, false)).toEqual([]);
  });

  test('a page the missing thing belonged to reads Runs › Not found once the page says so', () => {
    const labels = new Map([['/runs/missing-run', 'Not found']]);
    expect(breadcrumbTrail('/runs/missing-run', labels)).toEqual([
      { label: 'Runs', href: '/runs' },
      { label: 'Not found' },
    ]);
  });

  test('a page that keeps an item open in its address adds it after its own entry, which then links back (COR-2022)', () => {
    const leaves = new Map([['/capabilities', 'Discover agents']]);
    expect(breadcrumbTrail('/capabilities', NONE, routes, true, new Map(), leaves)).toEqual([
      { label: 'Capabilities', href: '/capabilities' },
      { label: 'Discover agents' },
    ]);
    // Another page, or a page with no open item, is unchanged.
    expect(breadcrumbTrail('/agents', NONE, routes, true, new Map(), leaves)).toEqual([
      { label: 'Agents' },
    ]);
    expect(breadcrumbTrail('/capabilities', NONE, routes, true, new Map(), new Map())).toEqual([
      { label: 'Capabilities' },
    ]);
  });

  test('Connect tools reads Capabilities › Connect tools, the way back to Capabilities (rows 33a, 33b)', () => {
    expect(breadcrumbTrail('/capabilities/connect', NONE)).toEqual([
      { label: 'Capabilities', href: '/capabilities' },
      { label: 'Connect tools' },
    ]);
  });

  test('a top-level page is its view’s name alone', () => {
    expect(breadcrumbTrail('/agents', NONE)).toEqual([{ label: VIEW_COPY.agents.label }]);
    expect(breadcrumbTrail('/health', NONE)).toEqual([{ label: 'Health' }]);
  });

  test('each tab of an agent’s page is one level under the agent, and Chats is the agent alone', () => {
    expect(breadcrumbTrail('/agents/assistant-1', NONE)).toEqual([
      { label: 'Agents', href: '/agents' },
      { label: 'assistant-1' },
    ]);
    expect(breadcrumbTrail('/agents/assistant-1/access', NONE)).toEqual([
      { label: 'Agents', href: '/agents' },
      { label: 'assistant-1', href: '/agents/assistant-1' },
      { label: 'Access' },
    ]);
  });

  test('a nested page links each ancestor and shows a parameter until the page names it', () => {
    expect(breadcrumbTrail('/agents/assistant-1/memory', NONE)).toEqual([
      { label: 'Agents', href: '/agents' },
      { label: 'assistant-1', href: '/agents/assistant-1' },
      { label: 'Memory' },
    ]);
    const labels = new Map([['/agents/assistant-1', 'assistant']]);
    expect(breadcrumbTrail('/agents/assistant-1/memory', labels)).toEqual([
      { label: 'Agents', href: '/agents' },
      { label: 'assistant', href: '/agents/assistant-1' },
      { label: 'Memory' },
    ]);
  });

  test('a literal segment wins over a parameter, as the route table orders them', () => {
    expect(breadcrumbTrail('/agents/new', NONE)).toEqual([
      { label: 'Agents', href: '/agents' },
      { label: 'New agent' },
    ]);
    expect(breadcrumbTrail('/workflows/digest/runs', NONE)).toEqual([
      { label: 'Workflows', href: '/workflows' },
      { label: 'digest', href: '/workflows/digest' },
      { label: 'Runs' },
    ]);
  });

  test('decodes a parameter, and leaves out what no route names', () => {
    expect(breadcrumbTrail('/runs/run%20one', NONE)).toEqual([
      { label: 'Runs', href: '/runs' },
      { label: 'run one' },
    ]);
    expect(breadcrumbTrail('/nowhere/at/all', NONE)).toEqual([]);
    expect(breadcrumbTrail('/', NONE)).toEqual([]);
  });

  test('every route that renders a page names its crumb, and only Home, at the root, has none', () => {
    for (const route of routes) {
      expect(route.crumb === undefined, route.pattern).toBe(
        route.redirect !== undefined || route.pattern === '/',
      );
    }
  });

  test('every crumb of every route renders, from the route table’s own patterns', () => {
    for (const route of routes.filter((candidate) => candidate.crumb !== undefined)) {
      const path = route.pattern.replaceAll(/:([A-Za-z]+)/g, 'sample');
      const trail = breadcrumbTrail(path, NONE);
      const last = trail.at(-1);
      const crumb = route.leafCrumb ?? route.crumb;
      expect(last?.label, route.pattern).toBe(typeof crumb === 'string' ? crumb : 'sample');
      expect(last?.href, route.pattern).toBeUndefined();
    }
  });

  test('Internal workflows keeps a one-segment path and reads Workflows › Internal, the parent linking to /workflows', () => {
    expect(breadcrumbTrail('/internal-workflows', NONE)).toEqual([
      { label: 'Workflows', href: '/workflows' },
      { label: 'Internal' },
    ]);
    // An address that is not that page is not led by its parent.
    expect(breadcrumbTrail('/workflows', NONE)).toEqual([{ label: 'Workflows' }]);
  });

  test('General is the last crumb of the one-segment settings path', () => {
    expect(breadcrumbTrail('/settings', NONE)).toEqual([
      { label: 'Settings', href: '/settings' },
      { label: 'General' },
    ]);
    expect(breadcrumbTrail('/settings/models', NONE).map((crumb) => crumb.label)).toEqual([
      'Settings',
      'Models',
    ]);
  });

  test('a Settings section can end the trail at Settings when its select names the section', () => {
    for (const path of ['/settings', '/settings/plugins']) {
      expect(breadcrumbTrail(path, NONE, routes, true, new Map(), new Map([[path, null]]))).toEqual(
        [{ label: 'Settings' }],
      );
    }
  });

  test('a mounted page supplies its label, and the parameter returns when it unmounts', async () => {
    const path = '/agents/assistant-2/memory';
    const view = render(Harness, { props: { path: '/agents/assistant-2', label: undefined } });
    await tick();
    expect(breadcrumbTrail(path)[1]?.label).toBe('assistant-2');
    await view.rerender({ path: '/agents/assistant-2', label: 'Assistant' });
    await tick();
    expect(breadcrumbTrail(path)[1]?.label).toBe('Assistant');
    view.unmount();
    expect(breadcrumbTrail(path)[1]?.label).toBe('assistant-2');
  });
});
