export const meta = {
  name: 'finish-cinder-package-split',
  description:
    'Deliver the next releasable issue of the Cinder package split (P-COR-101): survey, groom and brief, deliver-issue, structural comparison. Never merges.',
  whenToUse:
    'Run once per stage until the project has no open issue. Land each READY_TO_LAND result with deliver.ts, then run it again.',
  phases: [
    {
      title: 'survey',
      detail: 'live Linear states, blockers, lease, main and nightly',
      model: 'haiku',
    },
    { title: 'prepare', detail: 'groom, claim and brief each selected issue', model: 'sonnet' },
    { title: 'deliver', detail: 'the deliver-issue workflow: worker, checks, review, evidence' },
    { title: 'structure', detail: 'project comparison against the base', model: 'sonnet' },
  ],
};

// One run takes the project one stage forward: the first issue of the serial chain whose native
// blockers are all completed, and COR-2086 (the playground shell) beside it once it is releasable.
// The chain cannot be built ahead of its merges: each issue starts from a `main` that holds the one
// before it, and the family layers are derived again after every extraction. So this workflow stops
// at the landing boundary, the coordinator lands with `delivery-request.ts prepare` and
// `deliver.ts`, and the next run reads Linear again and takes the next stage.
//
// args: { run: string (the chef run's note name; required, it holds the project lease),
//         only?: string[] (restrict the selection to these issues),
//         withShell?: boolean (false keeps COR-2086 out of this run) }

// The slug id `linear.ts` resolves a project by; the full URL slug is refused.
const PROJECT = '472945464c56';
const REPOSITORY = 'stevekinney/corvidae';
const SHELL = 'COR-2086';
// The project's sequence. Linear's blockers decide what is releasable; this only orders ties.
const ORDER = [
  'COR-2081',
  'COR-2082',
  'COR-2083',
  'COR-2084',
  'COR-2085',
  'COR-2087',
  'COR-2088',
  'COR-2089',
  'COR-2090',
  'COR-2091',
  SHELL,
  'COR-2092',
  'COR-2094',
];
// Structural moves: the project's Verification section compares these against the base.
const STRUCTURAL = [
  'COR-2082',
  'COR-2083',
  'COR-2084',
  'COR-2087',
  'COR-2088',
  'COR-2089',
  'COR-2090',
  'COR-2091',
  'COR-2094',
];
// The steps on which the project verifies an installed public tarball: the rename, the
// shared-package moves, the first family extraction, and closeout.
const TARBALL = ['COR-2082', 'COR-2083', 'COR-2084', 'COR-2087', 'COR-2094'];

const SURVEY_SCHEMA = {
  type: 'object',
  properties: {
    root: { type: 'string', description: 'git rev-parse --show-toplevel' },
    base: { type: 'string', description: 'full SHA of the fetched origin/main' },
    nightly: { type: 'string', description: 'first line of nightly.ts status' },
    leaseExit: { type: 'integer' },
    leaseLine: { type: 'string' },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          state: { type: 'string' },
          openBlockers: { type: 'array', items: { type: 'string' } },
          blockersReadable: { type: 'boolean' },
        },
        required: ['id', 'state', 'openBlockers', 'blockersReadable'],
      },
    },
  },
  required: ['root', 'base', 'nightly', 'leaseExit', 'leaseLine', 'issues'],
};

const PREPARE_SCHEMA = {
  type: 'object',
  properties: {
    issue: { type: 'string' },
    groomExit: { type: 'integer' },
    groomSummary: { type: 'string' },
    claimExit: { type: 'integer' },
    claimLine: { type: 'string' },
    briefExit: { type: 'integer' },
    identifier: { type: 'string' },
    briefPath: { type: 'string' },
    route: { type: 'string' },
    base: { type: 'string' },
    paths: { type: 'array', items: { type: 'string' } },
    needsResolvedRows: { type: 'boolean' },
    error: { type: 'string' },
  },
  required: ['issue', 'groomExit', 'groomSummary', 'claimExit', 'briefExit', 'briefPath'],
};

