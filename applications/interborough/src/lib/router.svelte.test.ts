/**
 * Tests for the history-API router (plan §4, §8, T1.3).
 *
 * happy-dom's default `window.location` is `about:blank` (no origin), and
 * `history.pushState` is a silent no-op from a non-hierarchical origin —
 * every test that touches the reactive `router` singleton first calls
 * `resetLocation()` to give the window a real `http://localhost/` origin
 * (via happy-dom's own `happyDOM.setURL`, exposed on `window` by
 * `tests/setup.ts`'s global preload) so `pushState`/`replaceState` actually
 * take effect, exactly as they would from a real page load.
 */
import { beforeEach, describe, expect, test } from 'bun:test';
import { Window, type DetachedWindowAPI } from 'happy-dom';

import { routes } from '~/src/application/routes.ts';
import { chatSessionPath } from './identifier-paths.ts';
import {
  FAILURE_EXPLANATION_ANCHOR,
  failureExplanationPath,
  LeaveGuard,
  matchRoute,
  router,
  scheduleDetailPath,
  workflowDetailPath,
  workflowRunPath,
} from './router.svelte.ts';

function happyDomAPI(): DetachedWindowAPI {
  if (!(window instanceof Window)) {
    throw new Error('expected the test window to be backed by happy-dom');
  }
  return window.happyDOM;
}

/** Gives `window.location` a real origin and lands the router at `path`. */
function resetLocation(path = '/'): void {
  happyDomAPI().setURL('http://localhost/');
  router.navigate(path, { replace: true });
}

describe('matchRoute', () => {
  const definitions = [
    { pattern: '/', kind: 'reading' as const, load: () => Promise.reject(new Error('unused')) },
    { pattern: '/runs', kind: 'reading' as const, load: () => Promise.reject(new Error('unused')) },
    {
      pattern: '/runs/:run',
      kind: 'reading' as const,
      load: () => Promise.reject(new Error('unused')),
    },
  ];

  test('matches a static pattern exactly', () => {
    expect(matchRoute('/runs', definitions)).toEqual({
      pattern: '/runs',
      params: {},
    });
  });

  test('matches the root pattern only for the empty path', () => {
    expect(matchRoute('/', definitions)).toEqual({ pattern: '/', params: {} });
    expect(matchRoute('/runs', definitions)?.pattern).not.toBe('/');
  });

  test('extracts and decodes a dynamic segment', () => {
    expect(matchRoute('/runs/wf%20123', definitions)).toEqual({
      pattern: '/runs/:run',
      params: { run: 'wf 123' },
    });
  });

  test('treats a segment that is not valid percent-encoding as no match', () => {
    expect(matchRoute('/runs/%E0', definitions)).toBeNull();
    expect(matchRoute('/runs/%', definitions)).toBeNull();
    // A later literal segment that would not match anyway must not let the decode throw first.
    const nested = [
      {
        pattern: '/workflows/:workflow/runs',
        kind: 'reading' as const,
        load: definitions[1]!.load,
      },
    ];
    expect(matchRoute('/workflows/%E0/nope', nested)).toBeNull();
    expect(matchRoute('/workflows/%E0/runs', nested)).toBeNull();
  });

  test('a final * matches one or more segments and captures them joined by a slash (COR-2213)', () => {
    const pages = [
      {
        pattern: '/plugins/:plugin/*',
        kind: 'reading' as const,
        load: definitions[1]!.load,
      },
    ];
    expect(matchRoute('/plugins/reports/queue', pages)).toEqual({
      pattern: '/plugins/:plugin/*',
      params: { plugin: 'reports', '*': 'queue' },
    });
    expect(matchRoute('/plugins/reports/reviews/queue/', pages)?.params).toEqual({
      plugin: 'reports',
      '*': 'reviews/queue',
    });
    expect(matchRoute('/plugins/reports/a%20b/c', pages)?.params['*']).toBe('a b/c');
    // At least one segment must stand for the *, and a fixed segment before it must be there.
    expect(matchRoute('/plugins/reports', pages)).toBeNull();
    expect(matchRoute('/plugins', pages)).toBeNull();
    expect(matchRoute('/other/reports/queue', pages)).toBeNull();
    // A segment that is not valid percent-encoding is no match, in the rest as elsewhere.
    expect(matchRoute('/plugins/reports/%E0', pages)).toBeNull();
  });

  test('returns null when segment counts differ', () => {
    expect(matchRoute('/runs/wf_1/timeline', definitions)).toBeNull();
    expect(
      matchRoute('/', [{ pattern: '/runs', kind: 'reading' as const, load: definitions[1]!.load }]),
    ).toBeNull();
  });

  test('normalizes a trailing slash away (empty segments are filtered)', () => {
    expect(matchRoute('/runs/', definitions)).toEqual({
      pattern: '/runs',
      params: {},
    });
  });

  test('first definition wins when multiple patterns could match', () => {
    const ambiguous = [
      { pattern: '/runs/:run', kind: 'table' as const, load: definitions[2]!.load },
      { pattern: '/runs/new', kind: 'table' as const, load: definitions[1]!.load },
    ];
    expect(matchRoute('/runs/new', ambiguous)?.pattern).toBe('/runs/:run');
  });

  test('returns null for a completely unowned path', () => {
    expect(matchRoute('/not-a-route', definitions)).toBeNull();
  });

  test('every pattern in the real route table matches its own literal path', () => {
    for (const definition of routes) {
      const literalPath = definition.pattern.replace(/:[^/]+/g, 'sample-id');
      expect(matchRoute(literalPath)?.pattern).toBe(definition.pattern);
    }
  });
});

