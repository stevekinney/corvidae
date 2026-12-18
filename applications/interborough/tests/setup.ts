/**
 * `bun test` preload (plan §11.2, T0.1). Registers happy-dom DOM globals and
 * the Svelte 5 compile plugin BEFORE any test file's imports resolve, then a
 * single global `afterEach(cleanup)` for `@testing-library/svelte`.
 *
 * Ported from `cinder/components/core/scripts/preload.ts` +
 * `src/test/happy-dom.ts` + `src/test/register-global-cleanup.ts` — the
 * proven working incantation for Bun + happy-dom + Svelte 5 component
 * tests, copied rather than re-derived. See the inline comments below for
 * why each piece exists; they carry over unchanged from that source.
 *
 * One divergence from that source worth knowing about: this Bun version's
 * `bun:test` runner ships its own native `document`/DOM globals ahead of
 * this preload running, so `document` already exists before `setupHappyDom`
 * below runs (its "skip if already present" copy loop leaves Bun's native
 * `document` in place rather than layering happy-dom's). That's fine for
 * `@testing-library/svelte`'s `render`/`fireEvent`/`cleanup`, but
 * `@testing-library/dom`'s `screen` singleton decides ONCE, at its own
 * module-evaluation time, whether a global `document.body` is ready — under
 * this runner that can land before Bun's native `document.body` is
 * populated, permanently baking in a throwing stub. See the comment in
 * `tests/component-harness.test.ts` for the workaround (prefer `render()`'s
 * own bound query methods over `screen`).
 */
import type { TestingLibraryMatchers } from '@testing-library/jest-dom/matchers';
import * as jestDomMatchers from '@testing-library/jest-dom/matchers';
import { plugin } from 'bun';
import { afterAll, afterEach, beforeEach, expect, jest } from 'bun:test';
import { Window } from 'happy-dom';

import { configureAsyncUtilityDeadline, sveltePlugin } from '@lostgradient/testing';

import { setAnswerUndoMilliseconds } from '~/src/lib/answer-undo.ts';

declare module 'bun:test' {
  interface Matchers<T = unknown> extends TestingLibraryMatchers<
    ReturnType<typeof expect.stringContaining>,
    T
  > {}
}

// Register the same matchers that the declaration above exposes to TypeScript.
expect.extend(jestDomMatchers);

type Global = typeof globalThis & Record<string, unknown>;

// `@testing-library/dom`'s `waitFor` advances fake timers through a global named `jest` once it
// sees them installed, and this Bun version's runner does not define that global. A test that
// turns on `jest.useFakeTimers()` and then waits would otherwise throw `jest is not defined`.
(globalThis as Global)['jest'] ??= jest;

/**
 * Svelte's transitions dispatch `new CustomEvent('introstart')` on the element they animate, and
 * happy-dom refuses an event that is not an instance of its own `Event`. Bun already defines
 * `CustomEvent`, so the copy loop below would leave Bun's in place and every transition (Cinder's
 * `Collapsible` slide, for one) would throw `parameter 1 is not of type 'Event'`. Only that one is
 * taken from happy-dom: `@lostgradient/testing`'s helper replaces many more, `Event`, `URL`, `Blob`
 * and `AbortSignal` among them, and the suites here that reach a real server through Bun's own
 * `fetch` and `EventSource` fail when they are swapped.
 */
const DOM_REALM_EVENT_GLOBALS = new Set(['CustomEvent']);

/**
 * happy-dom globals this lane keeps off `globalThis`. happy-dom's `XMLHttpRequest` answers a
 * synchronous request by starting a child process that makes a real HTTP request to
 * `http://localhost/…`, and Bun defines no `XMLHttpRequest` of its own. With `window` and
 * `XMLHttpRequest` both present, the source-map support Playwright bundles (loaded by
 * `playwright.config.ts`, and by anything that imports `@playwright/test`) takes the process for a
 * browser and reads each stack frame's file that way, so the first stack it formatted sent a real
 * request to a closed port and printed an `AggregateError` from a socket (COR-2643). Nothing under
 * test uses `XMLHttpRequest`; the interface talks through `fetch` and `EventSource`.
 */
const DOM_GLOBALS_WITHHELD = new Set(['XMLHttpRequest']);

let happyDomInstalled = false;

/**
 * happy-dom's Web Animations API is partial. Svelte 5's JS-driven
 * transitions (`slide`, `fade`, `fly`, …) call `Element.prototype.animate`
 * to coordinate enter/exit; without a stub, mounting any component that
 * uses `transition:fn` throws `element.animate is not a function`. This
 * stub settles on the next microtask — duration/easing are irrelevant in a
 * non-painting DOM. Module-scoped (not nested inside `stubWebAnimationsApi`)
 * since it captures nothing from an enclosing call.
 */
function stubbedAnimate(): unknown {
  let settled = false;
  const animation: Record<string, unknown> = {
    currentTime: 0,
    playState: 'finished',
    effect: null,
    onfinish: null,
    cancel() {
      settled = true;
    },
    finish() {
      fire();
    },
  };
  function fire(): void {
    if (settled) return;
    settled = true;
    const handler = animation['onfinish'];
    if (typeof handler === 'function') {
      handler.call(animation);
    }
  }
  queueMicrotask(fire);
  return animation;
}

