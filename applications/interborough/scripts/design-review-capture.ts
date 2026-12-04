/**
 * Captures every page of Interborough for the design review (`.agents/skills/design-review`): every
 * route holding believable content (`tests/e2e/00-showcase.spec.ts`, at 375, 768 and 1280 pixels, the
 * data for layout, hierarchy and density) and the shell's chrome in each form it takes
 * (`tests/e2e/shell-chrome.spec.ts`: the sidebar, the rail, the drawer, 320 pixels, 200% text; `tests/e2e/shell-search.spec.ts`: the search palette), Home on a
 * fresh installation (`tests/e2e/first-run.spec.ts`), every route on every tab holding the stress seed's
 * 300-character words (`tests/e2e/responsive.spec.ts`, the same widths, the data for overflow and
 * truncation), and every view loading, empty, failed, forbidden and ready, plus Health's band
 * states and the not-found page (`tests/e2e/15-view-states.spec.ts`, at 375 and 1280 pixels), in
 * light and dark.
 *
 * It runs those three Playwright specifications with `INTERBOROUGH_DESIGN_REVIEW_CAPTURE` set, so they
 * screenshot each page once it holds its content (`tests/e2e/design-review-capture.ts`), and writes
 * `manifest.jsonl` (one line per capture), `review-order.jsonl` (the same lines in the order a
 * review reads them: 1920 and 1280 first, then 768 and 375, light then dark, `reviewOrder`) and
 * `summary.json` (what ran and how it exited) beside the screenshots, then holds what each page measured to the rubric's thresholds
 * (`scripts/design-review-geometry.ts`) and writes `geometry-report.md` and `geometry-findings.json`
 * there too. Every page of a capture runs at the sample world's "now", Monday, Nov 2, 2026,
 * 10:46 AM in America/Chicago (`fixtures/sample-now.ts`): the specifications' shared fixture
 * (`tests/e2e/fixtures.ts`) fixes the browser's `Date` there and sets its time zone while
 * `INTERBOROUGH_DESIGN_REVIEW_CAPTURE` is set. A specification's own assertion failing does not
 * lose its captures, which are taken before the assertions; the summary records the exit code so
 * the reviewer knows the run was not clean.
 *
 *   bun scripts/design-review-capture.ts [--out <dir>] [--scheme light|dark|both]
 *     [--data showcase|stress|both] [--specs all|responsive|states] [--grep <pattern>]
 *     [--shard <index>/<count>] [--expect <expected-captures.json>] [--narrow] [--resume <dir>]
 *
 * A broad capture accounts for every case in `cases.json` (`design-review-cases.ts`), and a lost
 * host or browser stops it (`design-review-case-reporter.ts`). `--resume <earlier capture>` with a
 * new `--out` and otherwise the same arguments, on the same clean commit, reuses each finished case
 * whose files are intact and runs only the rest; product failures stay failed.
 *
 * `--shard` captures one shard of the specifications the other flags chose (`design-review-shards.ts`
 * plans them by weight, whole files each), so a runner takes one shard of a sweep; the workflow runs
 * each scheme's shards in parallel and merges them (`design-review-merge.ts`). A shard the filter
 * does not reach exits 0 with nothing captured, since only the merge sees the whole run.
 *
 * Every capture at 1280 pixels is repeated at 1920, and every phone capture at 320 by 640; each
 * file is named for its specification, its world (sample world, stress, first run), its route,
 * tab and state, its width and its scheme, and the capture fails when two screens resolve to one name.
 *
 * `--expect` holds the capture to the states its design rows declare (`design-review-rows.ts
 * --manifest` writes the file from the issue's `rows.resolved.json`): after the run, each expected
 * route, state, width and scheme that `manifest.jsonl` does not show is named on standard error,
 * `summary.json` records the coverage, and the run exits 1. Without it nothing is held to a plan.
 * The plan also names each declared state's physical viewport witnesses (COR-2574): before the
 * broad run, each witness's specification runs alone with its literal title, escaped and anchored,
 * as the `--grep`, and must select exactly one test, whose named targets must sit inside the
 * viewport; coverage then needs an actual viewport PNG (never a `.full.png`) that records each
 * witness, and `viewport-witnesses.json` lists every row and profile with its frame. `--narrow`
 * runs only the witnesses, for the physical review that gates accepting a broad capture.
 *
 * `--data` chooses the content: `showcase` runs only the showcase specifications, `stress` runs the
 * responsive and view-states specifications, and `both` (the default) runs every one of them. `--specs`
 * narrows the stress data to one of its two specifications, so it means `--data stress` when
 * `--data` is not given, and is refused with `--data showcase`.
 *
 * `--grep` narrows to the tests whose titles match, for example `--grep '/agents'` for a sign-off on
 * the agent pages. The default output directory is `<repository>/tmp/design-review/<time stamp>`,
 * which Git ignores. Exit 0 when at least one capture was written, 1 when none was or when a listed
 * specification that captures a route the filter matches ran no test (its titles do not name the
 * route), 2 on bad usage or when the end-to-end port is already taken.
 *
 * Playwright reuses a server already listening on the end-to-end port outside CI, which on a shared
 * host can be another checkout's build, so the capture refuses to start when that port is taken
 * and asks for a free `INTERBOROUGH_E2E_PORT` instead of screenshotting someone else's tree.
 */
import { readFileSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ensureCinderGenerated } from '../../../components/cinder/scripts/ensure-cinder-generated.ts';
import {
  WITNESS_APPLICATION_DIRECTORY,
  type FixtureWorld,
} from '../../../scripts/chef/design-rows-resolved.ts';
import { rootScriptEnvironment } from '../../../scripts/environment-configuration.ts';
import { runInProcessGroup } from '../../../scripts/process-group.ts';
import {
  CASE_CAPTURES_FILE,
  caseCounts,
  CASES_FILE,
  copyReused,
  journalFile,
  planResume,
  recordScheme,
  testList,
  type CaptureCases,
  type CaptureInputs,
  type CaseRecord,
  type InfrastructureFailure,
  type ResumePlan,
} from './design-review-cases.ts';
import { distinctFixtureChecks, failedFixtureChecks } from './design-review-fixtures.ts';
import { auditGeometry } from './design-review-geometry.ts';
import {
  describeMissing,
  missingCaptures,
  missingViewportWitnesses,
  parseCaptureManifest,
  reviewOrder,
  viewportWitnessProof,
  wideCaptureHint,
  type CapturedLine,
  type CaptureExpectation,
  type CaptureManifest,
  type ReviewOrderEntry,
} from './design-review-rows.ts';
import { parseShard, planShards } from './design-review-shards.ts';
import { endToEndPort } from './environment-configuration.ts';

const applicationDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repositoryDirectory = resolve(applicationDirectory, '..', '..');