describe('router singleton', () => {
  beforeEach(() => {
    resetLocation('/');
  });

  test('navigate() updates pathname and match', () => {
    router.navigate('/runs');
    expect(router.pathname).toBe('/runs');
    expect(router.match).toEqual({ pattern: '/runs', params: {} });
  });

  test('navigate() to a dynamic route decodes params', () => {
    router.navigate('/runs/wf_123');
    expect(router.match).toEqual({ pattern: '/runs/:run', params: { run: 'wf_123' } });
  });

  test('workflow detail paths preserve dot-only identifiers without changing legacy tilde links', () => {
    for (const workflowId of ['.', '..']) {
      router.navigate(workflowDetailPath(workflowId));
      expect(router.current.params['run']).toBe(workflowId);
    }

    router.navigate('/runs/~legacy-link');
    expect(router.current.params['run']).toBe('~legacy-link');
    router.navigate(workflowDetailPath('~new-link'));
    expect(router.current.params['run']).toBe('~new-link');
  });

  test('a failed run’s explanation is its own page at the failure section (COR-2533)', () => {
    expect(failureExplanationPath('task-1')).toBe('/runs/task-1#failure-explanation');
    expect(FAILURE_EXPLANATION_ANCHOR).toBe('failure-explanation');
    // The fragment never reaches the route: the page is the run's, with the same escapes.
    router.navigate(failureExplanationPath('wf_123'));
    expect(router.match).toEqual({ pattern: '/runs/:run', params: { run: 'wf_123' } });
    router.navigate(failureExplanationPath('..'));
    expect(router.current.params['run']).toBe('..');
  });

  test('a run under its workflow is the same page by another address, with the same escapes', () => {
    expect(workflowRunPath('order-processing', 'run-1')).toBe(
      '/workflows/order-processing/runs/run-1',
    );
    expect(workflowRunPath('a/b', 'x y?z')).toBe('/workflows/a%2Fb/runs/x%20y%3Fz');
    expect(
      workflowRunPath('order-processing', 'run-1', new URLSearchParams({ tab: 'steps' })),
    ).toBe('/workflows/order-processing/runs/run-1?tab=steps');
    for (const runId of ['.', '..']) {
      router.navigate(workflowRunPath('order-processing', runId));
      expect(router.current.params).toEqual({ workflow: 'order-processing', run: runId });
    }
    // The run's escape means nothing on another segment's path.
    router.navigate('/workflows/order-processing/runs/run-1?__weft_workflow_id=..');
    expect(router.current.params['run']).toBe('run-1');
    router.navigate('/workflows/_/runs/run-1?__weft_workflow_id=..');
    expect(router.current.params['workflow']).toBe('_');
  });

  test('the dot-id override applies only to the placeholder path, never to another run', () => {
    router.navigate('/runs/order-123?__weft_workflow_id=..');
    expect(router.current.params['run']).toBe('order-123');
    router.navigate('/runs/_?__weft_workflow_id=..');
    expect(router.current.params['run']).toBe('..');
  });

  test('schedule detail paths preserve dot-only identifiers, and the override applies only to the placeholder path', () => {
    for (const scheduleId of ['.', '..']) {
      router.navigate(scheduleDetailPath(scheduleId));
      expect(router.current.params['schedule']).toBe(scheduleId);
    }
    router.navigate('/schedules/nightly?__weft_schedule_id=..');
    expect(router.current.params['schedule']).toBe('nightly');
    router.navigate('/schedules/_?__weft_schedule_id=..');
    expect(router.current.params['schedule']).toBe('..');
    // The runs' escape means nothing on a schedule's path, and the schedules' means nothing on a run's.
    router.navigate('/schedules/_?__weft_workflow_id=..');
    expect(router.current.params['schedule']).toBe('_');
    router.navigate('/runs/_?__weft_schedule_id=..');
    expect(router.current.params['run']).toBe('_');
  });

  test('chat session paths carry the sessions the path cannot: new, and the dot-only identifiers', () => {
    for (const sessionId of ['new', '.', '..']) {
      router.navigate(chatSessionPath(sessionId));
      expect(router.current.route?.pattern).toBe('/chats/:chat');
      expect(router.current.params['chat']).toBe(sessionId);
    }
    // The static new-chat route is still the one `/chats/new` names.
    router.navigate('/chats/new');
    expect(router.current.route?.pattern).toBe('/chats/new');
  });

  test('chat session paths leave every other identifier as the path segment itself', () => {
    expect(chatSessionPath('abc-123')).toBe('/chats/abc-123');
    expect(chatSessionPath('a b/c')).toBe('/chats/a%20b%2Fc');
    expect(chatSessionPath('news')).toBe('/chats/news');
    expect(chatSessionPath('_')).toBe('/chats/_');
    router.navigate(chatSessionPath('_'));
    expect(router.current.params['chat']).toBe('_');
    router.navigate(chatSessionPath('a b/c'));
    expect(router.current.params['chat']).toBe('a b/c');
  });

  test('the chat override applies only to the placeholder path, and only to what the builder escapes', () => {
    router.navigate('/chats/order-123?__weft_session_id=new');
    expect(router.current.params['chat']).toBe('order-123');
    router.navigate('/chats/_?__weft_session_id=anything-else');
    expect(router.current.params['chat']).toBe('_');
    router.navigate('/chats/_?__weft_workflow_id=..');
    expect(router.current.params['chat']).toBe('_');
  });

  test('the sessions a placeholder path stands in for are different pages, with different keys', () => {
    router.navigate(chatSessionPath('new'));
    const first = router.viewKey;
    router.navigate(chatSessionPath('..'));

    expect(router.viewKey).not.toBe(first);
    router.navigate('/chats/plain');
    expect(router.viewKey).toBe('/chats/plain');
  });

  test('navigate() to an unowned path yields no match', () => {
    router.navigate('/does-not-exist');
    expect(router.pathname).toBe('/does-not-exist');
    expect(router.match).toBeNull();
  });

  test('navigate() with a query string updates search', () => {
    router.navigate('/runs?status=running&status=failed');
    expect(router.search.getAll('status')).toEqual(['running', 'failed']);
  });

  test('navigate() without a query string clears search', () => {
    router.navigate('/runs?status=running');
    expect(router.search.get('status')).toBe('running');

    router.navigate('/runs');
    expect(router.search.toString()).toBe('');
  });

  test('current combines route, params, and search into one snapshot', () => {
    router.navigate('/runs/wf_123?status=failed');

    const current = router.current;
    expect(current.route).toBe(routes.find((r) => r.pattern === '/runs/:run') ?? null);
    expect(current.params).toEqual({ run: 'wf_123' });
    expect(current.search.get('status')).toBe('failed');
  });

  test('current.route is null and params is empty for an unowned path', () => {
    router.navigate('/nowhere');
    expect(router.current.route).toBeNull();
    expect(router.current.params).toEqual({});
  });

  test('href() resolves a path to itself', () => {
    expect(router.href('/runs/wf_123')).toBe('/runs/wf_123');
  });

  test('back() and forward() traverse pushed history entries', () => {
    router.navigate('/runs');
    router.navigate('/schedules');

    window.history.back();
    expect(router.pathname).toBe('/runs');

    window.history.forward();
    expect(router.pathname).toBe('/schedules');
  });

  test('navigate(..., { replace: true }) does not grow the history stack', () => {
    router.navigate('/runs');
    router.navigate('/schedules', { replace: true });

    window.history.back();
    // The replace collapsed onto /runs's entry, so back() from
    // /schedules lands on whatever preceded /runs — the "/" baseline
    // `resetLocation` established — not on /runs itself.
    expect(router.pathname).toBe('/');
  });

  test('an external popstate (browser back/forward button) syncs pathname and search', () => {
    router.navigate('/runs');
    router.navigate('/schedules?view=list');

    window.history.back();
    expect(router.pathname).toBe('/runs');

    window.history.forward();
    expect(router.pathname).toBe('/schedules');
    expect(router.search.get('view')).toBe('list');
  });
});

