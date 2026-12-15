// Green defaults for the landing check (`landing-evidence.ts`): a fake `gh` and plan runner, and a
// provider, that let a fixture land. A test varies one input to make a refusal. No process starts.

import {
  ciEvidenceRequestKey,
  type CiEvidenceProvider,
  type CiEvidenceRequest,
  type CiEvidenceRun,
} from './ci-evidence.ts';
import type { DeliveryRequest } from './delivery-completion.ts';
import type { Runner, RunnerResult } from './process-runner.ts';

const reply = (stdout = '', code = 0, stderr = ''): RunnerResult => ({ code, stdout, stderr });

export const LANDING_RUN_ID = 4242;
export const LANDING_DIGEST = 'f'.repeat(64);

/** The identity a request pins for its one `main.yml` run (a pull-request event keeps its own digest). */
export function landingIdentity(
  request: Pick<DeliveryRequest, 'repository' | 'base' | 'revision' | 'integrationTree'>,
  pinned: { event?: CiEvidenceRequest['event']; verificationPlanDigest?: string | undefined } = {},
): CiEvidenceRequest {
  const input = {
    repository: request.repository,
    resource: 'fixture',
    base: request.base,
    candidate: request.revision,
    integrationTree: request.integrationTree,
    verificationPlanDigest: pinned.verificationPlanDigest ?? LANDING_DIGEST,
    workflow: 'Main',
    workflowPath: '.github/workflows/main.yml',
    workflowRevision: request.revision,
    event: pinned.event ?? 'workflow_dispatch',
  } satisfies Omit<CiEvidenceRequest, 'requestKey'>;
  return { ...input, requestKey: ciEvidenceRequestKey(input) };
}

/** The authenticated run the provider finds for `identity`, with `overrides` applied. */
export function landingRun(
  identity: CiEvidenceRequest,
  request: Pick<DeliveryRequest, 'base' | 'revision' | 'integrationTree'>,
  overrides: Record<string, unknown> = {},
): CiEvidenceRun {
  return {
    id: LANDING_RUN_ID,
    attempt: 1,
    repository: identity.repository,
    head: request.revision,
    base: request.base,
    integrationTree: request.integrationTree,
    event: identity.event,
    workflow: identity.workflow,
    workflowPath: identity.workflowPath,
    workflowRevision: identity.workflowRevision,
    verificationPlanDigest: identity.verificationPlanDigest,
    requestKey: identity.requestKey,
    receiptRequestKey: identity.requestKey,
    checkedRevision: request.revision,
    checkedTree: request.integrationTree,
    receiptJobs: {
      root: 'success',
      workspaces: 'success',
      tests: 'success',
      'tests-slow': 'success',
      browser: 'success',
      'test-durations': 'success',
    },
    jobs: [],
    ...overrides,
  };
}

/** A provider that answers every identity of `request` with its green run. */
export function landingProvider(
  request: Pick<DeliveryRequest, 'repository' | 'base' | 'revision' | 'integrationTree'>,
  overrides: Record<string, unknown> = {},
): Pick<CiEvidenceProvider, 'findRuns'> {
  return {
    async findRuns(identity) {
      return [landingRun(identity, request, overrides)];
    },
  };
}

export interface ListedRunFixture {
  id?: number;
  head_sha: string;
  path?: string;
  display_title?: string;
  status?: string;
  conclusion?: string;
}

/** `gh api repos/<r>/actions/runs?head_sha=<head>`: the key a fake runner answers, and its answer. */
export function runsAnswer(
  repository: string,
  head: string,
  runs: ListedRunFixture[],
): Record<string, RunnerResult> {
  return {
    [`api repos/${repository}/actions/runs?head_sha=${head}&per_page=100`]: reply(
      JSON.stringify({
        workflow_runs: runs.map((run) => ({
          id: LANDING_RUN_ID,
          path: '.github/workflows/main.yml',
          status: 'completed',
          conclusion: 'success',
          event: 'pull_request',
          ...run,
        })),
      }),
    ),
  };
}