function stubWebAnimationsApi(happyWindow: Window): void {
  const elementCtor = Reflect.get(happyWindow, 'Element');
  if (typeof elementCtor !== 'function') return;
  const proto = Reflect.get(elementCtor, 'prototype');
  if (typeof proto !== 'object' || proto === null) return;
  // Replace happy-dom's own partial `animate` too, as `@lostgradient/testing`'s helper does. Its
  // `Animation.cancel()` rejects `finished` with an `AbortError`, which Cinder's `Collapsible`
  // slide transition then raises as an unhandled rejection when a test cleans up mid-flight; the
  // stub settles synchronously and never rejects. Skipping the stub where `animate` already
  // existed is why the workflow pages once had to turn the animation off.
  Reflect.set(proto, 'animate', stubbedAnimate);
}

/**
 * Lets a happy-dom event dispatched on the global scope reach the listeners added there. The chat
 * composer's editor (Milkdown) times its startup with `dispatchEvent(new CustomEvent(…))` and a bare
 * `addEventListener`; `CustomEvent` is happy-dom's (above) and Bun's global `dispatchEvent` refuses
 * it, so the editor never loaded. A listener added on the global scope is kept on Bun's target as
 * before and also on a happy-dom target of its own, which takes the happy-dom events dispatched
 * there. That target is not the window, so the DOM's own events, which bubble to the window, still
 * never reach a global listener (taking the window's listeners outright changed what Cinder's
 * listboxes saw).
 */
function routeGlobalDomEvents(happyWindow: Window): void {
  const target = globalThis as Global;
  const domTarget = new happyWindow.EventTarget();
  const addNative = globalThis.addEventListener.bind(globalThis);
  const removeNative = globalThis.removeEventListener.bind(globalThis);
  const dispatchNative = globalThis.dispatchEvent.bind(globalThis);
  type Listener = Parameters<typeof globalThis.addEventListener>[1];
  type Options = Parameters<typeof globalThis.addEventListener>[2];
  target['addEventListener'] = (type: string, listener: Listener, options?: Options) => {
    addNative(type, listener, options);
    domTarget.addEventListener(type, listener as never, options as never);
  };
  target['removeEventListener'] = (type: string, listener: Listener, options?: Options) => {
    removeNative(type, listener, options);
    // happy-dom removes a listener by its type and function alone.
    domTarget.removeEventListener(type, listener as never);
  };
  target['dispatchEvent'] = (event: Event) =>
    event instanceof happyWindow.Event ? domTarget.dispatchEvent(event) : dispatchNative(event);
}

