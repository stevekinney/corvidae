/**
 * The design-review capture's command line (`scripts/design-review-capture.ts`): the defaults that
 * a sweep relies on, the narrowing a sign-off uses, and the refusals that keep a typo from
 * silently capturing the wrong thing.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { rejectionOf } from '@lostgradient/testing';
import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import {
  captureForDesignReview,
  DESIGN_REVIEW_PHONE,
  designReviewSlug,
  designReviewWorld,
  drawnColorScheme,
  markdownScrollBoxes,
  nextFrame,
  ownsCapturePass,
  proveWitnessFrame,
  restoreScrollBoxes,
  settleForCapture,
  withPointerCleanup,
} from '~/tests/e2e/design-review-capture.ts';
import { E2E_FIRST_RUN_PORT, E2E_PORT, E2E_SHOWCASE_PORT } from '~/tests/e2e/e2e-constants.ts';
import { waitingStepReachable } from '~/tests/e2e/waiting-step.ts';
import {
  captureCount,
  captureDesignReview,
  capturedRoutes,
  HOME_STATES_CAPTURED_ON_A_PHONE,
  hostEnvironment,
  parseArguments,
  portIsFree,
  probeSocketHandlers,
  routesMissingFromTitles,
  SHOWCASE_SPECIFICATION_PATHS,
  specificationsThatRanNothing,
  writeReviewOrder,
  type CaptureEnvironment,
} from './design-review-capture.ts';
import { REVIEW_WIDTH_ORDER } from './design-review-rows.ts';
import { endToEndPort } from './environment-configuration.ts';

const NOW = new Date('2026-11-02T08:30:00.000Z');

// COR-2489: Home's states were recorded only at 1280.
describe('Home’s states on a phone', () => {
  test('lists the five states captured at 320 and 375 as well as 1280', () => {
    expect([...HOME_STATES_CAPTURED_ON_A_PHONE]).toEqual([
      'loading',
      'still loading',
      'one card fails',
      'nothing waiting',
      'something needs you',
    ]);
    const options = parseArguments([], NOW);
    if (typeof options === 'string') throw new Error(options);
    expect(options.specifications.some((path) => path.endsWith('tests/e2e/home.spec.ts'))).toBe(
      true,
    );
  });

  test('home.spec.ts captures each of them with the phone as well, and the phone is 375 wide', async () => {
    const specification = await readFile(
      new URL('../tests/e2e/home.spec.ts', import.meta.url),
      'utf8',
    );
    const source = specification.replaceAll(/\s+/g, ' ');
    for (const state of HOME_STATES_CAPTURED_ON_A_PHONE) {
      expect(source, state).toContain(
        `captureForDesignReviewWithPhone(page, { route: '/', state: '${state}',`,
      );
      expect(source, state).not.toContain(
        `captureForDesignReview(page, { route: '/', state: '${state}',`,
      );
    }
    expect(DESIGN_REVIEW_PHONE.width).toBe(375);
  });
});

describe('parseArguments', () => {
  test('captures every specification in both schemes into a time-stamped directory by default', () => {
    const options = parseArguments([], NOW);
    if (typeof options === 'string') throw new Error(options);
    expect(options.schemes).toEqual(['light', 'dark']);
    expect(options.specifications).toEqual([
      ...SHOWCASE_SPECIFICATION_PATHS,
      'tests/e2e/responsive.spec.ts',
    ]);
    expect(options.grep).toBeUndefined();
    expect(options.out).toEndWith('/tmp/design-review/2026-11-02T08-30-00-000Z');
  });

  test('narrows to one scheme, one specification and a title filter for a sign-off', () => {
    const options = parseArguments(
      ['--scheme', 'dark', '--specs', 'states', '--grep', 'schedules is', '--out', 'here'],
      NOW,
    );
    if (typeof options === 'string') throw new Error(options);
    expect(options.schemes).toEqual(['dark']);
    expect(options.specifications).toEqual(['tests/e2e/15-view-states.spec.ts']);
    expect(options.grep).toBe('schedules is');
    expect(options.out).toEndWith('/here');
  });

  test('chooses the content with --data: showcase alone, the stress seed alone, or both', () => {
    const specificationsOf = (argv: string[]) => {
      const options = parseArguments(argv, NOW);
      if (typeof options === 'string') throw new Error(options);
      return options.specifications;
    };
    expect(specificationsOf(['--data', 'showcase'])).toEqual(SHOWCASE_SPECIFICATION_PATHS);
    expect(specificationsOf(['--data', 'stress'])).toEqual([
      'tests/e2e/responsive.spec.ts',
      'tests/e2e/15-view-states.spec.ts',
    ]);
    expect(specificationsOf(['--data', 'both'])).toEqual(specificationsOf([]));
    expect(specificationsOf(['--data', 'stress', '--specs', 'states'])).toEqual([
      'tests/e2e/15-view-states.spec.ts',
    ]);
    expect(specificationsOf(['--specs', 'responsive', '--data', 'both'])).toEqual([
      ...SHOWCASE_SPECIFICATION_PATHS,
      'tests/e2e/responsive.spec.ts',
    ]);
    // `--specs` alone keeps meaning what it always meant: one of the stress specifications.
    expect(specificationsOf(['--specs', 'responsive'])).toEqual(['tests/e2e/responsive.spec.ts']);
  });

  test('refuses an unknown --data, and --specs with showcase data, which it would silently ignore', () => {
    expect(parseArguments(['--data', 'realistic'], NOW)).toBe(
      '--data must be showcase, stress or both, not "realistic"',
    );
    expect(parseArguments(['--data'], NOW)).toBe('--data needs a value');
    expect(parseArguments(['--data', 'showcase', '--specs', 'states'], NOW)).toContain(
      'cannot be used with --data showcase',
    );
    expect(parseArguments(['--specs', 'states', '--data', 'showcase'], NOW)).toContain(
      'cannot be used with --data showcase',
    );
  });

  test('refuses an unknown scheme, an unknown specification, an unknown flag and a missing value', () => {
    expect(parseArguments(['--scheme', 'purple'], NOW)).toContain('--scheme must be');
    expect(parseArguments(['--specs', 'everything'], NOW)).toContain('--specs must be');
    expect(parseArguments(['--color', 'dark'], NOW)).toBe('unknown flag --color');
    expect(parseArguments(['--grep'], NOW)).toBe('--grep needs a value');
    expect(parseArguments(['--out', '--scheme', 'dark'], NOW)).toBe('--out needs a value');
  });
});

describe('the showcase specifications’ titles', () => {
  // The scan over every real specification runs from `scripts/check-capture-titles.ts`.
  test('find a capture whose route neither its test nor its describe names', () => {
    const source = [
      "test.describe('/runs at 375 pixels', () => {",
      "  test('the list', async () => { await capture({ route: '/runs' }); });",
      "  test('the page', async () => { await capture({ route: '/runs/:run' }); });",
      '});',
      "test('a run', async () => { await capture({ route: '/goals' }); });",
    ].join('\n');
    // `/runs` in the describe does not name `/runs/:run`, which a `--grep '/runs/:run'` asks for.
    expect(routesMissingFromTitles(source)).toEqual([
      { title: 'the page', route: '/runs/:run' },
      { title: 'a run', route: '/goals' },
    ]);
    expect(capturedRoutes(source)).toEqual(['/runs', '/runs/:run', '/goals']);
  });
});

describe('specificationsThatRanNothing', () => {
  const sources: Record<string, string> = {
    'tests/e2e/run-page-states.spec.ts': [
      'test.describe(`/runs/:run at ${String(width)} pixels`, () => {',
      "  test('a failed instance', async () => { capture({ route: '/runs/:run' }); });",
      '});',
    ].join('\n'),
    // Captures `/runs`, but under a title that does not name it, so `--grep '/runs|/goals'` does
    // not reach it (the titles test is what catches that), and it must not be flagged here.
    'tests/e2e/shell-chrome.spec.ts':
      "test('at 200% text the shell reflows', async () => { capture({ route: '/runs' }); });",
    'tests/e2e/chat-page.spec.ts':
      "test('/chats/:chat opens the details', async () => { capture({ route: '/chats/:chat' }); });",
  };
  const sourceOf = (path: string) => sources[path] ?? '';
  const listed = Object.keys(sources);

  /**
   * One file's suite as CI's capture writes it: Playwright names the file from the configuration's
   * `testDir` (`./tests`), so `e2e/run-page-states.spec.ts`, and nests the describes under it.
   */
  const ciSuite = (file: string, specs: number) => ({
    title: file,
    file,
    column: 0,
    line: 0,
    specs: [],
    suites: [
      {
        title: '/runs/:run at 1280 pixels',
        file,
        line: 41,
        column: 3,
        specs: Array.from({ length: specs }, (_, index) => ({
          title: `test ${String(index)}`,
          ok: true,
          tags: [],
          tests: [{ projectName: 'chromium', status: 'expected', results: [{ status: 'passed' }] }],
          file,
          line: 42,
          column: 5,
        })),
      },
    ],
  });

  test('counts a report written as CI writes it, file paths from testDir, as the listed specification', () => {
    const report = {
      config: { rootDir: '/__w/corvidae/corvidae/applications/interborough/tests' },
      suites: [ciSuite('e2e/run-page-states.spec.ts', 5), ciSuite('e2e/chat-page.spec.ts', 1)],
    };
    expect(specificationsThatRanNothing(report, listed, '/runs|/goals', sourceOf)).toEqual([]);
    expect(specificationsThatRanNothing(report, listed, undefined, sourceOf)).toEqual([
      'tests/e2e/shell-chrome.spec.ts',
    ]);
  });

  test('names a specification whose titles the filter matches and that ran no test', () => {
    const report = { suites: [ciSuite('e2e/chat-page.spec.ts', 1)] };
    expect(specificationsThatRanNothing(report, listed, '/runs|/goals', sourceOf)).toEqual([
      'tests/e2e/run-page-states.spec.ts',
    ]);
  });

  test('does not flag one whose titles the filter does not match, whatever it captures', () => {
    const report = { suites: [ciSuite('e2e/run-page-states.spec.ts', 2)] };
    expect(specificationsThatRanNothing(report, listed, '/runs|/goals', sourceOf)).not.toContain(
      'tests/e2e/shell-chrome.spec.ts',
    );
  });
});