/** The answer to `runs/<id>/jobs`: one job with `conclusion`. */
export function jobsAnswer(
  repository: string,
  id = LANDING_RUN_ID,
  conclusion = 'success',
): Record<string, RunnerResult> {
  return {
    [`api repos/${repository}/actions/runs/${id}/jobs?per_page=100`]: reply(
      JSON.stringify({ jobs: [{ name: 'Root checks', conclusion }] }),
    ),
  };
}

/**
 * `git diff --name-only -z --no-renames <base>...<head>` with every status: the changed files the landing plan
 * reads. Only this exact form is answered, so a `--diff-filter` form gets no answer and a check
 * that used one would refuse.
 */
export function changedAnswer(
  base: string,
  head: string,
  paths: string[] = ['a.ts'],
  /** `[source, destination]` for each exact rename `git diff --find-renames=100%` reports. */
  renames: readonly (readonly [string, string])[] = [],
): Record<string, RunnerResult> {
  return {
    [`diff --name-status -z --find-renames=100% -l0 --diff-filter=R ${base}...${head}`]: reply(
      renames.map(([source, destination]) => `R100\0${source}\0${destination}\0`).join(''),
    ),
    [`diff --name-only -z --no-renames ${base}...${head}`]: reply(
      paths.map((path) => `${path}\0`).join(''),
    ),
  };
}

/**
 * `inner` with the reads of a green landing answered: one finished green `main.yml` run on the head
 * the URL names, its jobs, and a diff that changes `a.ts`. Anything else goes to `inner`.
 */
export function greenLanding(inner: Runner): Runner {
  return (command, options) => {
    const url = command[0] === 'gh' && command[1] === 'api' ? (command[2] ?? '') : '';
    const runs = /^repos\/([^/]+\/[^/]+)\/actions\/runs\?head_sha=([0-9a-f]+)&per_page=100$/.exec(
      url,
    );
    if (runs !== null)
      return Object.values(
        runsAnswer(runs[1] ?? '', runs[2] ?? '', [{ head_sha: runs[2] ?? '' }]),
      )[0]!;
    if (/^repos\/[^/]+\/[^/]+\/actions\/runs\/\d+\/jobs\?per_page=100$/.test(url))
      return reply(JSON.stringify({ jobs: [{ name: 'Root checks', conclusion: 'success' }] }));
    if (
      command[0] === 'git' &&
      command[1] === 'diff' &&
      command[2] === '--name-only' &&
      command[3] === '-z' &&
      command[4] === '--no-renames' &&
      command.length === 6 &&
      command[5]?.includes('...')
    )
      return reply('a.ts\0');
    return inner(command, options);
  };
}

/** Every answer a green landing reads, for a head and base. */
export function greenLandingAnswers(
  repository: string,
  head: string,
  base: string,
): Record<string, RunnerResult> {
  return {
    ...runsAnswer(repository, head, [{ head_sha: head }]),
    ...jobsAnswer(repository),
    ...changedAnswer(base, head),
    [`diff -z --name-only --diff-filter=d ${base}...${head}`]: reply('a.ts\0'),
    [`rev-parse --verify ${head}^{commit}`]: reply(`${head}\n`),
    [`rev-parse --verify ${base}^{commit}`]: reply(`${base}\n`),
    [`rev-list --reverse ${base}..${base}`]: reply(),
  };
}

export const COMPARISON_SPEC = 'applications/interborough/tests/e2e/schedules-list.spec.ts';
export const COMPARISON_OTHER_SPEC = 'applications/interborough/tests/e2e/health-overview.spec.ts';
export const COMPARISON_PANEL_SPEC =
  'applications/interborough/tests/panels/pending-review.spec.ts';

export const CAPTURE_PRODUCER = 'applications/interborough/scripts/design-review-capture.ts';

export function mockCaptureInventory(specifications: string[]) {
  return reply(`const SPECIFICATIONS = { responsive: 'tests/e2e/responsive.spec.ts' } as const;
    const SHOWCASE_SPECIFICATIONS = ${JSON.stringify(
      specifications.map((spec) => spec.replace('applications/interborough/', '')),
    )};`);
}