const STRUCTURE_SCHEMA = {
  type: 'object',
  properties: {
    issue: { type: 'string' },
    head: { type: 'string' },
    verdict: { type: 'string', enum: ['pass', 'fail', 'unverified'] },
    rows: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          check: { type: 'string' },
          verdict: { type: 'string', enum: ['same', 'differs', 'unverified'] },
          evidence: { type: 'string' },
        },
        required: ['check', 'verdict', 'evidence'],
      },
    },
    worktreeClean: { type: 'boolean' },
  },
  required: ['issue', 'head', 'verdict', 'rows', 'worktreeClean'],
};

function stop(reason, extra) {
  log(`stopped: ${reason}`);
  return { status: 'STOPPED', reason, ...extra };
}

function survey(run) {
  return agent(
    [
      `You are a read-mostly lookup for the Linear project ${PROJECT} in ${REPOSITORY}. Run these from the repository checkout you are in and return what they print. Change no file and no issue.`,
      '0. If `node_modules` is missing at the repository root, run `bun install --frozen-lockfile` first: every script below needs the workspace installed.',
      '1. `git rev-parse --show-toplevel`, then `git fetch origin main` and `git rev-parse FETCH_HEAD` (the base).',
      `2. \`bun scripts/chef/linear.ts lease ${PROJECT} --run ${run}\`: record its exit code and first output line. This takes or renews the project lease for this run; it is the one write you make.`,
      '3. `bun scripts/chef/nightly.ts status`: record its first line.',
      `4. For each of ${ORDER.join(', ')}: \`bun scripts/chef/linear.ts read <ID> --json\` for the state name (its state field, copied exactly), and \`bun scripts/chef/linear.ts blockers <ID> --json\` for the blocked-by issues whose state type is not completed (openBlockers, as identifiers; a canceled blocker counts as open only if the command reports it open). Set blockersReadable false when the blockers command fails, and never infer relations.`,
      'Batch the commands. Return only the structured result.',
    ].join('\n'),
    {
      label: 'survey project',
      phase: 'survey',
      schema: SURVEY_SCHEMA,
      model: 'haiku',
      effort: 'low',
    },
  );
}

function prepare(issue, base, run) {
  return agent(
    [
      `Prepare ${issue} of the Cinder package split for a chef worker. You are the coordinator's hands: run exactly these commands from the repository checkout you are in, in order, and edit no file.`,
      `1. \`bun scripts/groom/groom.ts --issue ${issue}\`. Record its exit code and a summary of at most three lines: whether the issue is Ready, and every failing predicate with whether it is \`rewrite\` or \`owner\`. If the issue is not Ready afterwards, stop here and return briefExit 1, briefPath "" and the summary as error.`,
      `2. \`bun scripts/chef/linear.ts claim ${issue} --run ${run} --branch ${issue.toLowerCase()}\`. Record its exit code and first line. On a refusal stop and return briefExit 1, briefPath "" and the holder as error.`,
      `3. \`bun scripts/chef/brief.ts ${issue} --json --repository ${REPOSITORY} --base ${base} --run ${run}\`. Record its exit code. From its JSON copy identifier, path as briefPath, route, assignments[0].identity.base as base, the owned paths as paths, and on a refusal error and needsResolvedRows. Do not summarize or rewrite the brief.`,
      'Return only the structured result.',
    ].join('\n'),
    {
      label: `prepare ${issue}`,
      phase: 'prepare',
      schema: PREPARE_SCHEMA,
      model: 'sonnet',
      effort: 'medium',
    },
  );
}

const REPAIR_SCHEMA = {
  type: 'object',
  properties: {
    changed: { type: 'boolean' },
    edits: { type: 'array', items: { type: 'string' } },
    stopped: { type: 'string' },
  },
  required: ['changed', 'edits', 'stopped'],
};