describe('portIsFree', () => {
  test('answers false for a port something already listens on, and true once it is released', () => {
    const holder = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
    const port = holder.port;
    try {
      expect(portIsFree(port)).toBe(false);
    } finally {
      holder.stop(true);
    }
    expect(portIsFree(port)).toBe(true);
  });
});

describe('probeSocketHandlers', () => {
  test('ignores the data a client sends to the port the probe holds', () => {
    expect(probeSocketHandlers.data()).toBeUndefined();
  });
});

describe('captureCount', () => {
  let directory = '';

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'design-review-count-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  test('counts the manifest lines that are not blank, and is zero without a manifest', async () => {
    expect(await captureCount(directory)).toBe(0);
    await writeFile(join(directory, 'manifest.jsonl'), '{"a":1}\n\n  \n{"a":2}\n');
    expect(await captureCount(directory)).toBe(2);
  });

  // Owner, 2026-11-19: review leads with 1920 and 1280, then 768 and 375, in both themes.
  test('writes the review order: 1920 and 1280 first, then 768 and 375, light before dark', async () => {
    const line = (route: string, width: number, colorScheme: 'light' | 'dark') =>
      JSON.stringify({ route, width, colorScheme });
    await writeFile(
      join(directory, 'manifest.jsonl'),
      [
        line('/', 375, 'light'),
        line('/', 768, 'dark'),
        line('/', 1280, 'dark'),
        line('/', 320, 'light'),
        line('/', 1920, 'light'),
        line('/', 1280, 'light'),
        line('/health', 1280, 'light'),
        line('/', 768, 'light'),
        line('/', 375, 'dark'),
      ].join('\n'),
    );
    expect(await writeReviewOrder(directory)).toBe(9);
    const written = await readFile(join(directory, 'review-order.jsonl'), 'utf8');
    const order = written
      .trim()
      .split('\n')
      .map((text) => JSON.parse(text) as { route: string; width: number; colorScheme: string });
    expect(order.map((entry) => `${entry.route}@${entry.width}/${entry.colorScheme}`)).toEqual([
      '/@1920/light',
      '/@1280/light',
      '/health@1280/light',
      '/@1280/dark',
      '/@768/light',
      '/@768/dark',
      '/@375/light',
      '/@375/dark',
      '/@320/light',
    ]);
    expect(REVIEW_WIDTH_ORDER).toEqual([1920, 1280, 768, 375]);
  });
});

