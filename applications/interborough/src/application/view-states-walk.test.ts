/**
 * Every view in every state it is driven into from its own address, walked in-process: the page's
 * words and structure in its loading, empty, error and forbidden states. The real pages render
 * through the route outlet over a stubbed `fetch` that answers the view's probe the way the server
 * would (slowly for loading, with nothing for empty, a 500 for an error, a 403 for forbidden) and
 * answers every other read with nothing.
 *
 * The browser spec `tests/e2e/15-view-states.spec.ts` opens the same table
 * (`view-states.test-support.ts`) against the real host, and keeps what only a browser has: axe on
 * the rendered colours, the measure of a bounded list, and that no state scrolls sideways.
 */
import { HttpClient } from '@lostgradient/weft';
import { cleanup, render, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

import { faultTitle } from '~/src/lib/faults.ts';
import { installFetchImplementation } from '~/src/lib/live-source/fetch.test-support.ts';
import { router } from '~/src/lib/router.svelte.ts';
import { AUTHORIZATION_SCOPES, type AuthorizationScope } from '~/src/lib/scopes.svelte.ts';
import { HEALTH_TITLE } from '~/src/routes/health/health-copy.ts';
import { AGENT_EDITOR_COPY, AGENTS_COPY } from './copy/agents.ts';
import { SETTINGS_COPY } from './copy/settings.ts';
import { TASK_COPY } from './copy/tasks.ts';
import { VIEW_COPY } from './copy/view-pages.ts';
import { RETRY_LABEL } from './copy/views.ts';
import Harness from './shell/route-outlet.test-harness.svelte';
import {
  jsonRpcBody,
  VIEW_STATE_PATHS,
  viewStateProbe,
  viewStatesOf,
  type ViewStateOutcome,
} from './view-states.test-support.ts';
import { VIEW_NAMES, VIEWS, type ViewName } from './views.ts';

function testWindow(): Window {
  if (!(window instanceof Window)) throw new Error('expected a happy-dom test window');
  return window;
}

let restore: (() => void) | undefined;
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  restore?.();
  restore = undefined;
  testWindow().happyDOM.setViewport({ width: 1024, height: 768 });
});

/** What every read answers when the host holds nothing; each reader takes only its own field. */
const NOTHING = {
  items: [],
  total: 0,
  tasks: [],
  nextPageToken: null,
  goals: [],
  contexts: [],
  agents: [],
  definitions: [],
  hooks: [],
  reviews: [],
  waits: [],
  results: [],
  checks: [],
  schedules: [],
  workflows: [],
  files: [],
  tools: [],
  models: [],
  skills: [],
  sources: [],
  plugins: [],
  providers: [],
  records: [],
  nextOffset: null,
  nextCursor: null,
  configurationRevision: null,
};

/**
 * A host that answers the view's probe as the server would for `outcome`, and every other read
 * with nothing. A held probe never answers, so the page stays loading for as long as it is open.
 */
function serve(view: ViewName, outcome: ViewStateOutcome): void {
  const probe = view === 'health' ? undefined : viewStateProbe(view);
  restore = installFetchImplementation(async (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      'http://localhost',
    );
    const body = typeof init?.body === 'string' ? init.body : '';
    if (probe?.matches(url, body)) {
      switch (outcome) {
        case 'loading':
          return new Promise<Response>(() => undefined);
        case 'empty':
          return Response.json(
            jsonRpcBody(body === '' ? null : body, probe.emptyFor?.(body) ?? probe.empty),
          );
        case 'error':
          return Response.json({ error: 'The server broke.' }, { status: 500 });
        case 'forbidden':
          return Response.json({ error: 'Forbidden' }, { status: 403 });
        case 'ready':
          break;
      }
    }
    if (body !== '') {
      const call = JSON.parse(body) as { id?: unknown; method?: unknown };
      // The engine ends its pages with no `nextOffset` at all, the Bureau with `null`: a `null`
      // would send the engine's reader for another page forever.
      const { nextOffset: _bureauEnd, ...engine } = NOTHING;
      const method = typeof call.method === 'string' ? call.method : '';
      return Response.json({
        jsonrpc: '2.0',
        id: call.id,
        result: method.startsWith('weft.') ? engine : NOTHING,
      });
    }
    return Response.json(NOTHING);
  });
}