// The issues were written weeks before they run, so a citation can name a file that an earlier
// stage or unrelated work has since moved or deleted. Only that factual drift is repaired here.
function repair(issue, summary, base) {
  return agent(
    [
      `Groom refused ${issue} of the Cinder package split: ${summary}`,
      `Repair only factual drift in the issue's description, against origin/main at ${base}. First read the whole issue (\`bun scripts/chef/linear.ts read ${issue} --json\`) and check EVERY path it cites against \`git cat-file -e ${base}:<path>\`, not only the one groom named, so one pass fixes them all. For each missing path find what happened with \`git log --diff-filter=DR --name-status -M -1 ${base} -- <path>\` and, for a rename, where it went.`,
      'Allowed edits: replace a moved path with its current path; drop a Files entry or a clause that names a deleted file or a behavior that no longer exists; fix a groom formatting predicate marked `rewrite` (citation form, line ranges, bare test names, length). Then append a dated section `## Revision <today, from the date command>` listing each edit and the commit that caused it.',
      'Never: change what the issue asks for, add or remove an acceptance criterion whose subject still exists, loosen a criterion, or answer a predicate marked `owner`. If the refusal needs any of those, or a deleted file takes a criterion with it and it is unclear whether the criterion still means something, change nothing and say why in stopped.',
      'Write the description with the Linear connector (load its save_issue tool through ToolSearch; pass the issue id and a `patch`, or the full description with real newlines). Keep it under 10 KB. Read the issue back to confirm the edit landed.',
      'Return changed, edits (one line each: what, and the commit), and stopped ("" when you made the repair).',
    ].join('\n'),
    { label: `repair ${issue}`, phase: 'prepare', schema: REPAIR_SCHEMA },
  );
}

async function prepareWithRepair(issue, base, run) {
  let record = await prepare(issue, base, run);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    if (record === null || record.briefExit === 0 || record.claimExit !== -1) return record;
    const summary = `${record.groomSummary || ''} ${record.error || ''}`;
    if (!/rewrite/.test(summary) || /\(owner\)|: owner\b/.test(summary)) return record;
    const repaired = await repair(issue, summary, base);
    if (repaired === null || repaired.changed !== true) {
      log(
        `${issue}: not repaired: ${repaired === null ? 'the repair step failed' : repaired.stopped}`,
      );
      return record;
    }
    log(`${issue}: repaired stale citations (${repaired.edits.length} edit(s)); grooming again`);
    record = await prepare(issue, base, run);
  }
  return record;
}

function structure(result, base) {
  const issue = result.issue;
  const tarball = TARBALL.includes(issue);
  return agent(
    [
      `Compare the candidate for ${issue} with its base, as the "Verification" section of the Linear project ${PROJECT} requires for a structural move. The candidate is commit ${result.head} in the worktree ${result.worktree}; the base is ${base}. You report; you fix nothing, commit nothing and push nothing.`,
      `Get the base values from a detached checkout: \`git worktree add --detach <your scratch directory>/base-${issue} ${base}\`, \`bun install --frozen-lockfile\` there, and \`git worktree remove\` it before you return. Keep every log under one scratch directory of your own beneath the main checkout's \`tmp/chef/scratch/\`.`,
      'Read each script header before running it. The comparison scripts are in `packages/component-tooling/scripts` (`css-fingerprint.ts`, `export-names.ts`); the Cinder workspace is `components/cinder` on a base before COR-2082 and `components/core` after it. One row per check:',
      '- the fingerprint of the full CSS entry point, and of the shipping CSS entry point, including `@layer` order;',
      '- the theme JSON inventory and each file hash, at the path that owns them on each side;',
      '- the sorted runtime export names and the sorted type export names of `@lostgradient/cinder`, every public subpath;',
      "- the turbo miss set: on a warm cache in the candidate worktree, change one component source file of one family, run `bunx turbo run lint typecheck test --dry=json`, list the packages whose cache status is MISS, then restore the file with `git checkout -- <file>`. The row is `same` when the set is that family's workspace and its actual dependents (on a base before the families exist, the Cinder workspace and its dependents); give the set as evidence.",
      tarball
        ? '- the installed tarball: build the public tarball with `scripts/pack-cinder-release.ts` as its header describes, install it into an empty directory outside the workspace, and compare the public exports, compiled browser output, styles, tokens and metadata with the same tarball built at the base. Private family workspaces must not be published or required by it.'
        : '',
      'A row is `same` when the two sides are byte-equal or name-equal, `differs` with the first differing entries as evidence, and `unverified` when you could not run it, with the command and its error. Run no browser suite, no `validate` and no `harden`. The verdict is `pass` only when every row is `same`, `fail` when any `differs`, and otherwise `unverified`.',
      `Before returning, confirm \`git status --porcelain\` in ${result.worktree} is empty and \`git rev-parse HEAD\` there is still ${result.head}; report that as worktreeClean.`,
    ]
      .filter(Boolean)
      .join('\n'),
    {
      label: `structure ${issue}`,
      phase: 'structure',
      schema: STRUCTURE_SCHEMA,
      model: 'sonnet',
      effort: 'high',
    },
  );
}