describe('captureForDesignReview readiness', () => {
  test('runs the readiness condition after viewport changes and before each screenshot', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'design-review-ready-'));
    const previousCapture = process.env['INTERBOROUGH_DESIGN_REVIEW_CAPTURE'];
    const previousScheme = process.env['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME'];
    const events: string[] = [];
    const page = {
      viewportSize: () => ({ width: 1280, height: 900 }),
      async setViewportSize(size: { width: number; height: number }) {
        events.push(`viewport:${size.width}x${size.height}`);
      },
      async screenshot() {
        events.push('screenshot');
      },
      url: () => 'http://127.0.0.1/ready',
      // `now` and `expected` are the answer `resizeAndSettle` waits on: a page already settled.
      evaluate: async () => ({ viewport: { width: 1280, height: 900 }, now: 0, expected: 0 }),
      locator() {
        return {
          evaluate: async () => 1,
          // No rendered Markdown on this page, so the Markdown paint wait returns at once.
          count: async () => 0,
        };
      },
    };
    process.env['INTERBOROUGH_DESIGN_REVIEW_CAPTURE'] = directory;
    process.env['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME'] = 'light';
    try {
      await captureForDesignReview(page as never, {
        route: '/ready',
        state: 'settled',
        source: 'test',
        ready: async () => {
          events.push('ready');
        },
      });
      expect(events).toEqual([
        'ready',
        'ready',
        'screenshot',
        'viewport:1280x901',
        'ready',
        'screenshot',
        'viewport:1280x900',
        'ready',
        // The 1280 capture is repeated at 1920 by 1080, with its own stretch for the whole page.
        'viewport:1920x1080',
        'ready',
        'ready',
        'screenshot',
        'viewport:1920x1081',
        'ready',
        'screenshot',
        'viewport:1920x1080',
        'ready',
        'viewport:1280x900',
        'ready',
      ]);
    } finally {
      if (previousCapture === undefined) delete process.env['INTERBOROUGH_DESIGN_REVIEW_CAPTURE'];
      else process.env['INTERBOROUGH_DESIGN_REVIEW_CAPTURE'] = previousCapture;
      if (previousScheme === undefined)
        delete process.env['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME'];
      else process.env['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME'] = previousScheme;
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe('capture file names', () => {
  const capture = { route: '/runs', state: 'ready', source: 'runs-states.spec.ts' };

  test('say which specification and which world a screen is from', () => {
    expect(designReviewSlug(capture, 1920, 'dark', 'sample-world')).toBe(
      'runs-states--sample-world--runs--ready--1920--dark',
    );
  });

  test('differ for two specifications, two worlds and two tabs of one route and state', () => {
    const names = [
      designReviewSlug(capture, 1280, 'light', 'sample-world'),
      designReviewSlug(
        { ...capture, source: '00-showcase.spec.ts' },
        1280,
        'light',
        'sample-world',
      ),
      designReviewSlug(capture, 1280, 'light', 'stress'),
      designReviewSlug({ ...capture, tab: 'skills' }, 1280, 'light', 'sample-world'),
    ];
    expect(new Set(names).size).toBe(names.length);
  });

  test('name the scheme the page draws, not the one the run was started with', () => {
    // A specification that sets its own scheme (`test.use({ colorScheme: 'dark' })`) under a light
    // run drew a dark page and named it light, so its light and dark cases wrote one name.
    expect(drawnColorScheme({ dataTheme: null, prefersDark: true }, 'light')).toBe('dark');
    expect(drawnColorScheme({ dataTheme: null, prefersDark: false }, 'dark')).toBe('light');
    // An application theme chosen in the page wins over the system's.
    expect(drawnColorScheme({ dataTheme: 'dark', prefersDark: false }, 'light')).toBe('dark');
    expect(drawnColorScheme({ dataTheme: 'light', prefersDark: true }, 'dark')).toBe('light');
    // Nothing read: the run's own scheme.
    expect(drawnColorScheme(undefined, 'dark')).toBe('dark');
  });

  test('read the world from the host that served the page', () => {
    expect(designReviewWorld(`http://127.0.0.1:${E2E_SHOWCASE_PORT}/runs`, 'x.spec.ts')).toBe(
      'sample-world',
    );
    expect(designReviewWorld(`http://127.0.0.1:${E2E_FIRST_RUN_PORT}/`, 'x.spec.ts')).toBe(
      'first-run',
    );
    expect(designReviewWorld(`http://127.0.0.1:${E2E_PORT}/runs`, 'responsive.spec.ts')).toBe(
      'stress',
    );
    expect(designReviewWorld(`http://127.0.0.1:${E2E_PORT}/runs`, '15-view-states.spec.ts')).toBe(
      'e2e-host',
    );
  });

  describe('when a specification captures twice', () => {
    /** Runs `run` with the capture directory and light scheme set, and restores both afterwards. */
    async function withCapture(run: (directory: string) => Promise<void>): Promise<void> {
      const directory = await mkdtemp(join(tmpdir(), 'design-review-names-'));
      const previousCapture = process.env['INTERBOROUGH_DESIGN_REVIEW_CAPTURE'];
      const previousScheme = process.env['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME'];
      process.env['INTERBOROUGH_DESIGN_REVIEW_CAPTURE'] = directory;
      process.env['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME'] = 'light';
      try {
        await run(directory);
      } finally {
        if (previousCapture === undefined) delete process.env['INTERBOROUGH_DESIGN_REVIEW_CAPTURE'];
        else process.env['INTERBOROUGH_DESIGN_REVIEW_CAPTURE'] = previousCapture;
        if (previousScheme === undefined)
          delete process.env['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME'];
        else process.env['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME'] = previousScheme;
        await rm(directory, { recursive: true, force: true });
      }
    }
    const tablet = {
      viewportSize: () => ({ width: 768, height: 900 }),
      async setViewportSize() {},
      async screenshot() {},
      url: () => `http://127.0.0.1:${E2E_PORT}/runs`,
      evaluate: async () => ({ viewport: { width: 768, height: 900 }, now: 0, expected: 0 }),
      locator: () => ({ count: async () => 0, evaluate: async () => 0 }),
    };

    test('under one name, fails instead of overwriting the first screen', async () => {
      await withCapture(async () => {
        await captureForDesignReview(tablet as never, capture);
        const rejection = await rejectionOf(captureForDesignReview(tablet as never, capture));
        expect(String(rejection)).toContain(
          'Two design-review captures resolve to runs-states--e2e-host--runs--ready--768--light',
        );
      });
    });

    test('under two states, keeps both', async () => {
      await withCapture(async (directory) => {
        await captureForDesignReview(tablet as never, capture);
        await captureForDesignReview(tablet as never, { ...capture, state: 'empty' });
        expect(await captureCount(directory)).toBe(2);
      });
    });

    test('at 1280, also writes the 1920 capture, and takes the specification’s own 1920 as the same screen', async () => {
      await withCapture(async (directory) => {
        const desktop = { ...tablet, viewportSize: () => ({ width: 1280, height: 900 }) };
        await captureForDesignReview(desktop as never, capture);
        const wide = { ...tablet, viewportSize: () => ({ width: 1920, height: 1080 }) };
        await captureForDesignReview(wide as never, capture);
        const manifest = await readFile(join(directory, 'manifest.jsonl'), 'utf8');
        const widths = manifest
          .trim()
          .split('\n')
          .map((line) => (JSON.parse(line) as { width: number }).width);
        expect(widths).toEqual([1280, 1920]);
      });
    });
  });
});

describe('the boxes the Markdown paint wait puts back', () => {
  /** The outlet holding a transcript, with Markdown in it, and with `arrival` an approval waiting. */
  function markdownPage(arrival: boolean) {
    const document = new Window().document as unknown as Document;
    document.body.innerHTML = `
      <main class="weft-shell-outlet">
        <div class="chat-timeline"${arrival ? ' data-chat-arrival="settled"' : ''}>
          <article class="chat-message"><div data-cinder-markdown-node="code-block"></div></article>
        </div>
      </main>`;
    const outlet = document.querySelector('main');
    const transcript = document.querySelector('.chat-timeline');
    if (outlet === null || transcript === null) throw new Error('No outlet or transcript.');
    return { document, outlet, transcript };
  }

  test('puts the outlet back and leaves a finished transcript on the Markdown it was scrolled to, as on main', () => {
    const { document, outlet, transcript } = markdownPage(false);
    outlet.scrollTop = 30;
    transcript.scrollTop = 400;
    const boxes = markdownScrollBoxes(document);
    // The wait scrolls a Markdown node into view: the outlet and the transcript both move.
    outlet.scrollTop = 90;
    transcript.scrollTop = 326;
    restoreScrollBoxes(boxes);
    expect(outlet.scrollTop).toBe(30);
    // Put back at 400, a finished run's transcript sat 74px higher than main's screens, with the
    // command output it showed cut off under the composer.
    expect(transcript.scrollTop).toBe(326);
  });

  test('never touches a transcript where an approval waits, though its placement moved it meanwhile', () => {
    const { document, outlet, transcript } = markdownPage(true);
    outlet.scrollTop = 30;
    transcript.scrollTop = 200;
    const boxes = markdownScrollBoxes(document);
    expect(boxes.has(transcript)).toBe(false);
    // While the wait holds a node beside it, the rows settle and the approval's placement moves
    // the transcript to the card's new place.
    outlet.scrollTop = 90;
    transcript.scrollTop = 240;
    restoreScrollBoxes(boxes);
    expect(outlet.scrollTop).toBe(30);
    // Written back to 200, the transcript would be a scroll no placement made: Chat would take it
    // for the person and never place the card again.
    expect(transcript.scrollTop).toBe(240);
  });
});

describe('the waiting step a phone capture waits to reach', () => {
  test('is checked where a person scrolls to it, and the transcript is back where it stood before the browser reports the scroll', () => {
    const document = new Window().document as unknown as Document;
    document.body.innerHTML = `
      <main class="weft-shell-outlet">
        <div class="chat-timeline" data-chat-arrival="settled">
          <div data-cinder-tool-call-status="waiting">
            <div class="chat-tool-call-row">
              <span class="chat-tool-call-label">Using Issue refund 4471</span>
              <span class="chat-tool-call-status">Waiting for approval</span>
            </div>
          </div>
        </div>
      </main>`;
    const outlet = document.querySelector('main')!;
    const transcript = document.querySelector<HTMLElement>('.chat-timeline')!;
    const row = document.querySelector<HTMLElement>('.chat-tool-call-row')!;
    // Where the approval's placement left the transcript, as the capture's ready step runs.
    transcript.scrollTop = 234;
    // Centring the step scrolls the transcript (and the outlet) as a browser would.
    let scrolledTo: number | undefined;
    row.scrollIntoView = () => {
      transcript.scrollTop = 179;
      outlet.scrollTop = 12;
    };
    document.elementFromPoint = () => {
      scrolledTo = transcript.scrollTop;
      return row;
    };
    expect(waitingStepReachable(document)).toBe(true);
    // Measured at the scrolled position...
    expect(scrolledTo).toBe(179);
    // ...and put back in the same task: left at 179, Chat would hear a scroll no placement made
    // and take the transcript for the person, and every screen after would lose the card.
    expect(transcript.scrollTop).toBe(234);
    expect(outlet.scrollTop).toBe(0);
  });
});

describe('proveWitnessFrame', () => {
  /** A page whose targets sit at a document offset; scrolling to one puts it at the top. */
  function scrollingPage(offsets: Record<string, number>) {
    let scrollY = 0;
    return {
      scroll: async (locator: string) => {
        scrollY = offsets[locator] ?? 0;
      },
      measure: async (locator: string) => ({
        x: 0,
        y: (offsets[locator] ?? 0) - scrollY,
        width: 100,
        height: 40,
      }),
    };
  }
  const viewport = { width: 375, height: 900 };
  const entry = (name: string, scrolling: 'none' | 'outlet', targets: string[]) => ({
    witness: { name, scrolling },
    targets: targets.map((target) => ({ target, locator: target })),
  });

  test('holds every target of an outlet witness to the one frame after its scroll', async () => {
    const page = scrollingPage({ heading: 2000, more: 4000 });
    expect(
      await rejectionOf(
        proveWitnessFrame([entry('phone', 'outlet', ['heading', 'more'])], viewport, page),
      ),
    ).toMatchObject({ message: 'Viewport witness phone target more is outside the viewport.' });
  });

  test('a later witness scrolling the shared frame fails an earlier one it pushed out', async () => {
    const page = scrollingPage({ heading: 100, more: 2000 });
    const error = await rejectionOf(
      proveWitnessFrame(
        [entry('top', 'none', ['heading']), entry('bottom', 'outlet', ['more'])],
        viewport,
        page,
      ),
    );
    expect(error).toMatchObject({
      message: 'Viewport witness top target heading is outside the viewport.',
    });
  });

  test('passes witnesses whose targets all fit the frame', async () => {
    const page = scrollingPage({ heading: 100, filter: 300 });
    expect(
      await proveWitnessFrame(
        [entry('top', 'none', ['heading']), entry('filter', 'none', ['filter'])],
        viewport,
        scrollingPage({ heading: 100, filter: 300 }),
      ),
    ).toBeUndefined();
    expect(
      await proveWitnessFrame([entry('top', 'none', ['heading', 'filter'])], viewport, page),
    ).toBeUndefined();
  });
});

describe('nextFrame', () => {
  test('ends under a stopped page clock, which never delivers an animation frame', async () => {
    // COR-2227: Home's loading capture stops the clock (`page.clock.pauseAt`), and Playwright's
    // fake clock owns `requestAnimationFrame`, so a frame wait built on it never ended once the
    // page outgrew its viewport. Here a frame comes only as a layout observation, as it does then.
    const scope = globalThis as unknown as Record<string, unknown>;
    const saved = {
      document: scope['document'],
      requestAnimationFrame: scope['requestAnimationFrame'],
      ResizeObserver: scope['ResizeObserver'],
    };
    let observations = 0;
    let animationFramesAsked = 0;
    // An observation made inside an observer's callback is skipped for that frame and reported as
    // a ResizeObserver loop error, so each observation must start outside any callback.
    let delivering = false;
    let observedWhileDelivering = 0;
    scope['document'] ??= { documentElement: {} };
    scope['requestAnimationFrame'] = () => {
      animationFramesAsked += 1;
      return 0;
    };
    scope['ResizeObserver'] = class {
      readonly #callback: () => void;
      #disconnected = false;
      constructor(callback: () => void) {
        this.#callback = callback;
      }
      observe(): void {
        observations += 1;
        if (delivering) observedWhileDelivering += 1;
        queueMicrotask(() => {
          if (this.#disconnected) return;
          delivering = true;
          try {
            this.#callback();
          } finally {
            delivering = false;
          }
        });
      }
      disconnect(): void {
        this.#disconnected = true;
      }
    };
    const document = new Window().document;
    const savedDocument = scope['document'];
    const page = {
      evaluate: async (pageFunction: () => Promise<void>) => {
        scope['document'] = document;
        try {
          return await pageFunction();
        } finally {
          scope['document'] = savedDocument;
        }
      },
    };
    try {
      await nextFrame(page as never);
    } finally {
      if (saved.document === undefined) delete scope['document'];
      else scope['document'] = saved.document;
      scope['requestAnimationFrame'] = saved.requestAnimationFrame;
      scope['ResizeObserver'] = saved.ResizeObserver;
      scope['document'] = savedDocument;
    }
    expect(animationFramesAsked).toBe(0);
    expect(observations).toBe(2);
    expect(observedWhileDelivering).toBe(0);
  });
});

describe('capture cleanup failures', () => {
  test('preserves the original capture failure when pointer cleanup also fails', async () => {
    const captureError = new Error('original capture assertion');
    const cleanupError = new Error('page closed before pointer cleanup');
    let thrown: unknown;
    try {
      await withPointerCleanup(
        async () => {
          throw captureError;
        },
        async () => {
          throw cleanupError;
        },
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AggregateError);
    expect((thrown as AggregateError).errors).toEqual([captureError, cleanupError]);
  });
});

describe('captureDesignReview', () => {
  let directory = '';
  let saved: string | undefined;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'design-review-capture-'));
    saved = process.env['INTERBOROUGH_E2E_PORT'];
    delete process.env['INTERBOROUGH_E2E_PORT'];
  });

  afterEach(async () => {
    if (saved === undefined) delete process.env['INTERBOROUGH_E2E_PORT'];
    else process.env['INTERBOROUGH_E2E_PORT'] = saved;
    await rm(directory, { recursive: true, force: true });
  });

  interface Calls {
    out: string;
    err: string;
    probed: number[];
    commands: { command: readonly string[]; variables: Record<string, string> }[];
  }

  /** A host whose Playwright runs write `manifestLines` captures and exit with the given codes. */
  function standIn(options: {
    free?: boolean;
    exitCodes?: number[];
    manifestLines?: number;
    manifest?: string;
  }): {
    calls: Calls;
    environment: CaptureEnvironment;
  } {
    const calls: Calls = { out: '', err: '', probed: [], commands: [] };
    const exitCodes = [...(options.exitCodes ?? [])];
    const environment: CaptureEnvironment = {
      standardOutput: (text) => {
        calls.out += text;
      },
      standardError: (text) => {
        calls.err += text;
      },
      portIsFree: (port) => {
        calls.probed.push(port);
        return options.free ?? true;
      },
      async run(command, variables) {
        calls.commands.push({ command, variables });
        const lines =
          options.manifest ??
          Array.from({ length: options.manifestLines ?? 0 }, () => '{}').join('\n');
        await writeFile(
          join(variables['INTERBOROUGH_DESIGN_REVIEW_CAPTURE'] ?? '', 'manifest.jsonl'),
          lines,
        );
        return exitCodes.shift() ?? 0;
      },
    };
    return { calls, environment };
  }

  test('answers 2 for a bad command line without probing the port', async () => {
    const { calls, environment } = standIn({});
    expect(await captureDesignReview(['--scheme', 'purple'], environment)).toBe(2);
    expect(calls.err).toContain('--scheme must be');
    expect(calls.probed).toEqual([]);
  });

  test('answers 2 and names the variable to set when the end-to-end port is taken', async () => {
    process.env['INTERBOROUGH_E2E_PORT'] = '7721';
    const { calls, environment } = standIn({ free: false });
    expect(await captureDesignReview(['--out', directory], environment)).toBe(2);
    expect(calls.probed).toEqual([7721]);
    expect(calls.err).toContain('port 7721 is already in use');
    expect(calls.err).toContain('INTERBOROUGH_E2E_PORT');
    expect(calls.commands).toEqual([]);
  });

  test('runs a shard whose specification titles its tests as templates, whatever the filter says', async () => {
    // The view states title most tests `${view} is ${outcome}…`, which only exists once it runs, so
    // a shard holding that file runs Playwright for any filter (the shard once skipped itself for
    // '/capabilities' and the run captured nothing of what it named).
    const { calls, environment } = standIn({ manifestLines: 2 });
    const shardOfStates = [1, 2, 3, 4, 5, 6].find((index) => {
      const options = parseArguments(['--shard', `${index}/6`]);
      return (
        typeof options !== 'string' &&
        options.specifications.includes('tests/e2e/15-view-states.spec.ts')
      );
    });
    expect(
      await captureDesignReview(
        [
          '--out',
          directory,
          '--scheme',
          'light',
          '--shard',
          `${shardOfStates}/6`,
          '--grep',
          'Skills tab',
        ],
        environment,
      ),
    ).toBe(0);
    expect(calls.commands).toHaveLength(1);
  });

  // A shard holding neither the schedules specifications nor the templated view states, so a filter
  // for the schedules reaches none of its tests.
  const shardWithoutTheFilter = [1, 2, 3, 4, 5, 6].find((index) => {
    const options = parseArguments(['--shard', `${index}/6`]);
    return (
      typeof options !== 'string' &&
      !options.specifications.some(
        (specification) =>
          /schedules-(detail|list|states)\.spec/.test(specification) ||
          specification.includes('15-view-states.spec.ts'),
      )
    );
  });

  test.each([
    [
      {
        suites: [],
        errors: [{ message: 'Error: No tests found.\nMake sure the filter matches.' }],
      },
      0,
    ],
    [undefined, 1],
    [{ suites: [], errors: [{ message: 'Error: Browser startup failed.' }] }, 1],
  ] as const)(
    'classifies a filtered shard with no screenshots from its Playwright report',
    async (report, exitCode) => {
      const { calls, environment } = standIn({ exitCodes: [1] });
      // A startup failure may leave no new report. Never classify it from a previous run.
      if (report === undefined) {
        await writeFile(
          join(directory, 'playwright-light.json'),
          JSON.stringify({ suites: [], errors: [{ message: 'Error: No tests found.' }] }),
        );
      }
      const result = await captureDesignReview(
        [
          '--out',
          directory,
          '--scheme',
          'light',
          '--shard',
          `${shardWithoutTheFilter}/6`,
          '--grep',
          "the sample world's four schedules",
        ],
        {
          ...environment,
          async run(command, variables) {
            const path = variables['PLAYWRIGHT_JSON_OUTPUT_NAME'];
            if (report !== undefined && path !== undefined)
              await writeFile(path, JSON.stringify(report));
            return environment.run(command, variables);
          },
        },
      );
      expect(calls.commands).toHaveLength(1);
      expect(result).toBe(exitCode);
      const summary = JSON.parse(await readFile(join(directory, 'summary.json'), 'utf8'));
      expect(summary.captures).toBe(0);
      expect(summary.shard).toEqual({ index: shardWithoutTheFilter, count: 6 });
      expect(summary.clean).toBe(exitCode === 0);
    },
  );

  test('still exits 1 for a whole run, or an unfiltered shard, that captured nothing', async () => {
    const { environment } = standIn({ exitCodes: [1, 1] });
    expect(await captureDesignReview(['--out', directory, '--scheme', 'light'], environment)).toBe(
      1,
    );
    const second = standIn({ exitCodes: [1] });
    expect(
      await captureDesignReview(
        ['--out', directory, '--scheme', 'light', '--shard', '2/6'],
        second.environment,
      ),
    ).toBe(1);
  });

  test('runs Playwright once per scheme with the capture variables and writes a clean summary', async () => {
    const { calls, environment } = standIn({ manifestLines: 3 });
    const out = join(directory, 'nested', 'capture');
    expect(
      await captureDesignReview(
        ['--out', out, '--specs', 'states', '--grep', 'agents'],
        environment,
      ),
    ).toBe(0);
    expect(calls.probed).toEqual([endToEndPort()]);
    expect(calls.commands.map((call) => call.variables)).toEqual([
      {
        INTERBOROUGH_DESIGN_REVIEW_CAPTURE: out,
        INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME: 'light',
        PLAYWRIGHT_JSON_OUTPUT_NAME: join(out, 'playwright-light.json'),
      },
      {
        INTERBOROUGH_DESIGN_REVIEW_CAPTURE: out,
        INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME: 'dark',
        PLAYWRIGHT_JSON_OUTPUT_NAME: join(out, 'playwright-dark.json'),
      },
    ]);
    expect(calls.commands[0]?.command).toEqual([
      'bun',
      'scripts/run-gated-browser-suite.ts',
      '--playwright-child',
      '--reporter=list,json,./scripts/design-review-case-reporter.ts',
      'tests/e2e/15-view-states.spec.ts',
      '--grep',
      'agents',
    ]);
    expect(calls.out).toContain(
      'design review: capturing in light: bun scripts/run-gated-browser-suite.ts --playwright-child',
    );
    expect(calls.out).toContain(`design review: 3 captures in ${out}\n`);
    const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8'));
    expect(summary).toEqual({
      out,
      captures: 3,
      shard: null,
      specifications: ['tests/e2e/15-view-states.spec.ts'],
      grep: 'agents',
      runs: [
        { scheme: 'light', exitCode: 0, ranNothing: [] },
        { scheme: 'dark', exitCode: 0, ranNothing: [] },
      ],
      clean: true,
      geometry: { captures: 3, measured: 0, coarse: 0, unscaled: 0, findings: 0 },
    });
    expect(calls.out).not.toContain('geometry findings');
  });

  test('exits 1 and names a listed specification the filter reaches that ran no test', async () => {
    const stand = standIn({ manifestLines: 2 });
    const calls = stand.calls;
    // The stand-in Playwright writes a report in which the view states ran nothing.
    const environment: CaptureEnvironment = {
      ...stand.environment,
      run: async (command, variables) => {
        const code = await stand.environment.run(command, variables);
        await writeFile(
          variables['PLAYWRIGHT_JSON_OUTPUT_NAME'] ?? '',
          JSON.stringify({ suites: [] }),
        );
        return code;
      },
    };
    expect(
      await captureDesignReview(
        ['--out', directory, '--specs', 'states', '--scheme', 'light', '--grep', '/runs'],
        environment,
      ),
    ).toBe(1);
    expect(calls.err).toContain('tests/e2e/15-view-states.spec.ts ran no test in light');
    const summary = JSON.parse(await readFile(join(directory, 'summary.json'), 'utf8'));
    expect(summary.clean).toBe(false);
    expect(summary.runs[0].ranNothing).toEqual(['tests/e2e/15-view-states.spec.ts']);
  });

  test('audits what the captures measured and names the geometry report', async () => {
    await mkdir(join(directory, 'geometry'), { recursive: true });
    await writeFile(
      join(directory, 'geometry', 'agents.json'),
      JSON.stringify({
        viewport: { width: 1280, height: 800 },
        pointerCoarse: false,
        spaceScale: [],
        controls: [],
        textStyles: [
          { fontSize: 9, lineHeight: 12, fontWeight: 400, count: 1, multiline: false, sample: 'x' },
        ],
        borders: [],
        edges: [],
        stacks: [],
        leadingSpace: [],
        overlaps: [],
        insets: [],
        identifiers: [],
        captionGaps: [],
        chevrons: [],
        chrome: null,
        tooltips: [],
      }),
    );
    const manifest = JSON.stringify({
      route: '/agents',
      state: 'ready',
      source: '00-showcase.spec.ts',
      width: 1280,
      colorScheme: 'light',
      viewport: 'screens/agents.png',
      geometry: 'geometry/agents.json',
    });
    const { calls, environment } = standIn({ manifest });
    expect(await captureDesignReview(['--out', directory, '--scheme', 'light'], environment)).toBe(
      0,
    );
    expect(calls.out).toContain(
      `design review: 1 geometry findings from 1 measured captures: ${join(directory, 'geometry-report.md')}\n`,
    );
    const summary = JSON.parse(await readFile(join(directory, 'summary.json'), 'utf8'));
    expect(summary.geometry).toEqual({
      captures: 1,
      measured: 1,
      coarse: 0,
      unscaled: 1,
      findings: 1,
    });
    expect(await readFile(join(directory, 'geometry-report.md'), 'utf8')).toContain(
      'Text too small',
    );
  });

  test('keeps the captures of a run whose specification failed, and says so', async () => {
    const { calls, environment } = standIn({ exitCodes: [0, 1], manifestLines: 2 });
    expect(await captureDesignReview(['--out', directory, '--data', 'showcase'], environment)).toBe(
      0,
    );
    expect(calls.commands[0]?.command).not.toContain('--grep');
    expect(calls.out).toContain('(a specification failed; see summary.json)');
    const summary = JSON.parse(await readFile(join(directory, 'summary.json'), 'utf8'));
    expect(summary.clean).toBe(false);
    expect(summary.grep).toBeNull();
  });

  test('runs a shard whose --grep JavaScript cannot read, rather than throwing', async () => {
    const { environment } = standIn({ manifestLines: 2 });
    expect(
      await captureDesignReview(
        ['--out', directory, '--scheme', 'light', '--shard', '1/6', '--grep', '('],
        environment,
      ),
    ).toBe(0);
  });

  test('answers 1 when nothing was captured', async () => {
    const { environment } = standIn({ manifestLines: 0 });
    expect(await captureDesignReview(['--out', directory, '--scheme', 'dark'], environment)).toBe(
      1,
    );
  });

  describe('with --expect', () => {
    const line = (route: string, state: string, width: number) =>
      JSON.stringify({ route, state, width, colorScheme: 'light' });
    const expectation = (width: number) => ({
      row: '12a',
      route: '/',
      state: 'first run fresh installation',
      kind: 'first-run',
      theme: 'light',
      width,
    });

    async function expectFile(widths: number[]): Promise<string> {
      const path = join(directory, 'expected.json');
      await writeFile(
        path,
        JSON.stringify({
          version: 2,
          issue: 'COR-9',
          captures: widths.map(expectation),
          witnesses: [],
        }),
      );
      return path;
    }

    test('exits 1, naming each missing route, state and width, when a declared state was not captured', async () => {
      const { calls, environment } = standIn({
        manifest: [
          line('/', 'first run fresh installation', 1280),
          line('/', 'first run fresh installation', 375),
        ].join('\n'),
      });
      const out = join(directory, 'capture');
      const code = await captureDesignReview(
        ['--out', out, '--scheme', 'light', '--expect', await expectFile([1920, 1280, 375])],
        environment,
      );
      expect(code).toBe(1);
      expect(calls.err).toContain(
        'design review: missing capture: route /, state "first run fresh installation" (first-run), width 1920, light, declared by row 12a\n',
      );
      expect(calls.err.match(/missing capture/g)).toHaveLength(1);
      expect(calls.err).toContain('1920 captures come from chef/capture-1920 (COR-2445)');
      const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8'));
      expect(summary.coverage.complete).toBe(false);
      expect(summary.coverage.expected).toBe(3);
      expect(summary.coverage.missing).toEqual([expectation(1920)]);
      expect(summary.coverage.missingWitnesses).toEqual([]);
    });

    test('exits 0 and records complete coverage when every declared state was captured', async () => {
      const { calls, environment } = standIn({
        manifest: [1920, 1280, 375]
          .map((width) => line('/', 'first run fresh installation', width))
          .join('\n'),
      });
      const out = join(directory, 'capture');
      expect(
        await captureDesignReview(
          ['--out', out, '--scheme', 'light', '--expect', await expectFile([1920, 1280, 375])],
          environment,
        ),
      ).toBe(0);
      expect(calls.err).not.toContain('missing capture');
      const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8'));
      expect(summary.coverage).toEqual({
        expected: 3,
        missing: [],
        missingWitnesses: [],
        complete: true,
      });
    });

    describe('viewport witnesses (COR-2574)', () => {
      const witness = {
        row: '12a',
        route: '/',
        state: 'first run fresh installation',
        kind: 'first-run',
        specification: 'applications/interborough/tests/e2e/first-run.spec.ts',
        title: 'chromium e2e/first-run.spec.ts Home (/) on a phone (12a) is one column',
        world: 'e2e-host',
        name: 'phone-light',
        width: 375,
        theme: 'light',
        targets: ['role:heading:Welcome'],
        visible: 'The welcome heading is in the first phone frame.',
        scrolling: 'none',
      };
      const witnessLine = (viewport: string, witnesses = ['12a:phone-light']) =>
        JSON.stringify({
          route: '/',
          state: 'first run fresh installation',
          width: 375,
          colorScheme: 'light',
          source: 'first-run.spec.ts',
          world: 'e2e-host',
          viewport,
          witnesses,
        });

      async function witnessPlan(): Promise<string> {
        const path = join(directory, 'expected.json');
        await writeFile(
          path,
          JSON.stringify({
            version: 2,
            issue: 'COR-9',
            captures: [expectation(375)],
            witnesses: [witness],
          }),
        );
        return path;
      }

      /** Stands in for Playwright: writes the manifest, the frames it names and a JSON report. */
      function witnessRun(options: {
        manifest: string;
        frames?: readonly string[];
        selected?: number;
      }): {
        commands: { command: readonly string[]; variables: Record<string, string> }[];
        err: () => string;
        environment: CaptureEnvironment;
      } {
        const commands: { command: readonly string[]; variables: Record<string, string> }[] = [];
        let err = '';
        const environment: CaptureEnvironment = {
          standardOutput: () => {},
          standardError: (text) => {
            err += text;
          },
          portIsFree: () => true,
          async run(command, variables) {
            commands.push({ command, variables });
            const out = variables['INTERBOROUGH_DESIGN_REVIEW_CAPTURE'] ?? '';
            await writeFile(join(out, 'manifest.jsonl'), options.manifest);
            for (const frame of options.frames ?? []) {
              await mkdir(join(out, 'screens'), { recursive: true });
              await writeFile(join(out, frame), 'png');
            }
            const report = variables['PLAYWRIGHT_JSON_OUTPUT_NAME'];
            if (report !== undefined && variables['INTERBOROUGH_VIEWPORT_WITNESSES'] !== undefined)
              await writeFile(
                report,
                JSON.stringify({
                  suites: [
                    {
                      file: 'e2e/first-run.spec.ts',
                      specs: Array.from({ length: options.selected ?? 1 }, () => ({})),
                    },
                  ],
                }),
              );
            return 0;
          },
        };
        return { commands, err: () => err, environment };
      }

      test('a narrow run runs only the witness, by its literal anchored title, and writes a receipt of its viewport frame', async () => {
        const run = witnessRun({
          manifest: witnessLine('screens/first-run.png'),
          frames: ['screens/first-run.png'],
        });
        const out = join(directory, 'capture');
        expect(
          await captureDesignReview(
            ['--out', out, '--narrow', '--expect', await witnessPlan()],
            run.environment,
          ),
        ).toBe(0);
        expect(run.commands).toHaveLength(1);
        const [only] = run.commands;
        expect(only!.command).toContain('tests/e2e/first-run.spec.ts');
        expect(only!.command).not.toContain(witness.specification);
        expect(only!.command.at(-1)).toBe(
          '^chromium e2e/first\\-run\\.spec\\.ts Home \\(/\\) on a phone \\(12a\\) is one column$',
        );
        expect(only!.variables['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME']).toBe('light');
        expect(JSON.parse(only!.variables['INTERBOROUGH_VIEWPORT_WITNESSES']!)).toEqual([witness]);
        expect(JSON.parse(await readFile(join(out, 'viewport-witnesses.json'), 'utf8'))).toEqual([
          { row: '12a', name: 'phone-light', viewport: 'witnesses/screens/first-run.png' },
        ]);
        expect(only!.variables['INTERBOROUGH_DESIGN_REVIEW_CAPTURE']).toBe(join(out, 'witnesses'));
        const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8'));
        // A narrow run proves the witnesses, never the broad plan, so no round can count it.
        expect(summary.coverage).toEqual({
          expected: 0,
          missing: [],
          missingWitnesses: [],
          complete: true,
        });
      });

      test('a broad run with a plan runs the witnesses first, then every scheme', async () => {
        const run = witnessRun({
          manifest: witnessLine('screens/first-run.png'),
          frames: ['screens/first-run.png'],
        });
        const out = join(directory, 'capture');
        await captureDesignReview(
          ['--out', out, '--scheme', 'light', '--expect', await witnessPlan()],
          run.environment,
        );
        expect(
          run.commands.map(
            ({ variables }) => variables['INTERBOROUGH_VIEWPORT_WITNESSES'] !== undefined,
          ),
        ).toEqual([true, false]);
        // The broad run writes elsewhere, so it cannot overwrite the frame the targets were held to.
        expect(
          run.commands.map(({ variables }) => variables['INTERBOROUGH_DESIGN_REVIEW_CAPTURE']),
        ).toEqual([join(out, 'witnesses'), out]);
      });

      test('a broad frame cannot stand in for a witness frame, nor an earlier run vouch for this one', async () => {
        const out = join(directory, 'capture');
        // An earlier run left a proving frame and line in the witness directory.
        await mkdir(join(out, 'witnesses', 'screens'), { recursive: true });
        await writeFile(
          join(out, 'witnesses', 'manifest.jsonl'),
          witnessLine('screens/first-run.png'),
        );
        await writeFile(join(out, 'witnesses', 'screens', 'first-run.png'), 'png');
        // This run's witness wrote nothing; only the broad run's directory holds a proving line.
        let call = 0;
        const environment: CaptureEnvironment = {
          standardOutput: () => {},
          standardError: () => {},
          portIsFree: () => true,
          async run(_command, variables) {
            call += 1;
            const target = variables['INTERBOROUGH_DESIGN_REVIEW_CAPTURE'] ?? '';
            if (call === 1) {
              await writeFile(
                variables['PLAYWRIGHT_JSON_OUTPUT_NAME']!,
                JSON.stringify({ suites: [{ file: 'e2e/first-run.spec.ts', specs: [{}] }] }),
              );
              return 0;
            }
            await mkdir(join(target, 'screens'), { recursive: true });
            await writeFile(join(target, 'screens', 'first-run.png'), 'png');
            await writeFile(join(target, 'manifest.jsonl'), witnessLine('screens/first-run.png'));
            return 0;
          },
        };
        expect(
          await captureDesignReview(
            ['--out', out, '--scheme', 'light', '--expect', await witnessPlan()],
            environment,
          ),
        ).toBe(1);
        const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8'));
        expect(summary.coverage.missing).toEqual([]);
        expect(summary.coverage.missingWitnesses).toEqual([witness]);
      });

      test('fails a title that selects no test, or more than one', async () => {
        for (const selected of [0, 2]) {
          const run = witnessRun({
            manifest: witnessLine('screens/first-run.png'),
            frames: ['screens/first-run.png'],
            selected,
          });
          const out = join(directory, `capture-${selected}`);
          expect(
            await captureDesignReview(
              ['--out', out, '--narrow', '--expect', await witnessPlan()],
              run.environment,
            ),
          ).toBe(1);
          expect(run.err()).toContain(`did not resolve exactly one test`);
          expect(run.err()).toContain(`(it selected ${selected})`);
          const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8'));
          expect(summary.coverage.missingWitnesses).toEqual([witness]);
          expect(JSON.parse(await readFile(join(out, 'viewport-witnesses.json'), 'utf8'))).toEqual(
            [],
          );
        }
      });

      test('fails a witness whose test failed, even when its frame was written', async () => {
        const run = witnessRun({
          manifest: witnessLine('screens/first-run.png'),
          frames: ['screens/first-run.png'],
        });
        const failing: CaptureEnvironment = {
          ...run.environment,
          run: async (command, variables) => {
            await run.environment.run(command, variables);
            return 1;
          },
        };
        const out = join(directory, 'capture');
        expect(
          await captureDesignReview(
            ['--out', out, '--narrow', '--expect', await witnessPlan()],
            failing,
          ),
        ).toBe(1);
        expect(run.err()).toContain('failed its test (exit 1)');
      });

      test('fails a witness whose frame is missing, full-page only, or records another witness', async () => {
        const cases = [
          { manifest: witnessLine('screens/first-run.png'), frames: [] },
          {
            manifest: witnessLine('screens/first-run.full.png'),
            frames: ['screens/first-run.full.png'],
          },
          {
            manifest: witnessLine('screens/first-run.png', ['12a:phone-dark']),
            frames: ['screens/first-run.png'],
          },
        ];
        for (const [index, entry] of cases.entries()) {
          const run = witnessRun(entry);
          const out = join(directory, `capture-${index}`);
          expect(
            await captureDesignReview(
              ['--out', out, '--narrow', '--expect', await witnessPlan()],
              run.environment,
            ),
          ).toBe(1);
          expect(run.err()).toContain('missing viewport witness: row 12a, phone-light');
          expect(JSON.parse(await readFile(join(out, 'viewport-witnesses.json'), 'utf8'))).toEqual(
            [],
          );
        }
      });

      describe('the owned host and its live fixtures (COR-2910)', () => {
        const fixture = {
          check: 'agent-definition-source',
          world: 'e2e-host',
          subject: 'writer',
          expected: 'file',
        } as const;
        const dark = { ...witness, name: 'phone-dark', theme: 'dark' };

        async function planOf(witnesses: readonly Record<string, unknown>[]): Promise<string> {
          const path = join(directory, 'expected.json');
          await writeFile(
            path,
            JSON.stringify({
              version: 2,
              issue: 'COR-9',
              captures: [expectation(375)],
              witnesses,
            }),
          );
          return path;
        }

        /** A host that answers `/api/agents` with one agent of the given source, and counts its life. */
        function ownedHost(source: 'code' | 'file') {
          const life = { started: 0, stopped: 0, restarted: 0, reads: [] as string[] };
          const environment = {
            async ownHost() {
              life.started += 1;
              return {
                variables: { INTERBOROUGH_E2E_OWNED_HOST: '1', INTERBOROUGH_E2E_PORT: '7777' },
                async fetchJson(world: string, path: string) {
                  life.reads.push(`${world} ${path}`);
                  return { agents: [{ agent: 'writer', kind: source }] };
                },
                async restart() {
                  life.restarted += 1;
                },
                async stop() {
                  life.stopped += 1;
                },
              };
            },
          };
          return { life, environment };
        }

        const passing = (run: ReturnType<typeof witnessRun>, host: ReturnType<typeof ownedHost>) =>
          ({ ...run.environment, ...host.environment }) as CaptureEnvironment;

        test('a registered case on the wrong fixture fails by name before any case launches', async () => {
          const run = witnessRun({ manifest: witnessLine('screens/first-run.png') });
          const host = ownedHost('code');
          const out = join(directory, 'capture');
          const plan = await planOf([
            { ...witness, fixture },
            { ...dark, fixture },
          ]);
          expect(
            await captureDesignReview(
              ['--out', out, '--narrow', '--expect', plan],
              passing(run, host),
            ),
          ).toBe(1);
          expect(run.commands).toEqual([]);
          expect(run.err()).toContain(
            'design review: fixture check failed: agent-definition-source for "writer" on the e2e-host host expected file but observed code\n',
          );
          // Both witnesses declared one check, so the host is read once.
          expect(host.life.reads).toEqual(['e2e-host /api/agents']);
          expect(host.life).toMatchObject({ started: 1, stopped: 1 });
          const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8'));
          expect(summary.fixtureFailures).toEqual([
            'agent-definition-source for "writer" on the e2e-host host expected file but observed code',
          ]);
          expect(summary.clean).toBe(false);
          expect(summary.coverage.missingWitnesses).toHaveLength(2);
        });

        test('names an absent agent and an unreachable host without exposing a value', async () => {
          const run = witnessRun({ manifest: witnessLine('screens/first-run.png') });
          const life = { stopped: 0 };
          const unreachable = {
            async ownHost() {
              return {
                variables: {},
                async fetchJson(): Promise<unknown> {
                  throw new Error('connect ECONNREFUSED sk-secret-key');
                },
                async restart() {},
                async stop() {
                  life.stopped += 1;
                },
              };
            },
          };
          const out = join(directory, 'capture');
          expect(
            await captureDesignReview(
              ['--out', out, '--narrow', '--expect', await planOf([{ ...witness, fixture }])],
              { ...run.environment, ...unreachable },
            ),
          ).toBe(1);
          expect(run.err()).toContain('expected file but observed unreachable');
          expect(run.err()).not.toContain('sk-secret-key');
          expect(run.commands).toEqual([]);
          expect(life.stopped).toBe(1);
        });

        test('a failing first case starts no further theme or width, and its receipt keeps the case and error', async () => {
          const run = witnessRun({ manifest: witnessLine('screens/first-run.png') });
          const host = ownedHost('file');
          const failing: CaptureEnvironment = {
            ...passing(run, host),
            run: async (command, variables) => {
              await run.environment.run(command, variables);
              return 1;
            },
          };
          const out = join(directory, 'capture');
          expect(
            await captureDesignReview(
              ['--out', out, '--narrow', '--expect', await planOf([witness, dark])],
              failing,
            ),
          ).toBe(1);
          expect(run.commands).toHaveLength(1);
          expect(run.commands[0]?.variables['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME']).toBe(
            'light',
          );
          expect(host.life).toMatchObject({ started: 1, stopped: 1 });
          const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8'));
          expect(summary.stoppedAt).toMatchObject({
            row: '12a',
            name: 'phone-light',
            theme: 'light',
            title: witness.title,
            specification: witness.specification,
          });
          expect(summary.stoppedAt.error).toContain('failed its test (exit 1)');
          expect(summary.runs).toHaveLength(1);
          expect(summary.coverage.missingWitnesses).toHaveLength(2);
        });

        test('a failing first case also skips the other cases selected in the same theme', async () => {
          const run = witnessRun({ manifest: witnessLine('screens/first-run.png') });
          const host = ownedHost('file');
          const failing: CaptureEnvironment = {
            ...passing(run, host),
            run: async (command, variables) => {
              await run.environment.run(command, variables);
              return 1;
            },
          };
          const sameTheme = {
            ...witness,
            row: '12b',
            name: 'tablet-light',
            width: 768,
            title: 'chromium e2e/first-run.spec.ts Home (/) on a tablet (12b) is two columns',
          };
          const out = join(directory, 'capture');
          expect(
            await captureDesignReview(
              ['--out', out, '--narrow', '--expect', await planOf([witness, sameTheme, dark])],
              failing,
            ),
          ).toBe(1);
          expect(run.commands).toHaveLength(1);
          expect(host.life).toMatchObject({ started: 1, stopped: 1 });
          const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8'));
          expect(summary.stoppedAt).toMatchObject({ row: '12a', name: 'phone-light' });
          expect(summary.coverage.missingWitnesses).toHaveLength(3);
        });

        test('a passing first case runs once on the owned host, then the rest of the conditions use that host', async () => {
          const run = witnessRun({
            manifest: [
              witnessLine('screens/first-run.png'),
              JSON.stringify({
                ...JSON.parse(witnessLine('screens/first-run-dark.png', ['12a:phone-dark'])),
                colorScheme: 'dark',
              }),
            ].join('\n'),
            frames: ['screens/first-run.png', 'screens/first-run-dark.png'],
          });
          const host = ownedHost('file');
          const out = join(directory, 'capture');
          expect(
            await captureDesignReview(
              [
                '--out',
                out,
                '--narrow',
                '--expect',
                await planOf([
                  { ...witness, fixture },
                  { ...dark, fixture },
                ]),
              ],
              passing(run, host),
            ),
          ).toBe(0);
          // One launch per condition: the first case is not repeated, and no condition is skipped.
          expect(
            run.commands.map((call) => call.variables['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME']),
          ).toEqual(['light', 'dark']);
          for (const call of run.commands) {
            expect(call.variables['INTERBOROUGH_E2E_OWNED_HOST']).toBe('1');
            expect(call.variables['INTERBOROUGH_E2E_PORT']).toBe('7777');
          }
          // One host for the whole run, read once for the one declared check, then released.
          expect(host.life).toMatchObject({ started: 1, stopped: 1, restarted: 1 });
          expect(host.life.reads).toEqual(['e2e-host /api/agents']);
          const summary = JSON.parse(await readFile(join(out, 'summary.json'), 'utf8'));
          expect(summary.clean).toBe(true);
          expect(summary.runs).toHaveLength(2);
          expect(summary).not.toHaveProperty('stoppedAt');
          expect(summary).not.toHaveProperty('fixtureFailures');
        });

        test('restores the host between witness groups, so one case never inherits another case’s state', async () => {
          // A case that connects a provider and starts a chat (first-run.spec.ts) leaves the host
          // changed; the next group must start from a host as fresh as a newly started one.
          const events: string[] = [];
          const run = witnessRun({
            manifest: [
              witnessLine('screens/first-run.png'),
              JSON.stringify({
                ...JSON.parse(witnessLine('screens/first-run-dark.png', ['12a:phone-dark'])),
                colorScheme: 'dark',
              }),
            ].join('\n'),
            frames: ['screens/first-run.png', 'screens/first-run-dark.png'],
          });
          const host = ownedHost('file');
          const ownHost = host.environment.ownHost;
          const recording: CaptureEnvironment = {
            ...run.environment,
            async run(command, variables) {
              events.push(`run ${variables['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME']}`);
              return run.environment.run(command, variables);
            },
            async ownHost() {
              const owned = await ownHost();
              return {
                ...owned,
                async restart() {
                  events.push('restart');
                },
              };
            },
          };
          expect(
            await captureDesignReview(
              [
                '--out',
                join(directory, 'capture'),
                '--narrow',
                '--expect',
                await planOf([
                  { ...witness, fixture },
                  { ...dark, fixture },
                ]),
              ],
              recording,
            ),
          ).toBe(0);
          // The first group runs on the host as started; every later group follows a restart.
          expect(events).toEqual(['run light', 'restart', 'run dark']);
        });

        test('releases the host when a launch throws, and a broad run never owns one', async () => {
          const run = witnessRun({ manifest: witnessLine('screens/first-run.png') });
          const host = ownedHost('file');
          const throwing: CaptureEnvironment = {
            ...passing(run, host),
            run: () => Promise.reject(new Error('the launcher crashed')),
          };
          expect(
            await throwingRejectionOf(
              captureDesignReview(
                [
                  '--out',
                  join(directory, 'crash'),
                  '--narrow',
                  '--expect',
                  await planOf([witness]),
                ],
                throwing,
              ),
            ),
          ).toThrow('the launcher crashed');
          expect(host.life).toMatchObject({ started: 1, stopped: 1 });

          const broadHost = ownedHost('file');
          await captureDesignReview(
            [
              '--out',
              join(directory, 'broad'),
              '--scheme',
              'light',
              '--expect',
              await planOf([witness]),
            ],
            passing(witnessRun({ manifest: witnessLine('screens/first-run.png') }), broadHost),
          );
          expect(broadHost.life.started).toBe(0);
        });

        test('a broad run with a failing witness still runs every group and every scheme', async () => {
          const run = witnessRun({ manifest: witnessLine('screens/first-run.png') });
          const failing: CaptureEnvironment = {
            ...run.environment,
            run: async (command, variables) => {
              await run.environment.run(command, variables);
              return variables['INTERBOROUGH_VIEWPORT_WITNESSES'] === undefined ? 0 : 1;
            },
          };
          await captureDesignReview(
            [
              '--out',
              join(directory, 'broad-failing'),
              '--scheme',
              'light',
              '--expect',
              await planOf([witness, dark]),
            ],
            failing,
          );
          // Two witness groups, then the light broad capture.
          expect(run.commands).toHaveLength(3);
        });
      });

      test('refuses --narrow without a plan', async () => {
        const { calls, environment } = standIn({});
        expect(await captureDesignReview(['--narrow'], environment)).toBe(2);
        expect(calls.err).toContain('--narrow needs --expect');
      });
    });

    test('answers 2 for an expected-captures file it cannot read, and runs nothing', async () => {
      const { calls, environment } = standIn({ manifestLines: 1 });
      expect(
        await captureDesignReview(
          ['--out', directory, '--expect', join(directory, 'absent.json')],
          environment,
        ),
      ).toBe(2);
      expect(calls.commands).toEqual([]);
    });

    test('answers 2 for an empty plan, which every capture would cover', async () => {
      const { calls, environment } = standIn({ manifestLines: 1 });
      const code = await captureDesignReview(
        ['--out', directory, '--expect', await expectFile([])],
        environment,
      );
      expect(code).toBe(2);
      expect(calls.err).toContain('expects no captures');
      expect(calls.commands).toEqual([]);
    });

    test('adds no coverage to a capture run without --expect', async () => {
      const { environment } = standIn({ manifestLines: 1 });
      const out = join(directory, 'capture');
      await captureDesignReview(['--out', out, '--scheme', 'light'], environment);
      expect(
        JSON.parse(await readFile(join(out, 'summary.json'), 'utf8')).coverage,
      ).toBeUndefined();
    });
  });
});