const SPECIFICATIONS = {
  responsive: 'tests/e2e/responsive.spec.ts',
  states: 'tests/e2e/15-view-states.spec.ts',
} as const;

/**
 * The specifications that hold believable content, which `--data showcase` runs alone: every route
 * on the sample world, the shell's chrome in each form it takes and each width it is drawn at, its
 * search, its not-found and forbidden pages, the restart flow (the failed dialog and the back-up
 * confirmations), Home on a fresh installation (`first-run.spec.ts`, whose own host holds no
 * provider, agent or chat), Home on the sample world in each state the HomeAndShell board draws
 * (`home.spec.ts`), the chat list in each of its states (`chat-list.spec.ts`), and an open chat with its approval,
 * details popover, Permissions select, and its loading, offline, denied and answered-in-Reviews states
 * (`chat-page.spec.ts`), Chat on a phone and a tablet and with no provider (`chat-responsive.spec.ts`), and a chat of
 * thirty tool calls (`chat-tool-call-turn.spec.ts`), and the chat states of the ChatStates board: ended by
 * a restart, no provider, held by a disabled plugin, failed partway, not found and ended on a tool call
 * (`chat-states.spec.ts`), and New chat with Assistant, with no provider and once Assistant is
 * chosen (`chat-new.spec.ts`), New chat loading, failing to load, with no agents and failing to start
 * (`chat-new-states.spec.ts`), and choosing an agent, typing, sending the first message, starting
 * from Workflows and the chat that came of it (`chat-new-workflows.spec.ts`), Duplicate on a
 * plugin's code agent with its confirmation of what the copy leaves out, and a copy's page with a
 * changed source and an unchanged one (`agent-duplicate.spec.ts`), a plugin's code agent edited in
 * place on its Settings and Access tabs with its versions and Restore, and the read-only tabs of an
 * agent whose plugin is disabled (`agent-plugin-editing.spec.ts`), and an open chat with no
 * message yet, one deleted while open, and both with no model provider (`chat-availability.spec.ts`),
 * and the workflow builder's step cards: a step of every kind, empty lists, the catalog loading and
 * failing, the add menu, and the read-only phone (`workflow-builder-cards.spec.ts`), and the hook
 * editor and its deliveries: a plugin hook, a default hook, a withdrawn one, the secret field, a
 * delivery with a receipt and a hook with a problem (`hooks.spec.ts`), and the Hooks list in each
 * state of its board (`hooks-states.spec.ts`), and a fault's remediation and Retry on the Hooks
 * list's failed state (`fault-remediation.spec.ts`), and the Run page of a failed run that says why
 * it failed in the Bureau's words (`run-failure-explanation.spec.ts`), and a failed agent run's
 * "Explain further" (`run-explain-further.spec.ts`).
 */
/**
 * Home's states that `home.spec.ts` holds only at 1280, which it captures at 1280 and at a phone,
 * 375 and so 320 (`captureForDesignReviewWithPhone`, COR-2489).
 */
export const HOME_STATES_CAPTURED_ON_A_PHONE = [
  'loading',
  'still loading',
  'one card fails',
  'nothing waiting',
  'something needs you',
] as const;