const run = args && typeof args.run === 'string' ? args.run.trim() : '';
if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/u.test(run)) {
  return stop('args.run must be the chef run note name (letters, digits and hyphens)', {});
}
const only = args && Array.isArray(args.only) ? args.only : null;
const withShell = !(args && args.withShell === false);

phase('survey');
const surveyed = await survey(run);
if (surveyed === null) return stop('the survey failed', {});
const base = /^[0-9a-f]{40}$/u.test(surveyed.base) ? surveyed.base : null;
if (base === null) return stop('the survey returned no base SHA', { surveyed });
if (surveyed.leaseExit !== 0) {
  return stop(`the project lease was refused: ${surveyed.leaseLine}`, { surveyed });
}
log(`main is ${base}; ${surveyed.nightly}`);

const states = new Map(surveyed.issues.map((entry) => [entry.id, entry]));
const missing = ORDER.filter((id) => !states.has(id));
if (missing.length > 0) return stop(`the survey did not read ${missing.join(', ')}`, { surveyed });
// `linear.ts read` returns the state's name, not its type; these are the team's closed states.
const CLOSED = ['Done', 'Canceled', 'Duplicate'];
const open = ORDER.filter((id) => !CLOSED.includes(states.get(id).state));
if (open.length === 0) {
  log('every issue of the project is closed');
  return {
    status: 'PROJECT_COMPLETE',
    base,
    nightly: surveyed.nightly,
    results: [],
    remaining: [],
  };
}
const releasable = open.filter((id) => {
  const entry = states.get(id);
  return entry.blockersReadable && entry.openBlockers.length === 0;
});
const candidates = releasable.filter((id) => only === null || only.includes(id));
const selected = [];
const chain = candidates.find((id) => id !== SHELL);
if (chain !== undefined) selected.push(chain);
if (withShell && candidates.includes(SHELL)) selected.push(SHELL);
const waiting = open
  .filter((id) => !selected.includes(id))
  .map((id) => ({ id, state: states.get(id).state, openBlockers: states.get(id).openBlockers }));
if (selected.length === 0) {
  return stop('no open issue is releasable', { base, nightly: surveyed.nightly, waiting });
}
log(`selected ${selected.join(' and ')}; ${open.length - selected.length} issue(s) wait`);