function setupHappyDom(): void {
  if (happyDomInstalled) return;
  // Start at the address the `afterEach` below returns to. happy-dom's default `about:blank` has an
  // origin of `null`, where `history.pushState` throws a `SecurityError`, so a file whose first test
  // navigates passed only after another file's `afterEach` had set the address, and failed alone.
  const happyWindow = new Window({ url: 'http://localhost/' });
  const target = globalThis as Global;

  for (const key of Object.getOwnPropertyNames(happyWindow)) {
    if (DOM_GLOBALS_WITHHELD.has(key)) continue;
    if (key in target && !DOM_REALM_EVENT_GLOBALS.has(key)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(happyWindow, key);
    if (!descriptor) continue;
    Object.defineProperty(target, key, descriptor);
  }
  Object.defineProperty(target, 'window', { value: happyWindow, configurable: true });

  routeGlobalDomEvents(happyWindow);
  stubWebAnimationsApi(happyWindow);

  happyDomInstalled = true;
}

// Install DOM globals BEFORE any test file's static imports resolve — some
// dependencies read `document` at module-init under the `browser` export
// condition, and pre-installing happy-dom here lets every test file use a
// static `import { render } from '@testing-library/svelte'` instead of a
// top-level `await import(...)` (Bun's test runner can deadlock when many
// files race to dynamically import the same module at module-init).
setupHappyDom();

/** The longest an element's `outerHTML` may be when a failing assertion prints it. */
const DOM_NODE_FORMAT_LIMIT = 200;

/**
 * A failing assertion about a DOM node (`expect(element).toBeNull()`, the usual first poll of a
 * `waitFor`) makes Bun print the node, and printing a happy-dom node walks the whole window it
 * belongs to: a bare `<div>` produced a 3.9 MB message, and a rendered Svelte view blocked the
 * process for 39 seconds and grew it by gigabytes before Bun reached the `waitFor` retry. A UI shard
 * that hit this on a slow runner went silent and took the runner with it (COR-2781). Bun prints an
 * object through its `nodejs.util.inspect.custom` method when it has one, so every node gets a
 * short description: the start of its markup, or its type for a node that has none.
 */
function describeDomNodesBriefly(): void {
  const proto = (globalThis as Global & { Node?: { prototype: object } }).Node?.prototype;
  if (proto === undefined) return;
  Object.defineProperty(proto, Symbol.for('nodejs.util.inspect.custom'), {
    configurable: true,
    value(this: { nodeName?: string; outerHTML?: unknown }): string {
      const markup =
        typeof this.outerHTML === 'string' ? this.outerHTML : `<${this.nodeName ?? 'node'}>`;
      return markup.length > DOM_NODE_FORMAT_LIMIT
        ? `${markup.slice(0, DOM_NODE_FORMAT_LIMIT)}\u2026 (${markup.length} characters)`
        : markup;
    },
  });
}

describeDomNodesBriefly();

// KaTeX, which Cinder loads, warns "doesn't work in quirks mode" the first time
// it loads in a document without a doctype, and a test document has none.
// Report standards mode so the warning (a console defect) never fires.
Object.defineProperty(globalThis.document, 'compatMode', {
  value: 'CSS1Compat',
  configurable: true,
});

await plugin(sveltePlugin());

const { installDocumentNavigation } = await import('./document-navigation.test-support.svelte.ts');
installDocumentNavigation();

let cleanupRegistered = false;

async function registerGlobalCleanup(): Promise<void> {
  if (cleanupRegistered) return;
  cleanupRegistered = true;
  const { cleanup } = await import('@testing-library/svelte');
  afterEach(cleanup);
}

await registerGlobalCleanup();

// TanStack Query keeps a query that lost its last observer for five minutes, on a timer that holds
// it and its data. No test run lasts that long, so every query stayed alive to the end and each UI
// shard grew to gigabytes until the CI runner was lost. Its timers are tracked from here on, and
// what a test leaves is cleared after Testing Library's cleanup above has unmounted it.
const { clearQueryTimers, trackQueryTimers } = await import('./query-timers.ts');
trackQueryTimers();
afterEach(clearQueryTimers);

// Testing Library's asynchronous utilities wait up to the hang guard, not one second.
await configureAsyncUtilityDeadline();

// A one-click answer to an agent's question is held for five seconds before the run continues. A
// test about something else that picks an answer should not wait them out, so the window is off
// here; a test about the count itself sets the real one (`setAnswerUndoMilliseconds`).
setAnswerUndoMilliseconds(0);

// `@testing-library/dom`'s `waitFor` sees Bun's fake timers (`setTimeout.clock`) and then advances
// them through a global `jest`, which Bun does not define: under `jest.useFakeTimers()` a wait whose
// first check failed threw `ReferenceError: jest is not defined` instead of waiting (Health's quick
// read, the run setup's slow line, the updates tab). Bun's own `jest` object is that global.
(globalThis as Global)['jest'] ??= jest;

// The router is a module-scope singleton over `window.location`, so a test that navigates (the
// route tests' `landAt('/runs/run-1')`) would leave that address for every later test file in the
// same process, because the coverage run shares one. A view that reads the route, such as
// `WorkflowsView`, then renders the page for that address instead of the one under test
// (COR-1676). Return to the root and tell the router, which resyncs on `popstate`, after each test.
afterEach(() => {
  if (!(window instanceof Window)) return;
  window.happyDOM.setURL('http://localhost/');
  window.dispatchEvent(new window.PopStateEvent('popstate'));
});

// The chat pages' session registry is a module-scope singleton too (COR-2293 B2): a chat page a
// test unmounts with a run still going is retained for a route return, which in a test run would
// be the next test's page reusing this test's session and its stubs. Each test starts with none.
const { chatSessions } = await import('~/src/routes/chat/chat-session-registry.svelte.ts');
afterEach(() => {
  chatSessions.dispose();
});

// `globalThis.fetch` is process-wide, and the coverage run shares one process across every test
// file, so a test that scripts it and does not put it back changes what every later test reaches:
// the suites that talk to a real server through Bun's own `fetch` then hit the leftover script
// instead (COR-1690, found by COR-1658's worker). Record `fetch` before each test and fail the
// test that leaves it different, then put the recorded value back so one leak fails one test
// rather than every test after it. Bun runs a preload's `afterEach` after a file's own, so a
// test's own restore has had its chance by the time this one compares.
//
// Bun runs a preload's `beforeAll` and `afterAll` once per run, not once per file, so a leak from a
// file's own `beforeAll`, `afterAll` or module scope is not attributable to a file here, and the
// per-test baseline adopts it. The run-level check below catches such a leak that is still in
// place when the run ends.
const originalFetch = globalThis.fetch;
let fetchBeforeTest: typeof globalThis.fetch | undefined;

beforeEach(() => {
  fetchBeforeTest = globalThis.fetch;
});

afterEach(() => {
  if (fetchBeforeTest === undefined || globalThis.fetch === fetchBeforeTest) return;
  globalThis.fetch = fetchBeforeTest;
  throw new Error(
    "This test left globalThis.fetch replaced. Restore the original in afterEach (or use a scoped helper) so later tests do not run against this test's stub. The original has been put back.",
  );
});

afterAll(() => {
  if (globalThis.fetch === originalFetch) return;
  globalThis.fetch = originalFetch;
  throw new Error(
    "A test file earlier in this run left globalThis.fetch changed. Restore it in that file's afterAll (or use a scoped helper). The original has been put back.",
  );
});
