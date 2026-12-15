/**
 * Every route says what kind of page it is, which sets its width (COR-1834, design row 17f): a
 * page's width follows its kind, not its area, so the shell's outlet tells Cinder's reading column
 * and no page decides it for itself. There is one density everywhere (design row 02y), so a view
 * declares none.
 */
import { describe, expect, test } from 'bun:test';

import { routes } from './routes.ts';
import { PAGE_KINDS, pageWidth, VIEW_NAMES, VIEW_WIDTHS, VIEWS } from './views.ts';

/** The width the outlet gives the route with `pattern`. */
function widthOf(pattern: string): string {
  const route = routes.find((candidate) => candidate.pattern === pattern);
  if (route === undefined) throw new Error(`no route ${pattern}`);
  return pageWidth(route.kind);
}

describe('the views', () => {
  test('declare no density: one density everywhere', () => {
    for (const name of VIEW_NAMES) {
      expect(Object.keys(VIEWS[name]), name).not.toContain('density');
    }
  });
});

describe('page width by kind of page', () => {
  test('a list, a list with detail and a table share one frame, an editor and the overview take the outlet, and a form and prose read', () => {
    expect(PAGE_KINDS.map((kind) => [kind, pageWidth(kind)])).toEqual([
      ['list', 'content'],
      ['list-detail', 'content'],
      ['panes', 'panes'],
      ['table', 'content'],
      ['editor', 'full'],
      ['overview', 'full'],
      ['form', 'reading'],
      ['reading', 'reading'],
    ]);
  });

  test('every route says its kind, and its width is that kind’s', () => {
    for (const route of routes) {
      expect(PAGE_KINDS, route.pattern).toContain(route.kind);
      expect(VIEW_WIDTHS, route.pattern).toContain(pageWidth(route.kind));
    }
  });

  test('one area holds pages of more than one width, so the width is not the area’s', () => {
    // The record catalogues and their details share the content frame; their editors use the outlet.
    for (const pattern of ['/agents', '/workflows', '/runs', '/schedules', '/goals']) {
      expect(widthOf(pattern), pattern).toBe('content');
    }
    expect(widthOf('/goals/:goal')).toBe('content');
    expect(widthOf('/schedules/:schedule')).toBe('content');
    expect(widthOf('/agents/new')).toBe('full');
    expect(widthOf('/agents/:agent/edit')).toBe('full');
    // A run's setup is a form in the reading column, beside the wide run page of the same workflow.
    expect(widthOf('/workflows/:workflow/run')).toBe('reading');
    expect(widthOf('/workflows/:workflow/runs/:run')).toBe('content');
  });

  test('gives every tab of an agent’s page one width and view, so the header does not move between tabs', () => {
    const detail = routes.find((route) => route.pattern === '/agents/:agent');
    for (const tab of ['instructions', 'access', 'hooks', 'memory', 'settings']) {
      const pattern = `/agents/:agent/${tab}`;
      expect(widthOf(pattern), pattern).toBe('content');
      expect(routes.find((route) => route.pattern === pattern)?.view, pattern).toBe(detail?.view);
    }
    expect(widthOf('/agents/:agent')).toBe('content');
  });

  test('the operator tables share the content frame and every settings section has the page to itself, its navigation beside one column', () => {
    for (const pattern of [
      '/capabilities',
      '/runs/:run',
      '/workflows/:workflow/runs/:run',
      '/health',
      '/health/workers',
      '/health/storage',
      '/settings/api-reference',
      '/health/audit',
    ]) {
      expect(widthOf(pattern), pattern).toBe('content');
    }
    expect(widthOf('/settings')).toBe('full');
    expect(widthOf('/settings/models')).toBe('full');
    expect(widthOf('/settings/allowed-models')).toBe('full');
    // Plugins is a list with its detail, so it takes the content frame; Settings' own reading measure
    // (`settings-frame.svelte`) holds every section's column to one edge inside either width.
    expect(widthOf('/settings/plugins')).toBe('content');
    expect(widthOf('/settings/data-and-retention')).toBe('full');
    // The chat list sits beside the open chat and each pane carries its own inset, so every chat
    // route is the whole page as panes, which the outlet does not pad.
    for (const pattern of ['/chats', '/chats/new', '/chats/:chat']) {
      expect(widthOf(pattern), pattern).toBe('panes');
    }
    expect(widthOf('/hooks')).toBe('content');
  });
});