phase('prepare');
// Sequential: both issues write claims and briefs through the same Linear key and checkout.
const preparedBriefs = {};
const paths = {};
const prepared = {};
for (const issue of selected) {
  const record = await prepareWithRepair(issue, base, run);
  prepared[issue] = record;
  if (record === null) continue;
  // The identity check is the coordinator's validation: the brief is for this issue, on this base.
  const valid =
    record.briefExit === 0 &&
    record.identifier === issue &&
    record.base === base &&
    typeof record.briefPath === 'string' &&
    record.briefPath.startsWith('/');
  if (!valid && record.briefExit === 0) {
    log(`${issue}: brief identity mismatch (${record.identifier} at ${record.base}); no worker`);
    continue;
  }
  preparedBriefs[issue] = {
    validated: true,
    exitCode: record.briefExit,
    briefPath: record.briefPath,
    base: record.base,
    route: record.route,
    paths: Array.isArray(record.paths) ? record.paths : [],
    error: record.error,
    needsResolvedRows: record.needsResolvedRows === true,
  };
  paths[issue] = preparedBriefs[issue].paths;
}
const briefed = selected.filter(
  (issue) => Object.hasOwn(preparedBriefs, issue) && preparedBriefs[issue].exitCode === 0,
);
const refused = selected
  .filter((issue) => !briefed.includes(issue))
  .map((issue) => ({
    issue,
    status: 'NEEDS_JUDGMENT',
    reason: `not briefed: ${prepared[issue] === null ? 'the prepare step failed' : prepared[issue].error || prepared[issue].groomSummary}`,
    prepared: prepared[issue],
  }));
if (briefed.length === 0) {
  return { status: 'STAGE_DONE', run, base, nightly: surveyed.nightly, results: refused, waiting };
}

phase('deliver');
const deliverArguments = { issues: briefed, preparedBriefs, paths, run };
let delivered;
try {
  delivered = await workflow('deliver-issue', deliverArguments);
} catch (error) {
  log(`deliver-issue by name failed (${error.message}); using the checked-in script`);
  delivered = await workflow(
    { scriptPath: `${surveyed.root}/.claude/workflows/deliver-issue.js` },
    deliverArguments,
  );
}
const results = Array.isArray(delivered) ? delivered.filter(Boolean) : [];

phase('structure');
const compared = await pipeline(
  results,
  (result) =>
    result.status === 'READY_TO_LAND' && STRUCTURAL.includes(result.issue)
      ? structure(result, base)
      : null,
  (comparison, result) => {
    if (comparison === null) return result;
    if (comparison.verdict === 'pass' && comparison.worktreeClean === true) {
      return { ...result, structure: comparison };
    }
    // A candidate whose structure moved, or could not be compared, is the coordinator's to judge.
    return {
      ...result,
      status: 'NEEDS_JUDGMENT',
      reason: `structural comparison ${comparison.verdict}${comparison.worktreeClean === true ? '' : ', and it left the worktree changed'}`,
      structure: comparison,
    };
  },
);
const final = results.map((result, index) => {
  if (compared[index] !== null && compared[index] !== undefined) return compared[index];
  if (result.status === 'READY_TO_LAND' && STRUCTURAL.includes(result.issue)) {
    return { ...result, status: 'NEEDS_JUDGMENT', reason: 'the structural comparison did not run' };
  }
  return result;
});

const ready = final.filter((result) => result.status === 'READY_TO_LAND').map((r) => r.issue);
log(
  `stage done: ${ready.length} ready to land, ${final.length + refused.length - ready.length} for judgment`,
);
return {
  status: 'STAGE_DONE',
  run,
  project: PROJECT,
  base,
  nightly: surveyed.nightly,
  results: [...final, ...refused],
  waiting,
  // What the coordinator does next, for each READY_TO_LAND result: prepare the delivery request
  // from its evidenceRequest (`bun scripts/chef/delivery-request.ts prepare`), land it with
  // `bun scripts/chef/deliver.ts --branch <branch> --head <head> ... --run <run> --project <project>`,
  // post the project status update, and run this workflow again with the same run name.
  next:
    ready.length > 0
      ? 'land the READY_TO_LAND results, then run again'
      : 'resolve the NEEDS_JUDGMENT results',
};