describe('the key the outlet mounts a route under', () => {
  beforeEach(() => resetLocation('/'));

  test('is the pathname, so a new path is a new page', () => {
    router.navigate('/chats/new');
    expect(router.viewKey).toBe('/chats/new');

    router.navigate('/chats/session-1');
    expect(router.viewKey).toBe('/chats/session-1');
  });

  test('a navigation that keeps the page leaves the key as it was, and the address changes', () => {
    router.navigate('/chats/new');

    router.navigate('/chats/session-1', { replace: true, keep: true });

    expect(router.pathname).toBe('/chats/session-1');
    expect(router.viewKey).toBe('/chats/new');
    expect(router.current.params).toEqual({ chat: 'session-1' });
  });

  test('any later navigation ends the keeping', () => {
    router.navigate('/chats/new');
    router.navigate('/chats/session-1', { replace: true, keep: true });

    router.navigate('/agents');

    expect(router.viewKey).toBe('/agents');
  });

  test('going back ends the keeping too', () => {
    router.navigate('/agents');
    router.navigate('/chats/new');
    router.navigate('/chats/session-1', { replace: true, keep: true });

    window.history.back();
    window.dispatchEvent(new PopStateEvent('popstate'));

    expect(router.viewKey).toBe(router.pathname);
  });

  test('keeping replaces the history entry, so the length does not grow', () => {
    router.navigate('/chats/new');
    const length = window.history.length;

    router.navigate('/chats/session-1', { replace: true, keep: true });

    expect(window.history.length).toBe(length);
  });

  test('a kept page whose query alone changed is the same page on the way back', () => {
    router.navigate('/health/workers');
    router.navigate('/health/workers?tab=deployments', { keep: true });

    window.history.back();
    window.dispatchEvent(new PopStateEvent('popstate'));

    expect(router.search.toString()).toBe('');
    expect(router.viewKey).toBe('/health/workers');
  });

  test('returning to the address a kept page was keyed on is a new page', () => {
    router.navigate('/chats/new');
    router.navigate('/chats/session-1', { replace: true, keep: true });
    const kept = router.viewKey;

    router.navigate('/chats/new');

    expect(router.pathname).toBe('/chats/new');
    expect(router.viewKey).not.toBe(kept);
    const fresh = router.viewKey;
    router.navigate('/chats/session-2', { replace: true, keep: true });
    expect(router.viewKey).toBe(fresh);
    router.navigate('/chats/new');
    expect(router.viewKey).not.toBe(fresh);
  });
});