const SHOWCASE_SPECIFICATIONS = [
  'tests/e2e/00-showcase.spec.ts',
  'tests/e2e/shell-chrome.spec.ts',
  'tests/e2e/shell-search.spec.ts',
  'tests/e2e/shell-states.spec.ts',
  'tests/e2e/schedules-list.spec.ts',
  'tests/e2e/schedules-states.spec.ts',
  'tests/e2e/schedules-new.spec.ts',
  'tests/e2e/schedules-edit.spec.ts',
  'tests/e2e/schedules-detail.spec.ts',
  'tests/e2e/health-overview.spec.ts',
  'tests/e2e/health-states.spec.ts',
  'tests/e2e/health-workers-states.spec.ts',
  'tests/e2e/13-verify-worker-contracts.spec.ts',
  'tests/e2e/06-explore-task-ledger.spec.ts',
  'tests/e2e/health-storage.spec.ts',
  'tests/e2e/health-audit.spec.ts',
  'tests/e2e/health-audit-states.spec.ts',
  'tests/e2e/27-audit.spec.ts',
  'tests/e2e/restart.spec.ts',
  'tests/e2e/settings-general.spec.ts',
  'tests/e2e/settings-allowed-models.spec.ts',
  'tests/e2e/settings-models.spec.ts',
  'tests/e2e/settings-a2a.spec.ts',
  'tests/e2e/settings-mcp.spec.ts',
  'tests/e2e/settings.spec.ts',
  'tests/e2e/settings-plugins.spec.ts',
  'tests/e2e/settings-data-and-retention.spec.ts',
  'tests/e2e/api-reference.spec.ts',
  'tests/e2e/first-run.spec.ts',
  'tests/e2e/home.spec.ts',
  // Home's two activity bands in each state their design rows name (COR-2227).
  'tests/e2e/home-activity.spec.ts',
  'tests/e2e/chat-list.spec.ts',
  'tests/e2e/chat-page.spec.ts',
  'tests/e2e/chat-sharing.spec.ts',
  'tests/e2e/27-agent-memory.spec.ts',
  'tests/e2e/27-agent-memory-share.spec.ts',
  'tests/e2e/chat-responsive.spec.ts',
  'tests/e2e/chat-tool-call-turn.spec.ts',
  'tests/e2e/chat-states.spec.ts',
  // A run in progress, a restored draft, files in the composer and a broken image (COR-2724).
  'tests/e2e/chat-composer-states.spec.ts',
  // The owner's Always approval with no arguments at three widths in both themes, and a refused
  // decision on one no longer waiting (COR-2438).
  'tests/e2e/chat-approval-wide.spec.ts',
  'tests/e2e/chat-new.spec.ts',
  'tests/e2e/chat-new-states.spec.ts',
  'tests/e2e/chat-new-workflows.spec.ts',
  'tests/e2e/workflows-list-states.spec.ts',
  // Workflow detail, its runs and its More menu on the PageWorkflow board (COR-2431).
  'tests/e2e/workflow-detail-states.spec.ts',
  'tests/e2e/agent-duplicate.spec.ts',
  'tests/e2e/agent-editor.spec.ts',
  'tests/e2e/agent-plugin-editing.spec.ts',
  // These populated pages live on the fixture plugin host, outside the sample world.
  'tests/e2e/plugin-page.spec.ts',
  'tests/e2e/chat-availability.spec.ts',
  // An archived chat, the Archived chats row and view, and a refused archive.
  'tests/e2e/chat-archive.spec.ts',
  'tests/e2e/workflow-builder-cards.spec.ts',
  // The workflow builder's JSON validation, unknown-step, write-failure and discard states
  // (COR-2432, board PageWorkflowBuilder).
  'tests/e2e/workflow-builder-states.spec.ts',
  // Run Setup's real workflow-file states: schema input, invalid input, paused, no input, capacity,
  // and scheduling (COR-2433). Its named states let the design reviewer trace every capture to a row.
  'tests/e2e/run-setup.spec.ts',
  // The Runs list and the run page in the states the sample world does not hold, and the run page
  // in each state it does (COR-2423, COR-2424).
  'tests/e2e/runs-states.spec.ts',
  // The Retrying and Failed at step filters on the Runs list, and in the workflow list's query builder (COR-2535).
  'tests/e2e/runs-failure-filters.spec.ts',
  'tests/e2e/run-page-states.spec.ts',
  'tests/e2e/run-page-live-states.spec.ts',
  // A failed instance's section on the Run page, which says why it failed in the Bureau's words
  // (COR-2533).
  'tests/e2e/run-failure-explanation.spec.ts',
  // Chat opening the failure explanation panel inline, over the result of an agent's explain call.
  'tests/e2e/failure-explanation-chat.spec.ts',
  // A failed agent run's "Explain further": the action, what a model wrote under its name and cost,
  // and the fault with no provider connected (COR-2534).
  'tests/e2e/run-explain-further.spec.ts',
  // What a run cost: a reply's details, the run page's rail, the Runs list's Cost column, a goal's
  // row and the spend threshold in Settings (COR-2525, COR-2527).
  'tests/e2e/run-cost-states.spec.ts',
  // The runs that need a look: Needs attention's run rows, a badge on a Runs list row, the Needs
  // attention filter, and the Run page's note (COR-2528).
  'tests/e2e/run-attention-states.spec.ts',
  // A working goal, Start again held, and Start again pressed (COR-2425).
  'tests/e2e/goal-page-states.spec.ts',
  // The Checks page in each state of its design rows: first use, filtered to nothing, loading,
  // failing and a Load more that failed (COR-2114).
  'tests/e2e/checks-states.spec.ts',
  // Capabilities and Connect tools in the states the sample world does not hold (COR-2435, COR-2436).
  'tests/e2e/capabilities-states.spec.ts',
  // The Goals list while its goals are read (COR-2425, row 68k).
  'tests/e2e/goals-list-states.spec.ts',
  // The shared first-use state across every top-level list (COR-2431).
  'tests/e2e/list-empty-states.spec.ts',
  // Every view loading, empty, failed and forbidden, which a route filter (`--grep '/runs'`) reaches
  // through each title's address, and the goal check's loading states.
  'tests/e2e/15-view-states.spec.ts',
  // Disable and Enable of an agent and its read-only chat, Forgot with Undo, a memory whose chat was
  // deleted, Restore, skills and reference documents; Reviews loading, resolved elsewhere, a
  // workflow review, Denied and a Done list longer than a page (COR-2429, COR-2426).
  'tests/e2e/agents-reviews-design-states.spec.ts',
  'tests/e2e/31-reviews.spec.ts',
  'tests/e2e/hooks.spec.ts',
  'tests/e2e/hooks-states.spec.ts',
  // A fault's remediation and Retry on the Hooks list's failed state and the Reviews fault row: a
  // retryable fault with a remediation, one that is not retryable, one with no remediation, and a
  // conflict in the warning tone, and the failed row under a run's hooks (COR-2560).
  'tests/e2e/fault-remediation.spec.ts',
  // The four typed-confirmation dialogs (bulk action, purge, drain, clear dead letter) in each
  // state, which no page capture sees (COR-2547). `--grep confirm-dialog-states` selects it.
  'tests/e2e/confirm-dialog-states.spec.ts',
  // The schedule editor panel, a document in a sandboxed frame that no page capture sees, in each
  // state it draws (COR-2545). `--grep schedule-editor-states` selects it.
  'tests/panels/schedule-editor-states.spec.ts',
  // The signed-in Reviews panel and its actual approved and settled refund states (COR-2618).
  'tests/panels/pending-review.spec.ts',
  // A fork's comparison with its source, the fork dialog's preview, and the run panels on a
  // workflow run's page (COR-2538). `--grep fork-comparison-states` selects it.
  'tests/e2e/fork-comparison-states.spec.ts',
  // The run comparison panel in a frame, in each state it draws (COR-2544). `--grep run-comparison-states`
  // selects it.
  'tests/panels/run-comparison-states.spec.ts',
  // The failure explanation panel, in the same kind of frame, in each state it draws (COR-2543).
  // `--grep failure-explanation-states` selects it.
  'tests/panels/failure-explanation-states.spec.ts',
  // The run timeline panel in each state it draws, likewise a frame no page capture sees (COR-2542).
  'tests/panels/run-timeline-states.spec.ts',
  // The states one step from the copy controls and inline Markdown of COR-2755 and COR-2776: the
  // Run page's More menu on Copy run ID and its toasts, the plugin problem card's Open the folder
  // and its toast, a chat title with Markdown, and a setting description with a code span.
  // `--grep copy-and-inline-markdown-states` selects it.
  'tests/e2e/copy-and-inline-markdown-states.spec.ts',
  // The states a SchemaForm opens into when it is given a schema as published: a field that is
  // also null (cleared, unset, a yes or no with Not set, a group with Set, a list with Clear), a
  // union drawn as a flat choice, and a duration, on
  // Settings General, Data and retention, run setup, a plugin's configuration and a workflow
  // step's input (COR-2774). `--grep schema-form-states` selects it.
  'tests/e2e/schema-form-states.spec.ts',
] as const;

type Scheme = 'light' | 'dark';

/** The parsed command line. */
interface Options {
  readonly out: string;
  readonly schemes: readonly Scheme[];
  readonly specifications: readonly string[];
  readonly grep: string | undefined;
  /** The shard this run captures, of the specifications the other flags chose, or `undefined` for all of them. */
  readonly shard: { readonly index: number; readonly count: number } | undefined;
  /** The expected-captures file (`design-review-rows.ts --manifest`) the capture is held to. */
  readonly expect?: string;
  /** Runs only literal row witnesses, before a broad review accepts their frames. */
  readonly narrow: boolean;
  /** An earlier attempt of this capture, whose finished cases are reused. */
  readonly resume?: string;
}