/** The same scope and paired render receipts emitted by the comparison workflow. */
export function captureScope(
  base: string,
  head: string,
  paths: string[],
  spec = COMPARISON_SPEC,
  data = 'showcase',
  scheme: 'light' | 'dark' | 'both' = 'light',
) {
  const receipt = (sha: string, colorScheme: 'light' | 'dark') => ({
    sha,
    sourceMode: 'archive',
    specification: spec,
    scheme: colorScheme,
    data,
    chromiumRasterizationFlag: '--disable-gpu-rasterization',
  });
  const colorSchemes: Array<'light' | 'dark'> = scheme === 'both' ? ['light', 'dark'] : [scheme];
  return {
    beforeSha: base,
    afterSha: head,
    changedInterfacePaths: paths.toSorted(),
    selectedSpecifications: [spec],
    fixtureComponentSlugs: [],
    sourceMode: 'archive',
    scheme,
    data,
    renders: {
      before: colorSchemes.map((colorScheme) => receipt(base, colorScheme)),
      after: colorSchemes.map((colorScheme) => receipt(head, colorScheme)),
    },
  };
}

const RENDERING_SOURCE = 'applications/interborough/src/routes/schedules/page.svelte';
export const DATA_GRID_FIXTURE = 'components/core/src/components/data-grid/data-grid-fixtures.ts';
const REACH_EXPORTS = {
  button: ['Button'],
  'segmented-control': ['SegmentedControl'],
  'data-grid': ['DataGrid', 'parseDelimitedText'],
} as const;

/**
 * The tree `interborough-reach.ts` reads at the head (`treeRunner` answers for it): the Cinder
 * barrel, each component's own source, and one Interborough route that names every component the
 * tests change. A component in `unrendered` is named by no source outside its own directory.
 */
export function reachFiles(unrendered: readonly string[] = []): Record<string, string> {
  const files: Record<string, string> = {
    'components/core/src/index.ts': Object.entries(REACH_EXPORTS)
      .map(
        ([slug, names]) => `export { ${names.join(', ')} } from './components/${slug}/index.ts';`,
      )
      .join('\n'),
    [RENDERING_SOURCE]: Object.entries(REACH_EXPORTS)
      .filter(([slug]) => !unrendered.includes(slug))
      .flatMap(([, names]) => names)
      .join(' '),
  };
  for (const [slug, names] of Object.entries(REACH_EXPORTS))
    files[`components/core/src/components/${slug}/${slug}.svelte`] = names.join(' ');
  return files;
}

/** Git observations for an interface diff and a candidate with a concrete schedule witness. */
export function comparisonAnswers(base: string, head: string, paths: string[]) {
  const routes = 'applications/interborough/src/application/routes.ts';
  const names = (paths: string[]) => reply(paths.map((path) => `${path}\0`).join(''));
  const specs = [COMPARISON_SPEC, COMPARISON_OTHER_SPEC, COMPARISON_PANEL_SPEC];
  return {
    [`show ${base}:${CAPTURE_PRODUCER}`]: mockCaptureInventory(specs),
    [`show ${head}:${CAPTURE_PRODUCER}`]: mockCaptureInventory(specs),
    [`ls-tree -r --name-only -z ${base}`]: names(specs),
    [`merge-base --is-ancestor ${base} ${head}`]: reply(),
    [`merge-base --is-ancestor ${base} ${base}`]: reply(),
    [`diff --name-only -z --no-renames ${base} ${head}`]: names(paths),
    [`ls-tree -r --name-only -z ${head}`]: names([
      ...new Set([
        ...paths,
        routes,
        CAPTURE_PRODUCER,
        COMPARISON_SPEC,
        COMPARISON_OTHER_SPEC,
        COMPARISON_PANEL_SPEC,
      ]),
    ]),
    [`show ${head}:${routes}`]: reply(
      "pattern: '/schedules', load: () => import('../routes/schedules/page.svelte'),",
    ),
    [`show ${head}:${COMPARISON_SPEC}`]: reply(
      "captureForDesignReview(page, { route: '/schedules' })",
    ),
    [`show ${head}:${COMPARISON_OTHER_SPEC}`]: reply(
      "captureForDesignReview(page, { route: '/health' })",
    ),
    [`show ${head}:${COMPARISON_PANEL_SPEC}`]: reply(
      "captureForDesignReview(page, { route: '/reviews' })",
    ),
    ...Object.fromEntries(
      paths.filter((path) => path !== routes).map((path) => [`show ${head}:${path}`, reply()]),
    ),
  };
}