function landAt(path: string, width: number): void {
  const window = testWindow();
  window.happyDOM.setViewport({ width, height: 900 });
  window.happyDOM.setURL('http://localhost/');
  router.navigate(path, { replace: true });
}

/** The page's text, as a person reads it: runs of white space are one space. */
const text = (element: Element): string => (element.textContent ?? '').replace(/\s+/g, ' ').trim();

/**
 * The accessible name of `element`: its `aria-label`, the text of what `aria-labelledby` names or
 * a `<label for>` names, or else its text. The walk reads names this way, and not through Testing
 * Library's role queries, which compute every element's styles and take seconds a query on a page
 * this size in happy-dom.
 */
function accessibleName(element: Element): string {
  const label = element.getAttribute('aria-label');
  if (label !== null) return label.trim();
  const labelledBy = element.getAttribute('aria-labelledby');
  if (labelledBy !== null)
    return labelledBy
      .split(/\s+/)
      .map((id) => document.getElementById(id))
      .filter((node) => node !== null)
      .map((node) => text(node))
      .join(' ');
  if (element.id !== '') {
    const owner = document.querySelector(`label[for="${element.id}"]`);
    if (owner !== null) return text(owner);
  }
  return text(element);
}

/** Whether `element` is out of the accessibility tree: hidden, or inside something hidden. */
function hidden(element: Element): boolean {
  return element.closest('[hidden], [aria-hidden="true"], [inert]') !== null;
}

/** The elements under `root` that match `selector`, are in the accessibility tree, and are named `name`. */
function named(root: Element, selector: string, name?: string): Element[] {
  return [...root.querySelectorAll(selector)].filter(
    (element) => !hidden(element) && (name === undefined || accessibleName(element) === name),
  );
}

const HEADING = (level: number) => `h${level}, [role="heading"][aria-level="${level}"]`;

/** The one element under `root` matching `selector` and named `name`, or a failure saying which. */
function one(root: Element, selector: string, name: string): Element {
  const found = named(root, selector, name);
  if (found.length !== 1)
    throw new Error(`expected one ${selector} named “${name}”, found ${found.length}`);
  return found[0]!;
}

/** The one level-one heading of the view's frame. */
function onlyPageHeading(frame: HTMLElement): Element {
  const headings = named(frame, HEADING(1));
  expect(headings).toHaveLength(1);
  return headings[0]!;
}

/**
 * What the page says under its own header for a view that owns its states on its list's address
 * (`ownsStatesOnPatterns`): the words of its failed and first-use states, which are not the frame's.
 */
const OWN_STATE_TITLES: Readonly<
  Partial<Record<ViewName, { readonly error: string; readonly empty: string }>>
> = {
  agents: { error: VIEW_COPY.agents.error.title, empty: AGENTS_COPY.empty.title },
  runs: { error: TASK_COPY.list.loadFailed.title, empty: TASK_COPY.empty.title },
};

/**
 * The page heading the frame keeps above a view's loading and failed states, or `undefined` when the
 * state's own title is the page's heading: the view's `header` or `headerByPattern` for its path, and
 * Health's heading over a Health tab's failure, which the frame draws inside Health's tabs.
 */
function frameHeaderOf(view: ViewName, outcome: ViewStateOutcome): string | undefined {
  if (outcome === 'error' && (view === 'storage' || view === 'health')) return HEALTH_TITLE;
  const copy = VIEW_COPY[view];
  return copy.headerByPattern?.[VIEW_STATE_PATHS[view]] ?? copy.header;
}