describe('guardLeaving', () => {
  beforeEach(() => resetLocation('/schedules/new'));

  test('refuses a navigation its guard says no to, tells the guard where it was going, and leaves the address alone', () => {
    const asked: string[] = [];
    const stop = router.guardLeaving((destination) => {
      asked.push(destination);
      return false;
    });
    try {
      router.navigate('/schedules');
      expect(asked).toEqual(['/schedules']);
      expect(router.pathname).toBe('/schedules/new');
    } finally {
      stop();
    }
  });

  test('lets a forced navigation through without asking, which is how a guard acts on its own answer', () => {
    const asked: string[] = [];
    const stop = router.guardLeaving((destination) => {
      asked.push(destination);
      return false;
    });
    try {
      router.navigate('/schedules', { force: true });
      expect(asked).toEqual([]);
      expect(router.pathname).toBe('/schedules');
    } finally {
      stop();
    }
  });

  test('goes where the guard says yes, and stops asking once it is removed', () => {
    let allow = true;
    const stop = router.guardLeaving(() => allow);
    router.navigate('/schedules');
    expect(router.pathname).toBe('/schedules');

    router.navigate('/schedules/new');
    allow = false;
    router.navigate('/agents');
    expect(router.pathname).toBe('/schedules/new');

    stop();
    router.navigate('/agents');
    expect(router.pathname).toBe('/agents');
  });

  test('puts the address back when a back or forward is refused', () => {
    router.navigate('/schedules');
    router.navigate('/schedules/new');
    const stop = router.guardLeaving(() => false);
    try {
      // The browser has already moved by the time `popstate` is heard.
      window.history.replaceState(null, '', '/schedules');
      window.dispatchEvent(new PopStateEvent('popstate'));
      expect(window.location.pathname).toBe('/schedules/new');
    } finally {
      stop();
    }
  });
});