/** Reads the command line, or answers the usage error to print. */
export function parseArguments(argv: readonly string[], now = new Date()): Options | string {
  let out = join(
    repositoryDirectory,
    'tmp',
    'design-review',
    now.toISOString().replaceAll(/[:.]/g, '-'),
  );
  let schemes: Scheme[] = ['light', 'dark'];
  let stress: string[] = Object.values(SPECIFICATIONS);
  let data: 'showcase' | 'stress' | 'both' | undefined;
  let specsGiven = false;
  let grep: string | undefined;
  let shard: Options['shard'];
  let expectFile: string | undefined;
  let resumeFrom: string | undefined;
  let narrow = false;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--narrow') {
      narrow = true;
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) return `${flag ?? ''} needs a value`;
    index += 1;
    switch (flag) {
      case '--out':
        out = resolve(value);
        break;
      case '--scheme':
        if (value === 'both') schemes = ['light', 'dark'];
        else if (value === 'light' || value === 'dark') schemes = [value];
        else return `--scheme must be light, dark or both, not "${value}"`;
        break;
      case '--data':
        if (value === 'showcase' || value === 'stress' || value === 'both') data = value;
        else return `--data must be showcase, stress or both, not "${value}"`;
        break;
      case '--specs':
        if (value === 'all') stress = Object.values(SPECIFICATIONS);
        else if (value === 'responsive' || value === 'states') stress = [SPECIFICATIONS[value]];
        else return `--specs must be all, responsive or states, not "${value}"`;
        specsGiven = true;
        break;
      case '--grep':
        grep = value;
        break;
      case '--shard': {
        const parsed = parseShard(value);
        if (typeof parsed === 'string') return parsed;
        shard = parsed;
        break;
      }
      case '--expect':
        expectFile = resolve(value);
        break;
      case '--resume':
        resumeFrom = resolve(value);
        break;
      default:
        return `unknown flag ${flag ?? ''}`;
    }
  }
  if (specsGiven && data === undefined) data = 'stress';
  if (specsGiven && data === 'showcase') {
    return '--specs narrows the stress data, so it cannot be used with --data showcase';
  }
  // The narrow run is the expected plan's witnesses, so without a plan it would run nothing.
  if (narrow && expectFile === undefined) return '--narrow needs --expect <expected-captures.json>';
  if (resumeFrom !== undefined && narrow) return '--resume continues a broad capture, not --narrow';
  // The earlier attempt's receipts stay as they were: the resumed one writes beside them.
  if (resumeFrom === out) return '--resume needs an --out other than the capture it resumes';
  // A specification both lists hold (the view states) runs once, where it is first listed.
  const specifications = [
    ...new Set([
      ...(data === 'stress' ? [] : SHOWCASE_SPECIFICATIONS),
      ...(data === 'showcase' ? [] : stress),
    ]),
  ];
  return {
    out,
    schemes,
    specifications:
      shard === undefined
        ? specifications
        : (planShards(specifications, shard.count)[shard.index - 1]?.specifications ?? []),
    grep,
    shard,
    narrow,
    ...(expectFile === undefined ? {} : { expect: expectFile }),
    ...(resumeFrom === undefined ? {} : { resume: resumeFrom }),
  };
}

/** The showcase specifications, for the test that holds each one's titles to the routes it captures. */
export const SHOWCASE_SPECIFICATION_PATHS: readonly string[] = SHOWCASE_SPECIFICATIONS;

/** The routes a specification's source captures by a literal `route: '/…'`. */
export function capturedRoutes(source: string): string[] {
  return [...source.matchAll(/route:\s*'(\/[^']*)'/g)].map((match) => match[1]!);
}

/**
 * The captures a filtered run could never reach: each literal route a test captures that is in
 * neither the test's own title nor the title of the `test.describe` around it. Playwright's
 * `--grep` matches the whole title path, so a route the path does not name is skipped by a route
 * filter, and the capture silently runs nothing for it. Reads the source as text: each test is the
 * text from its `test(` to the next, and its describe is the last `test.describe(` before it.
 */
export function routesMissingFromTitles(source: string): { title: string; route: string }[] {
  const missing: { title: string; route: string }[] = [];
  for (const test of testsOf(source)) {
    for (const route of capturedRoutes(test.body)) {
      if (!test.path.includes(route)) missing.push({ title: test.title, route });
    }
  }
  return missing;
}

/**
 * Each test of a specification's source: its title, its title path (the `test.describe` around it,
 * then its own title, as Playwright's `--grep` matches them) and its text, from its `test(` to the
 * next. A title written as a template keeps its `${…}` placeholders.
 */