/** Whether the page at the view's path draws this state itself (`pageOwnsLoadingOn`, `pageOwnsFailureOn`). */
function pageOwnsStateOnRoute(view: ViewName, outcome: ViewStateOutcome): boolean {
  const patterns =
    outcome === 'loading'
      ? VIEWS[view].pageOwnsLoadingOn
      : outcome === 'error'
        ? VIEWS[view].pageOwnsFailureOn
        : undefined;
  return patterns?.includes(VIEW_STATE_PATHS[view]) === true;
}

/** Asserts the view's state, at `width`, says what the browser spec once asserted it says. */
function expectStateWords(
  frame: HTMLElement,
  view: ViewName,
  outcome: Exclude<ViewStateOutcome, 'ready'>,
  width: number,
): void {
  const copy = VIEW_COPY[view];
  const title = outcome === 'empty' ? copy.empty?.title : copy[outcome]?.title;
  const pageOwnsState =
    (outcome === 'loading' && VIEWS[view].pageOwnsLoading === true) ||
    (outcome === 'error' && VIEWS[view].pageOwnsFailure === true);
  // The Agents list owns its states on its own address (`ownsStatesOnPatterns`): the page keeps
  // its heading and says the state beneath it, in its own words, never the frame's.
  const ownsOnRoute =
    outcome !== 'forbidden' &&
    VIEWS[view].ownsStatesOnPatterns?.includes(VIEW_STATE_PATHS[view]) === true;
  const levelTwo = (name: string) => one(frame, HEADING(2), name);

  if (ownsOnRoute) {
    expect(text(onlyPageHeading(frame))).toBe(copy.label);
    const stateTitle =
      outcome === 'error'
        ? OWN_STATE_TITLES[view]?.error
        : outcome === 'empty'
          ? OWN_STATE_TITLES[view]?.empty
          : undefined;
    if (stateTitle !== undefined) expect(levelTwo(stateTitle)).toBeTruthy();
  } else if (pageOwnsState) {
    // The page draws its own loading and its own failure: its heading and navigation are real
    // text, and only the content is the state (Settings, rows 48t and 50m).
    expect(text(onlyPageHeading(frame))).toBe('General');
    if (width < 640) {
      expect(one(frame, 'select, [role="combobox"]', SETTINGS_COPY.sectionSelect)).toBeTruthy();
    } else {
      expect(one(frame, 'nav, [role="navigation"]', 'Settings sections')).toBeTruthy();
    }
    // With nothing to show, the full error state replaces the section's content. The page words the
    // failure as every screen words a fault (`faultTitle`), not with the view's `error.title`.
    if (outcome === 'error')
      expect(levelTwo(faultTitle('internal', copy.label.toLowerCase()))).toBeTruthy();
  } else if (view === 'agent-editor' && outcome === 'loading') {
    // A cold New Agent page owns Model's loading state: its creation heading and the inert named
    // control replace the frame's generic Agent editor skeleton (row 42u).
    expect(text(onlyPageHeading(frame))).toBe('New agent');
    const model = one(frame, '[role="combobox"]', AGENT_EDITOR_COPY.modelLabel);
    expect(model.getAttribute('aria-busy')).toBe('true');
    expect(text(model)).toContain('Loading models');
  } else if (pageOwnsStateOnRoute(view, outcome)) {
    // The list draws its own loading skeleton and its own error panel under its own header: the
    // view's name stays the page's heading, the skeleton says what is loading, and the failure's
    // title is the level-two heading.
    expect(text(onlyPageHeading(frame))).toBe(copy.label);
    if (outcome === 'loading') {
      const statuses = named(frame, '[role="status"], output').filter((status) =>
        text(status).includes(title ?? ''),
      );
      expect(statuses).toHaveLength(1);
    } else {
      expect(levelTwo(title ?? '')).toBeTruthy();
      expect(one(frame, 'button, [role="button"]', RETRY_LABEL)).toBeTruthy();
    }
  } else if (outcome === 'empty' && VIEWS[view].pageOwnsEmptyOn?.includes(VIEW_STATE_PATHS[view])) {
    // The list draws its first use under its own header.
    expect(text(onlyPageHeading(frame))).toBe(copy.label);
    expect(levelTwo(title ?? '')).toBeTruthy();
  } else if (outcome === 'forbidden' && view === 'agents') {
    expect(text(onlyPageHeading(frame))).toBe(copy.label);
    expect(text(frame)).toContain(AGENTS_COPY.subtitle);
    expect(one(frame, 'a[href]', 'New agent')).toBeTruthy();
    const state = frame.querySelector<HTMLElement>('.cinder-empty-state');
    expect(state).not.toBeNull();
    expect(one(state!, HEADING(2), title ?? '')).toBeTruthy();
    expect(text(state!)).not.toContain('agents:read');
  } else if (outcome !== 'forbidden' && frameHeaderOf(view, outcome) !== undefined) {
    // The frame keeps the page's heading above its loading and failed states, and the state's
    // title drops to the level-two heading under it: one level-one heading a page.
    expect(text(onlyPageHeading(frame))).toBe(frameHeaderOf(view, outcome) ?? '');
    expect(levelTwo(title ?? '')).toBeTruthy();
    if (outcome === 'error') {
      expect(one(frame, 'button, [role="button"]', RETRY_LABEL)).toBeTruthy();
    }
  } else {
    expect(text(onlyPageHeading(frame))).toBe(title ?? '');
  }
}