describe('LeaveGuard', () => {
  beforeEach(() => resetLocation('/agents/new'));

  test('lets a page with nothing to lose go without asking', () => {
    const guard = new LeaveGuard(() => false);
    const stop = guard.attach();
    try {
      router.navigate('/agents');
      expect(router.pathname).toBe('/agents');
      expect(guard.asking).toBe(false);
    } finally {
      stop();
    }
  });

  test('asks before a page with unsaved work is left, and stays when told to', () => {
    const guard = new LeaveGuard(() => true);
    const stop = guard.attach();
    try {
      router.navigate('/agents');
      expect(guard.asking).toBe(true);
      expect(router.pathname).toBe('/agents/new');

      guard.stay();
      expect(guard.asking).toBe(false);
      expect(router.pathname).toBe('/agents/new');

      // The next navigation is asked about again.
      router.navigate('/chats');
      expect(guard.asking).toBe(true);
    } finally {
      stop();
    }
  });

  test('goes where the refused navigation was going once the person discards their work', () => {
    const guard = new LeaveGuard(() => true);
    const stop = guard.attach();
    try {
      router.navigate('/agents?view=all');
      guard.leave();
      expect(guard.asking).toBe(false);
      expect(router.pathname).toBe('/agents');
      expect(router.search.get('view')).toBe('all');
      // Discarded once, the page is not asked about again.
      router.navigate('/chats');
      expect(router.pathname).toBe('/chats');
    } finally {
      stop();
    }
  });

  test('stops asking once released, as after a save that moves on', () => {
    const guard = new LeaveGuard(() => true);
    const stop = guard.attach();
    try {
      guard.release();
      expect(guard.guarding).toBe(false);
      router.navigate('/agents/order-helper');
      expect(router.pathname).toBe('/agents/order-helper');
      expect(guard.asking).toBe(false);
    } finally {
      stop();
    }
  });

  test('asks the browser to confirm closing the tab only while there is work to lose', () => {
    let holds = false;
    const guard = new LeaveGuard(() => holds);
    const stop = guard.attach();
    try {
      const untouched = new window.Event('beforeunload', { cancelable: true });
      window.dispatchEvent(untouched);
      expect(untouched.defaultPrevented).toBe(false);

      holds = true;
      const typed = new window.Event('beforeunload', { cancelable: true });
      window.dispatchEvent(typed);
      expect(typed.defaultPrevented).toBe(true);
    } finally {
      stop();
    }
    // Detached, it asks nothing.
    const after = new window.Event('beforeunload', { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });
});