function testsOf(source: string): { title: string; path: string; body: string }[] {
  const markers = [
    ...source.matchAll(/\btest(\.describe)?\(\s*(`[^`]*`|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/g),
  ].map((match) => ({
    index: match.index,
    describe: match[1] !== undefined,
    title: match[2]!.slice(1, -1),
  }));
  const tests: { title: string; path: string; body: string }[] = [];
  let describe = '';
  markers.forEach((marker, position) => {
    if (marker.describe) {
      describe = marker.title;
      return;
    }
    const end = markers[position + 1]?.index ?? source.length;
    tests.push({
      title: marker.title,
      path: `${describe} ${marker.title}`,
      body: source.slice(marker.index, end),
    });
  });
  return tests;
}

/** One file's suite in Playwright's JSON report, as far as counting its tests needs it. */
type ReportSuite = {
  readonly file?: string;
  readonly specs?: readonly unknown[];
  readonly suites?: readonly ReportSuite[];
};

function escapeTitleForGrep(title: string): string {
  return title.replaceAll(/[|\\{}()[\]^$+*?.-]/g, '\\$&');
}

function testsIn(suite: ReportSuite): number {
  return (
    (suite.specs?.length ?? 0) +
    (suite.suites ?? []).reduce((sum, inner) => sum + testsIn(inner), 0)
  );
}

/**
 * The listed specifications that ran no test, from Playwright's JSON report. With `--grep`, a
 * specification is expected to run only when the title path of one of its tests matches the filter;
 * without it, every listed specification is. A capture with such a specification exits 1, so a run
 * never silently drops a specification the filter reaches.
 */
export function specificationsThatRanNothing(
  report: { readonly suites?: readonly ReportSuite[] },
  specifications: readonly string[],
  grep: string | undefined,
  sourceOf: (specification: string) => string,
): string[] {
  // Playwright names a file by its path from the configuration's `testDir` (`./tests`, so
  // `e2e/00-showcase.spec.ts`), and the list names it from the application
  // (`tests/e2e/00-showcase.spec.ts`): a report file is the listed one when the list's path ends in it.
  const files = (report.suites ?? []).flatMap((suite) =>
    suite.file === undefined ? [] : [{ file: suite.file, tests: testsIn(suite) }],
  );
  const ranIn = (specification: string): number =>
    files
      .filter(({ file }) => specification === file || specification.endsWith(`/${file}`))
      .reduce((sum, { tests }) => sum + tests, 0);
  const filter = grep === undefined ? undefined : new RegExp(grep);
  return specifications.filter((specification) => {
    // A specification the filter should reach is one with a test whose title path it matches, as
    // Playwright's `--grep` matches: a capture of a matching route under a title that does not
    // name it is the titles test's to catch (`routesMissingFromTitles`), not this one's.
    const expected =
      filter === undefined ||
      testsOf(sourceOf(specification)).some((test) => filter.test(test.path));
    return expected && ranIn(specification) === 0;
  });
}

/** The narrow run's literal title must select exactly one test in its declared specification. */
function selectedTestCount(
  report: { readonly suites?: readonly ReportSuite[] } | undefined,
  specification: string,
): number {
  return (report?.suites ?? [])
    .filter(
      (suite) => suite.file === specification || specification.endsWith(`/${suite.file ?? ''}`),
    )
    .reduce((count, suite) => count + testsIn(suite), 0);
}

/** The probe accepts connections only to hold the port, so it ignores whatever a client sends. */
export const probeSocketHandlers = {
  data(): void {},
};

/** Whether nothing listens on `port` on the loopback address, so Playwright will start its own server. */
export function portIsFree(port: number): boolean {
  try {
    const probe = Bun.listen({ hostname: '127.0.0.1', port, socket: probeSocketHandlers });
    probe.stop(true);
    return true;
  } catch {
    return false;
  }
}

/** Writes `review-order.jsonl` beside the manifest: the manifest's lines in the order a review reads them. */
export async function writeReviewOrder(out: string): Promise<number> {
  let text: string;
  try {
    text = await readFile(join(out, 'manifest.jsonl'), 'utf8');
  } catch {
    return 0;
  }
  const entries = text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as ReviewOrderEntry);
  const ordered = reviewOrder(entries);
  await writeFile(
    join(out, 'review-order.jsonl'),
    ordered.map((entry) => `${JSON.stringify(entry)}\n`).join(''),
  );
  return ordered.length;
}

/** Counts the lines of the manifest, which is one capture each. */
export async function captureCount(out: string): Promise<number> {
  try {
    const text = await readFile(join(out, 'manifest.jsonl'), 'utf8');
    return text.split('\n').filter((line) => line.trim() !== '').length;
  } catch {
    return 0;
  }
}

/**
 * The one host a narrow capture owns for its whole run: started once, observed before the first case
 * launches, used by every case, and stopped when the run ends, so no case boots a host of its own.
 */
export interface OwnedHost {
  /** Variables that make a case's launch use this host instead of starting another. */
  readonly variables: Record<string, string>;
  /** Reads JSON from a fixture world's host. */
  readonly fetchJson: (world: FixtureWorld, path: string) => Promise<unknown>;
  /**
   * Replaces the host's server with a fresh one that serves the same build, so every fixture holds
   * the state it was seeded with. A case can change a fixture (connecting a provider, creating an
   * agent) and the host never undoes it, so each group after the first starts from a restart.
   */
  readonly restart: () => Promise<void>;
  readonly stop: () => Promise<void>;
}

/** What a capture needs from the host it runs on, so a test can stand in for Playwright. */
export interface CaptureEnvironment {
  readonly standardOutput: (text: string) => void;
  readonly standardError: (text: string) => void;
  readonly portIsFree: (port: number) => boolean;
  /** Runs the capture command with the given environment variables added, answering its exit code. */
  readonly run: (command: readonly string[], variables: Record<string, string>) => Promise<number>;
  /**
   * Starts the host a narrow capture owns. Without it each case's launch starts its own, as a broad
   * capture's does.
   */
  readonly ownHost?: () => Promise<OwnedHost>;
  /**
   * The checked-out revision and whether the tree matches it. Without it, or outside a checkout, a
   * capture records no revision and nothing of it can be reused.
   */
  readonly sourceRevision?: () => { revision: string; clean: boolean };
}

/** The checkout's commit, or an empty revision where there is none (an archive of the source). */
function checkedOutRevision(): { revision: string; clean: boolean } {
  const git = (...command: string[]) =>
    Bun.spawnSync(['git', ...command], { cwd: repositoryDirectory, stderr: 'ignore' });
  const head = git('rev-parse', '--verify', 'HEAD');
  const status = git('-c', 'core.fsmonitor=false', 'status', '--porcelain');
  return head.exitCode === 0 && status.exitCode === 0
    ? { revision: head.stdout.toString().trim(), clean: status.stdout.toString().trim() === '' }
    : { revision: '', clean: false };
}

/** The host the command line runs on: the real port probe and a real child process. */
export const hostEnvironment: CaptureEnvironment = {
  standardOutput: process.stdout.write.bind(process.stdout),
  standardError: process.stderr.write.bind(process.stderr),
  portIsFree,
  sourceRevision: checkedOutRevision,
  async run(command, variables) {
    const child = Bun.spawn([...command], {
      cwd: applicationDirectory,
      env: { ...process.env, ...variables },
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    return child.exited;
  },
  // Loaded only by a narrow run: it builds the application, which a broad run never does here.
  async ownHost() {
    const { startOwnedHost } = await import('./design-review-owned-host.ts');
    return startOwnedHost();
  },
};

/** A case a run still owes: it holds nothing yet. */
const unstarted = (record: CaseRecord): CaseRecord => ({
  case: record.case,
  file: record.file,
  titles: record.titles,
  outcome: 'unstarted',
  screens: [],
  artifacts: [],
});

/** Captures what the command line names and answers the exit code. */
export async function captureDesignReview(
  argv: readonly string[] = process.argv.slice(2),
  environment: CaptureEnvironment = hostEnvironment,
): Promise<number> {
  const options = parseArguments(argv);
  if (typeof options === 'string') {
    environment.standardError(`${options}\n`);
    return 2;
  }
  let expected: CaptureManifest | undefined;
  if (options.expect !== undefined) {
    const read = parseCaptureManifest(await readFile(options.expect, 'utf8').catch(() => ''));
    if (typeof read === 'string') {
      environment.standardError(`design review: ${options.expect}: ${read}\n`);
      return 2;
    }
    expected = read;
  }
  // A plan with only uncaptured declarations has no Playwright work in either capture mode.
  const declarationOnly = expected?.captures.length === 0 && expected.witnesses.length === 0;
  const port = endToEndPort();
  if (!declarationOnly && !environment.portIsFree(port)) {
    environment.standardError(
      `design review: port ${port} is already in use, and Playwright would capture whatever server holds it. Set INTERBOROUGH_E2E_PORT to a free port (it uses that one and the six after it) and run again.\n`,
    );
    return 2;
  }
  const inputs: CaptureInputs = {
    ...(environment.sourceRevision?.() ?? { revision: '', clean: false }),
    data: argv.includes('--data') ? (argv[argv.lastIndexOf('--data') + 1] ?? '') : 'both',
    schemes: options.schemes,
    specifications: options.specifications,
    grep: options.grep ?? null,
    shard: options.shard ?? null,
    expectation:
      options.expect === undefined
        ? null
        : new Bun.CryptoHasher('sha256').update(await readFile(options.expect)).digest('hex'),
  };
  // Everything a resume could refuse is settled before anything is written or run.
  let resume: ResumePlan | undefined;
  const testLists = new Map<Scheme, string>();
  if (options.resume !== undefined) {
    const planned = await planResume(options.resume, inputs);
    const problem =
      typeof planned === 'string'
        ? planned
        : (await Bun.file(join(options.out, 'manifest.jsonl')).exists())
          ? `${options.out} already holds a capture`
          : undefined;
    if (problem !== undefined || typeof planned === 'string') {
      environment.standardError(`design review: cannot resume: ${problem ?? ''}\n`);
      return 2;
    }
    resume = planned;
    for (const scheme of options.schemes) {
      const outstanding = resume.outstanding[scheme];
      if (outstanding === undefined || outstanding.length === 0) continue;
      const listed = testList(outstanding);
      if ('unlisted' in listed) {
        environment.standardError(
          `design review: cannot resume: Playwright's test list cannot name "${listed.unlisted}"\n`,
        );
        return 2;
      }
      testLists.set(scheme, listed.list);
    }
  }
  await mkdir(options.out, { recursive: true });
  // A shard the filter does not reach has nothing to capture, which is not a failure: the merge
  // judges the whole run, and Playwright would exit 1 with "No tests found" for it.
  if (!declarationOnly && options.shard !== undefined && !shardHasTests(options)) {
    environment.standardOutput(
      `design review: shard ${options.shard.index}/${options.shard.count} holds no test the filter reaches\n`,
    );
    await writeFile(
      join(options.out, 'summary.json'),
      `${JSON.stringify({ out: options.out, captures: 0, shard: options.shard, specifications: options.specifications, grep: options.grep ?? null, runs: [], clean: true }, null, 2)}\n`,
    );
    return 0;
  }
  const runs: {
    scheme: Scheme;
    exitCode: number;
    ranNothing: string[];
    emptySelection?: true;
  }[] = [];
  const failedWitnesses: CaptureManifest['witnesses'][number][] = [];
  // The witnesses capture into their own directory, run by run: a broad run's frame of the same
  // slug would otherwise overwrite the one the targets were checked against, and an earlier run's
  // frames left in a reused directory would vouch for this one.
  const witnessDirectory = join(options.out, WITNESS_DIRECTORY);
  await rm(witnessDirectory, { recursive: true, force: true });
  let stoppedAt: StoppedCase | undefined;
  let fixtureFailures: string[] = [];
  let owned: OwnedHost | undefined;
  try {
    if (expected !== undefined) {
      await mkdir(witnessDirectory, { recursive: true });
      // A narrow capture owns one host for all its cases and checks the live fixtures it declared
      // there before any case launches: a registered case on the wrong fixture fails by name now,
      // not after a hang guard per theme (COR-2910).
      if (!declarationOnly && options.narrow && environment.ownHost !== undefined) {
        owned = await environment.ownHost();
        fixtureFailures = await failedFixtureChecks(
          distinctFixtureChecks(expected.witnesses),
          owned.fetchJson,
        );
        for (const failure of fixtureFailures) {
          environment.standardError(`design review: fixture check failed: ${failure}\n`);
        }
        if (fixtureFailures.length > 0) {
          failedWitnesses.push(...expected.witnesses);
          runs.push({
            scheme: expected.witnesses[0]?.theme ?? 'light',
            exitCode: 1,
            ranNothing: [],
          });
        }
      }
      if (fixtureFailures.length === 0) {
        stoppedAt = await runWitnessGroups(
          options,
          expected,
          environment,
          witnessDirectory,
          owned,
          {
            failedWitnesses,
            runs,
          },
        );
      }
    }
  } finally {
    await owned?.stop();
  }
  const broadSchemes = options.narrow || declarationOnly ? [] : options.schemes;
  if (broadSchemes.length > 0) {
    await rm(join(options.out, CASE_CAPTURES_FILE), { force: true });
    if (resume !== undefined && options.resume !== undefined)
      await copyReused(options.resume, options.out, resume.reused);
  }
  const cases: Record<string, CaseRecord[]> = {};
  const infrastructure: InfrastructureFailure[] = [];
  for (const scheme of broadSchemes) {
    const reused = resume?.reused[scheme] ?? [];
    const outstanding = resume?.outstanding[scheme];
    // A lost host stops the shard: what it had not started is recorded, for a fresh host.
    if (infrastructure.length > 0) {
      const listed = outstanding ?? Object.values(cases)[0] ?? [];
      cases[scheme] = [
        ...reused,
        ...listed.map(({ reusedFrom: _reusedFrom, ...record }) => unstarted(record)),
      ];
      continue;
    }
    if (outstanding?.length === 0) {
      cases[scheme] = reused;
      runs.push({ scheme, exitCode: 0, ranNothing: [] });
      continue;
    }
    // The JSON report says how many tests each specification ran, so one that ran none is named.
    const report = join(options.out, `playwright-${scheme}.json`);
    await rm(report, { force: true });
    await rm(join(options.out, journalFile(scheme)), { force: true });
    const list = testLists.get(scheme);
    const listFile = join(options.out, `outstanding-${scheme}.txt`);
    if (list !== undefined) await writeFile(listFile, list);
    const command = [
      'bun',
      'scripts/run-gated-browser-suite.ts',
      '--playwright-child',
      '--reporter=list,json,./scripts/design-review-case-reporter.ts',
      ...options.specifications,
      ...(options.grep === undefined ? [] : ['--grep', options.grep]),
      ...(list === undefined ? [] : ['--test-list', listFile]),
    ];
    environment.standardOutput(`design review: capturing in ${scheme}: ${command.join(' ')}\n`);
    const exitCode = await environment.run(command, {
      INTERBOROUGH_DESIGN_REVIEW_CAPTURE: options.out,
      INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME: scheme,
      PLAYWRIGHT_JSON_OUTPUT_NAME: report,
    });
    const accounted = await recordScheme(options.out, scheme);
    infrastructure.push(...accounted.infrastructure);
    const ran = new Set(accounted.records.map((record) => record.case));
    cases[scheme] = [
      ...reused,
      ...accounted.records,
      // A host that never started lists nothing, so what was outstanding still is.
      ...(outstanding ?? []).filter((record) => !ran.has(record.case)).map(unstarted),
    ];
    // A resumed run is held only to the specifications it had cases left to run, and a stopped one
    // to none: its report ends where the host did.
    const expectedSpecifications =
      outstanding === undefined
        ? options.specifications
        : options.specifications.filter((specification) =>
            outstanding.some((record) => specification === `tests/${record.file}`),
          );
    // A run that wrote no report (it never started) is judged by its exit code alone.
    const written = await readReport(report);
    const ranNothing =
      written === undefined || accounted.infrastructure.length > 0
        ? []
        : specificationsThatRanNothing(written, expectedSpecifications, options.grep, (path) =>
            readSourceOf(path),
          );
    for (const specification of ranNothing) {
      environment.standardError(
        `design review: ${specification} ran no test in ${scheme}; its titles may not name the route the filter asks for\n`,
      );
    }
    const reportError = written?.errors?.[0]?.message;
    const emptySelection =
      options.shard !== undefined &&
      options.grep !== undefined &&
      exitCode === 1 &&
      ranNothing.length === 0 &&
      Array.isArray(written?.suites) &&
      written.suites.length === 0 &&
      Array.isArray(written.errors) &&
      written.errors.length === 1 &&
      typeof reportError === 'string' &&
      reportError.split(/\r?\n/, 1)[0] === 'Error: No tests found.';
    runs.push({ scheme, exitCode, ranNothing, ...(emptySelection ? { emptySelection } : {}) });
  }
  // A narrow run's captures are its witness frames; a broad run's are the plan's.
  const captures = declarationOnly
    ? 0
    : await captureCount(options.narrow ? witnessDirectory : options.out);
  await writeReviewOrder(options.out);
  const geometry = await auditGeometry(options.out);
  const ranNothing = runs.some((run) => run.ranNothing.length > 0);
  // Coverage comes before anything else counts: a declared state that no capture shows is named,
  // and the run exits 1 (`design-rounds.ts` counts only a capture whose coverage is complete).
  const coverage =
    expected === undefined
      ? undefined
      : await coverageOf(options.out, expected, environment, !options.narrow, failedWitnesses);
  if (broadSchemes.length > 0) {
    const accounted: CaptureCases = { version: 1, inputs, schemes: cases, infrastructure };
    await writeFile(join(options.out, CASES_FILE), `${JSON.stringify(accounted, null, 2)}\n`);
  }
  const counts = caseCounts(cases);
  // Cases no run finished: a fresh host owes them.
  const owed = counts['infrastructure']! + counts['interrupted']! + counts['unstarted']!;
  const accountedFor = Object.values(cases).some((records) => records.length > 0);
  const summary = {
    out: options.out,
    captures,
    shard: options.shard ?? null,
    specifications: options.specifications,
    grep: options.grep ?? null,
    runs,
    clean:
      runs.every((run) => run.exitCode === 0 || run.emptySelection === true) &&
      !ranNothing &&
      owed === 0 &&
      infrastructure.length === 0 &&
      counts['failed'] === 0,
    ...(accountedFor ? { cases: counts } : {}),
    ...(infrastructure[0] === undefined ? {} : { infrastructure: infrastructure[0] }),
    ...(options.resume === undefined ? {} : { resumedFrom: options.resume }),
    ...(fixtureFailures.length === 0 ? {} : { fixtureFailures }),
    ...(stoppedAt === undefined ? {} : { stoppedAt }),
    geometry,
    ...(coverage === undefined ? {} : { coverage }),
  };
  await writeFile(join(options.out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  if (geometry.measured > 0) {
    environment.standardOutput(
      `design review: ${geometry.findings} geometry findings from ${geometry.measured} measured captures: ${join(options.out, 'geometry-report.md')}\n`,
    );
  }
  environment.standardOutput(
    `design review: ${captures} captures in ${options.out}${summary.clean ? '' : ' (a specification failed; see summary.json)'}\n`,
  );
  // Only a lost host or browser changes the exit: cases a product failure left unrun keep the
  // capture's exit as it was, and its summary unclean.
  if (infrastructure[0] !== undefined) {
    environment.standardError(
      `design review: lost the ${infrastructure[0].kind} in ${infrastructure[0].scheme}: ${infrastructure[0].message}. ${owed} case(s) need a fresh host: run this again with --resume ${options.out} and a new --out.\n`,
    );
    return 1;
  }
  if ((declarationOnly || captures > 0) && !ranNothing) return (coverage?.complete ?? true) ? 0 : 1;
  // An empty selection is expected only when Playwright reported it. The merge still requires
  // captures from the run as a whole.
  if (runs.length > 0 && runs.every((run) => run.emptySelection === true)) return 0;
  return 1;
}

/** The first witness case a narrow run stopped at, with the error that stopped it. */
interface StoppedCase {
  row: string;
  name: string;
  specification: string;
  title: string;
  theme: Scheme;
  error: string;
}

/**
 * Runs each witness group (one specification, title and theme, so one Playwright launch) in order.
 * A narrow run stops at the first group that fails and reports it, so a wrong case costs one launch
 * and no further theme or width starts (COR-2910); a broad run's groups all run, as before. Every
 * launch uses the owned host when the run has one.
 */
async function runWitnessGroups(
  options: Options,
  expected: CaptureManifest,
  environment: CaptureEnvironment,
  witnessDirectory: string,
  owned: OwnedHost | undefined,
  outcome: {
    readonly failedWitnesses: CaptureManifest['witnesses'][number][];
    readonly runs: { scheme: Scheme; exitCode: number; ranNothing: string[] }[];
  },
): Promise<StoppedCase | undefined> {
  const groups = [
    ...Map.groupBy(
      expected.witnesses,
      (witness) => `${witness.specification}\0${witness.title}\0${witness.theme}`,
    ).values(),
  ];
  for (const [groupIndex, witnesses] of groups.entries()) {
    const witness = witnesses[0]!;
    // The first group runs on the host as started (its fixtures were just checked); each later one
    // follows a restart, as it would have had a server of its own before the host was shared.
    if (groupIndex > 0) await owned?.restart();
    // One report per run, removed first, so a run that writes none is never judged by another's.
    const report = join(options.out, `playwright-witness-${groupIndex + 1}.json`);
    await rm(report, { force: true });
    const command = [
      'bun',
      'scripts/run-gated-browser-suite.ts',
      '--playwright-child',
      '--reporter=list,json',
      // Playwright runs in the application directory; the manifest validated the prefix.
      witness.specification.slice(WITNESS_APPLICATION_DIRECTORY.length),
      '--grep',
      `^${escapeTitleForGrep(witness.title)}$`,
    ];
    environment.standardOutput(
      `design review: witnessing row ${witness.row} ${witness.name}: ${command.join(' ')}\n`,
    );
    const exitCode = await environment.run(command, {
      ...owned?.variables,
      INTERBOROUGH_DESIGN_REVIEW_CAPTURE: witnessDirectory,
      INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME: witness.theme,
      INTERBOROUGH_VIEWPORT_WITNESSES: JSON.stringify(witnesses),
      PLAYWRIGHT_JSON_OUTPUT_NAME: report,
    });
    // A witness counts only from a run that selected exactly its one test and passed: a frame
    // another test wrote, or one taken before a failed assertion, proves nothing about this one.
    const selected = selectedTestCount(await readReport(report), witness.specification);
    let error: string | undefined;
    if (selected !== 1) {
      error = `viewport witness row ${witness.row} ${witness.name} did not resolve exactly one test for ${witness.specification} title "${witness.title}" (it selected ${selected})`;
      outcome.failedWitnesses.push(...witnesses);
      outcome.runs.push({ scheme: witness.theme, exitCode: 1, ranNothing: [] });
    } else {
      if (exitCode !== 0) {
        error = `viewport witness row ${witness.row} ${witness.name} failed its test (exit ${exitCode}) for ${witness.specification} title "${witness.title}"`;
        outcome.failedWitnesses.push(...witnesses);
      }
      outcome.runs.push({ scheme: witness.theme, exitCode, ranNothing: [] });
    }
    if (error === undefined) continue;
    environment.standardError(`design review: ${error}\n`);
    if (!options.narrow) continue;
    for (const skipped of groups.slice(groupIndex + 1)) outcome.failedWitnesses.push(...skipped);
    return {
      row: witness.row,
      name: witness.name,
      specification: witness.specification,
      title: witness.title,
      theme: witness.theme,
      error,
    };
  }
  return undefined;
}

/** Whether any listed specification has a test whose title path the filter matches (all do without one). */
function shardHasTests(options: Options): boolean {
  if (options.grep === undefined) return options.specifications.length > 0;
  let filter: RegExp;
  try {
    filter = new RegExp(options.grep);
  } catch {
    // A pattern JavaScript cannot read is not ruled out here: Playwright runs and reports it.
    return options.specifications.length > 0;
  }
  // A title written as a template (`${view} is ${state}…`) is only known once it runs, so it may be
  // one the filter reaches: only a title that is plain text can be ruled out from the source.
  return options.specifications.some((specification) =>
    testsOf(readSourceOf(specification)).some(
      (test) => test.path.includes('${') || filter.test(test.path),
    ),
  );
}

/** What a capture covered of the captures a manifest expects. */
interface Coverage {
  readonly expected: number;
  readonly missing: readonly CaptureExpectation[];
  readonly missingWitnesses: CaptureManifest['witnesses'];
  readonly complete: boolean;
}

/** The subdirectory of a capture the viewport witness runs write their frames and manifest to. */
const WITNESS_DIRECTORY = 'witnesses';

/** The lines of a directory's `manifest.jsonl`, none when it has none. */
async function capturedLines(directory: string): Promise<CapturedLine[]> {
  const text = await readFile(join(directory, 'manifest.jsonl'), 'utf8').catch(() => '');
  const lines: CapturedLine[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      lines.push(JSON.parse(line) as CapturedLine);
    } catch {
      // A torn line shows nothing, so what it would have shown is reported missing.
    }
  }
  return lines;
}