/** The cases the browser spec drives, with the ready state left to the browser's real host. */
const CASES = VIEW_NAMES.flatMap((view) =>
  viewStatesOf(view)
    .filter((outcome): outcome is Exclude<ViewStateOutcome, 'ready'> => outcome !== 'ready')
    .flatMap((outcome) =>
      // Settings words its own heading and navigation by width, so both widths are walked there.
      (view === 'settings' && outcome !== 'forbidden' ? [375, 1280] : [1280]).map((width) => ({
        view,
        outcome,
        width,
      })),
    ),
);

describe('every view in every state, in-process', () => {
  test('walks every state the browser spec opens other than ready', () => {
    const walked = new Set(CASES.map(({ view, outcome }) => `${view}:${outcome}`));
    const opened = VIEW_NAMES.flatMap((view) =>
      viewStatesOf(view)
        .filter((outcome) => outcome !== 'ready')
        .map((outcome) => `${view}:${outcome}`),
    );
    expect([...walked].toSorted()).toEqual(opened.toSorted());
    // Every view that has a probe can be refused, so each is walked at least once.
    for (const view of VIEW_NAMES) {
      if (view === 'home' || view === 'chat' || view === 'plugin-page') continue;
      expect(walked.has(`${view}:forbidden`)).toBe(true);
    }
  });

  for (const { view, outcome, width } of CASES) {
    test(`${view} (${VIEW_STATE_PATHS[view]}) is ${outcome} at ${width} pixels`, async () => {
      serve(view, outcome);
      landAt(VIEW_STATE_PATHS[view], width);
      // Health asks no probe: it is locked when the principal holds neither scope it opens for.
      const scopes: readonly AuthorizationScope[] =
        view === 'health' ? ['reviews:read'] : AUTHORIZATION_SCOPES;
      const { container } = render(Harness, {
        props: { client: new HttpClient({ baseUrl: 'http://localhost/api' }), scopes },
      });

      const frame = await waitFor(() => {
        const found = container.querySelector<HTMLElement>(`[data-view="${view}"]`);
        if (found?.getAttribute('data-state') !== outcome)
          throw new Error(
            `${view} is ${found?.getAttribute('data-state') ?? 'not drawn'}, not ${outcome}`,
          );
        return found;
      });
      await waitFor(() => expectStateWords(frame, view, outcome, width));
    });
  }
});