describe('hostEnvironment', () => {
  test('probes the loopback port and runs a command with the variables added to the environment', async () => {
    const holder = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
    try {
      expect(hostEnvironment.portIsFree(holder.port)).toBe(false);
    } finally {
      holder.stop(true);
    }
    const directory = await mkdtemp(join(tmpdir(), 'design-review-host-'));
    try {
      const marker = join(directory, 'marker.txt');
      const exitCode = await hostEnvironment.run(
        [
          process.execPath,
          '-e',
          `require('node:fs').writeFileSync(${JSON.stringify(marker)}, process.env.DESIGN_REVIEW_PROBE ?? '')`,
        ],
        { DESIGN_REVIEW_PROBE: 'seen' },
      );
      expect(exitCode).toBe(0);
      expect(await readFile(marker, 'utf8')).toBe('seen');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

// COR-2952: the same revision, captured twice, differed from itself because a capture photographed
// the page as soon as its specification's assertions held, before the page's data had arrived.
describe('settling a page before it is photographed', () => {
  type Look = {
    layout?: number;
    skeletons?: number;
    fontsLoaded?: boolean;
    imagesPending?: number;
  };

  /** A page that answers each look from `looks` in turn, then keeps answering the last one. */
  function pageShowing(looks: readonly Look[]) {
    let taken = 0;
    return {
      get looksTaken() {
        return taken;
      },
      async evaluate(work: () => unknown) {
        if (String(work).includes('ResizeObserver')) return undefined;
        const look = looks[Math.min(taken, looks.length - 1)];
        taken += 1;
        return look;
      },
    };
  }
  const settled: Look = { layout: 7, skeletons: 0, fontsLoaded: true, imagesPending: 0 };
  const capture = { route: '/agents/:agent', state: 'access', source: 'x.spec.ts' };

  test('waits out a loading page until its placeholders are gone and its layout holds still', async () => {
    const page = pageShowing([
      { ...settled, skeletons: 3 },
      { ...settled, skeletons: 1, layout: 8 },
      // The table arrives: the layout changes once more before it holds.
      { ...settled, layout: 9 },
      settled,
      settled,
      settled,
    ]);
    await settleForCapture(page as never, capture);
    expect(page.looksTaken).toBe(6);
  });

  test('waits out a dialog that is still opening, and a font or image still arriving', async () => {
    const page = pageShowing([
      { ...settled, layout: 1 },
      { ...settled, layout: 2 },
      { ...settled, layout: 3, fontsLoaded: false },
      { ...settled, layout: 3, imagesPending: 1 },
      { ...settled, layout: 3 },
      { ...settled, layout: 3 },
      { ...settled, layout: 3 },
    ]);
    await settleForCapture(page as never, { ...capture, state: 'delete confirmation' });
    expect(page.looksTaken).toBe(7);
  });

  test('does not wait out the placeholders of a state that is a loading one', async () => {
    const page = pageShowing([{ ...settled, skeletons: 4 }]);
    await settleForCapture(page as never, { ...capture, state: 'list loading' });
    expect(page.looksTaken).toBe(3);
  });
});

// COR-2943: a specification that loops over both themes ran in both hosted scheme passes, and each
// pass published the other pass's explicitly themed screens under the same file names.
describe('explicitly themed cases and the capture pass', () => {
  const specificationsDirectory = join(import.meta.dir, '..', 'tests', 'e2e');

  function withScheme(scheme: string | undefined, run: () => void): void {
    const previous = process.env['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME'];
    if (scheme === undefined) delete process.env['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME'];
    else process.env['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME'] = scheme;
    try {
      run();
    } finally {
      if (previous === undefined) delete process.env['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME'];
      else process.env['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME'] = previous;
    }
  }

  test('a case owns the screens of the pass whose scheme is its theme, and only that one', () => {
    withScheme('light', () => {
      expect([ownsCapturePass('light'), ownsCapturePass('dark')]).toEqual([true, false]);
    });
    withScheme('dark', () => {
      expect([ownsCapturePass('light'), ownsCapturePass('dark')]).toEqual([false, true]);
    });
    // An unset scheme is the light pass, as the capture names its screens.
    withScheme(undefined, () => {
      expect([ownsCapturePass('light'), ownsCapturePass('dark')]).toEqual([true, false]);
    });
  });

  test('a specification that loops over both themes names no state by its theme and guards its capture', async () => {
    const problems: string[] = [];
    for await (const name of new Bun.Glob('*.spec.ts').scan(specificationsDirectory)) {
      const whole = await readFile(join(specificationsDirectory, name), 'utf8');
      const loopsOverThemes = /for \(const (\w+) of \['light', 'dark'\]/.exec(whole);
      if (loopsOverThemes === null) continue;
      // Only what the loop contains and follows: a helper above it captures in every pass by design.
      const source = whole.slice(loopsOverThemes.index);
      if (!source.includes('captureForDesignReview(')) continue;
      const variable = loopsOverThemes[1] ?? 'theme';
      // A state named by its theme is a different identity in each pass, so the pair never lines up.
      for (const line of source.split('\n')) {
        if (/^\s*(state|tab):/.test(line) && line.includes(`\${${variable}}`))
          problems.push(`${name}: ${line.trim()} names its state by the theme`);
      }
      if (!source.includes('ownsCapturePass(') && !source.includes('designReviewColorScheme()'))
        problems.push(`${name} loops over both themes and captures in both capture passes`);
    }
    expect(problems).toEqual([]);
  });
});

afterAll(() => {
  // A spawned Bun child can leave the coverage loader resolving the next late import against the
  // document origin. Keep the next UI test file from handing it a network origin.
  if (typeof window !== 'undefined' && window instanceof Window)
    window.happyDOM.setURL('about:blank');
});