/** Holds the capture's `manifest.jsonl` to an expected-captures manifest, naming each one missing. */
async function coverageOf(
  out: string,
  manifest: CaptureManifest,
  environment: CaptureEnvironment,
  includeCaptures: boolean,
  failedWitnesses: CaptureManifest['witnesses'],
): Promise<Coverage> {
  const lines = await capturedLines(out);
  const missing = includeCaptures ? missingCaptures(manifest.captures, lines) : [];
  // Witnesses are proven only by the witness runs' own frames, never by a broad run's.
  const witnessDirectory = join(out, WITNESS_DIRECTORY);
  const witnessLines = await capturedLines(witnessDirectory);
  const framed = await Promise.all(
    witnessLines.map(async (line) => {
      const viewport = line.viewport;
      if (
        typeof viewport !== 'string' ||
        !viewport.startsWith('screens/') ||
        !viewport.endsWith('.png') ||
        viewport.includes('..') ||
        viewport.endsWith('.full.png')
      )
        return undefined;
      return (await Bun.file(join(witnessDirectory, viewport)).exists()) ? line : undefined;
    }),
  );
  const physicalLines = framed.filter((line): line is CapturedLine => line !== undefined);
  // A witness whose run selected no single test, or failed, is missing whatever frames exist.
  const failed = new Set(failedWitnesses);
  const unproven = new Set(missingViewportWitnesses(manifest.witnesses, physicalLines));
  const missingWitnesses = manifest.witnesses.filter(
    (witness) => failed.has(witness) || unproven.has(witness),
  );
  for (const entry of missing)
    environment.standardError(`design review: ${describeMissing(entry)}\n`);
  const hint = wideCaptureHint(missing);
  if (hint !== undefined) environment.standardError(`design review: ${hint}\n`);
  for (const witness of missingWitnesses)
    environment.standardError(
      `design review: missing viewport witness: row ${witness.row}, ${witness.name}, ${witness.specification}, title "${witness.title}", ${witness.world}, ${witness.width}px ${witness.theme}; expected ${witness.visible}\n`,
    );
  // The receipt, row by row: each proven witness and the actual viewport frame that proves it.
  const receipt = manifest.witnesses.flatMap((witness) => {
    const line = failed.has(witness) ? undefined : viewportWitnessProof(witness, physicalLines);
    return line === undefined
      ? []
      : [
          {
            row: witness.row,
            name: witness.name,
            viewport: `${WITNESS_DIRECTORY}/${line.viewport}`,
          },
        ];
  });
  await writeFile(join(out, 'viewport-witnesses.json'), `${JSON.stringify(receipt, null, 2)}\n`);
  return {
    expected: includeCaptures ? manifest.captures.length : 0,
    missing,
    missingWitnesses,
    complete: missing.length === 0 && missingWitnesses.length === 0,
  };
}

interface CaptureReport {
  readonly suites?: ReportSuite[];
  readonly errors?: { readonly message?: unknown }[];
}

/** Playwright's JSON report, or `undefined` when the run wrote none. */
async function readReport(path: string): Promise<CaptureReport | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as CaptureReport;
  } catch {
    return undefined;
  }
}

/** A listed specification's source, or nothing when it cannot be read. */
function readSourceOf(specification: string): string {
  try {
    return readFileSync(join(applicationDirectory, specification), 'utf8');
  } catch {
    return '';
  }
}

/**
 * {@link hostEnvironment}, running its commands in a process group of their own, so a Playwright
 * run and the server it starts end together.
 */
export function inProcessGroup<Environment extends { run: CaptureEnvironment['run'] }>(
  environment: Environment,
): Environment {
  return {
    ...environment,
    run: (command, variables) =>
      runInProcessGroup(command, {
        environment: { ...rootScriptEnvironment(), ...variables },
        cwd: applicationDirectory,
      }),
  };
}

if (import.meta.main) {
  // The capture builds Interborough, which imports Cinder's generated files.
  await ensureCinderGenerated();
  process.exitCode = await captureDesignReview(undefined, inProcessGroup(hostEnvironment));
}