export function unchangedReport(beforeSha: string, afterSha: string, viewport = 'schedule') {
  return {
    beforeSha,
    afterSha,
    counts: { unchanged: 1, changed: 0, added: 0, removed: 0, resized: 0 },
    screens: [{ viewport, status: 'unchanged' }],
  };
}

/** The `git cat-file --batch` answer that reads each fixture source at `revision`. */
export function fixtureBatch(revision: string, sources: Record<string, string>) {
  const entries = Object.entries(sources);
  const input = entries.map(([path]) => `${revision}:${path}\n`).join('');
  const stdout = entries
    .map(([, source]) => `${'0'.repeat(40)} blob ${Buffer.byteLength(source)}\n${source}\n`)
    .join('');
  return { [`cat-file --batch${input}`]: reply(stdout) };
}

export const BUTTON_FIXTURE = 'components/core/src/components/button/button-fixtures.ts';
export const ACCORDION_FIXTURE = 'components/core/src/components/accordion/accordion-fixtures.ts';
export const VALID_FIXTURE = "export default [{ name: 'primary', props: { label: 'Café' } }];";

/** One fixture render of the `button` component at `sha`, as `testing/browser-fixtures` records it. */
function fixtureRender(sha: string, slug = 'button') {
  return {
    sha,
    exitCode: 0,
    shards: 6,
    requestedScope: slug,
    componentScope: slug,
    imageCount: 1,
    chromiumRasterizationFlag: '--disable-skia-runtime-opts',
  };
}

/**
 * A passing focused fixture comparison of the `button` fixture for a change to `path` between
 * `base` and `head` (`landing-fixture-comparison.ts`): the report, and the Git answers that prove
 * which fixtures each revision declares. A shared path (one no single fixture owns, such as a token
 * set) also needs the review to name `button` as its witness (`fixtureWitnesses`).
 */
export function focusedFixtureEvidence(base: string, head: string, path: string) {
  const slug = 'button';
  const renders = { before: fixtureRender(base), after: fixtureRender(head) };
  const report = {
    ...unchangedReport(base, head, `${slug}/primary.png`),
    repeatEvidence: { status: 'stable', renders, affected: [] },
    screens: [{ viewport: `${slug}/primary.png`, status: 'unchanged', component: slug }],
    scope: {
      changedInterfacePaths: [path],
      selectedSpecifications: [],
      fixtureComponentSlugs: [slug],
      armComponentSlugs: { before: [slug], after: [slug] },
      renders: { before: fixtureRender(base), after: fixtureRender(head) },
    },
  };
  const routes = 'applications/interborough/src/application/routes.ts';
  const specs = [COMPARISON_SPEC, COMPARISON_OTHER_SPEC, COMPARISON_PANEL_SPEC];
  const names = (paths: string[]) => reply(paths.map((entry) => `${entry}\0`).join(''));
  const answers = {
    [`merge-base ${base} ${head}`]: reply(base),
    [`ls-tree -r --name-only -z ${base}`]: names([...specs, BUTTON_FIXTURE]),
    [`ls-tree -r --name-only -z ${head}`]: names([
      ...new Set([path, routes, ...specs, BUTTON_FIXTURE]),
    ]),
    ...fixtureBatch(base, { [BUTTON_FIXTURE]: VALID_FIXTURE }),
    ...fixtureBatch(head, { [BUTTON_FIXTURE]: VALID_FIXTURE }),
  };
  return { report, answers, witnesses: { [path]: [slug] } };
}
