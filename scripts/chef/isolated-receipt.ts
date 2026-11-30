// What a delivery receipt must carry for a directly added or edited isolated test (a
// `*.slow.test.ts` or `*.integration.test.ts` file), and the check that reads it (COR-2918).
//
// The focused checks run an isolated test only in their `tests:isolated` and `tests:root:isolated`
// stages. A receipt that omits the stage, comes from an earlier commit, or reports a run that never
// finished must not read as a pass, so the `--json` result of `focused-checks.ts` carries a
// `receipt`: the commit it ran at, whether the tree was clean, each isolated test with the stage
// that owns it, and every stage's outcome. `isolatedReceiptProblems` reads that receipt against the
// commit being delivered and names each test it cannot vouch for. A hosted targeted result for the
// same commit may stand in for the local stage; a hosted failure outranks a local pass.
//
// A test passes only on exit code 0 from its owning stage at the delivered commit, or a hosted pass
// for that commit. A missing stage (`--no-tests`, a dry run), a null exit (killed, hung, planned
// only), another commit, a dirty tree and a failure all read as not passed. A change with no
// directly edited isolated test lists none, so it needs nothing and adds no run.
//
// This module is pure: no file system, no clock, no process.

const isolatedStageNames = ['tests:isolated', 'tests:root:isolated'] as const;
type IsolatedStageName = (typeof isolatedStageNames)[number];

/** A directly selected isolated test and the stage that runs it. */
export interface IsolatedTestReceipt {
  readonly path: string;
  readonly stage: IsolatedStageName;
  /**
   * `false` when no `test:slow` invocation of the owning workspace admits the file, so the lane
   * never ran it though it exited 0. Absent when that could not be judged.
   */
  readonly admitted?: boolean;
}

/** How one stage ended: an exit code, or null with the signal or hang that ended it. */
interface StageReceipt {
  readonly name: string;
  readonly exitCode: number | null;
  readonly signal?: string;
  readonly hung?: true;
}

/** The outcome of one isolated test in a hosted targeted run of one commit. */
interface HostedIsolatedResult {
  readonly path: string;
  readonly commit: string;
  readonly result: 'passed' | 'failed';
  /** The run that produced it, for whoever must act on a failure. */
  readonly run?: string;
}

export interface DeliveryReceipt {
  /** `git rev-parse HEAD` when the checks ran; empty when it could not be read. */
  readonly commit: string;
  /** Whether the working tree matched that commit when the checks ended. */
  readonly clean: boolean;
  readonly isolatedTests: readonly IsolatedTestReceipt[];
  readonly stages: readonly StageReceipt[];
  readonly hosted?: readonly HostedIsolatedResult[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Why a stage has not passed, or `undefined` when it exited 0. */
function stageProblem(stage: StageReceipt | undefined, name: string): string | undefined {
  if (stage === undefined) return `no ${name} result in the receipt`;
  if (stage.hung === true) return `${name} hung and was stopped`;
  if (stage.signal !== undefined) return `${name} was killed by ${stage.signal}`;
  if (stage.exitCode === null) return `${name} has no exit code (planned, not run)`;
  if (stage.exitCode !== 0) return `${name} exited ${stage.exitCode}`;
  return undefined;
}

/**
 * The reasons a receipt cannot vouch for each of its isolated tests at `delivered`, one line per
 * test, in the receipt's order. Empty when every test passed or none was directly edited. The
 * receipt is untrusted JSON, so a malformed one yields a single problem and no pass.
 */
export function isolatedReceiptProblems(receipt: unknown, delivered: string): string[] {
  if (!isRecord(receipt)) return ['the receipt is not an object'];
  const { commit, clean, isolatedTests, stages, hosted } = receipt;
  if (typeof commit !== 'string' || typeof clean !== 'boolean')
    return ['the receipt names no commit and clean state'];
  if (!Array.isArray(isolatedTests) || !Array.isArray(stages))
    return ['the receipt lists no isolated tests and stages'];
  if (!/^[0-9a-f]{40,64}$/.test(delivered)) return [`${delivered} is not a full commit SHA`];
  const hostedResults = (Array.isArray(hosted) ? hosted : []).filter(isRecord);
  const stageNamed = (name: string) =>
    (stages as unknown[]).filter(isRecord).find((stage) => stage['name'] === name) as
      StageReceipt | undefined;
  const problems: string[] = [];
  // A receipt with no isolated test still has to belong to the delivered revision: a worker who ran
  // the checks before editing a slow test would otherwise vouch for it with an empty list.
  if (isolatedTests.length === 0) {
    if (commit !== delivered)
      problems.push(
        `the receipt is for ${commit === '' ? 'no known commit' : commit}, not ${delivered}`,
      );
    else if (!clean) problems.push(`the working tree was not clean at ${delivered}`);
  }
  for (const entry of isolatedTests as unknown[]) {
    if (!isRecord(entry) || typeof entry['path'] !== 'string' || typeof entry['stage'] !== 'string')
      return ['an isolated test in the receipt names no path and stage'];
    const path = entry['path'];
    const stage = entry['stage'];
    const at = (result: string) =>
      hostedResults.filter(
        (item) =>
          item['path'] === path && item['commit'] === delivered && item['result'] === result,
      );
    const failed = at('failed')[0];
    if (failed !== undefined) {
      problems.push(
        `${path} failed in the hosted run${typeof failed['run'] === 'string' ? ` ${failed['run']}` : ''} at ${delivered}`,
      );
      continue;
    }
    if (at('passed').length > 0) continue;
    if (entry['admitted'] === false) {
      problems.push(
        `${path}: no test:slow invocation of its workspace admits it, so ${stage} never ran it`,
      );
      continue;
    }
    const local =
      commit !== delivered
        ? `the receipt is for ${commit === '' ? 'no known commit' : commit}, not ${delivered}`
        : !clean
          ? `the working tree was not clean at ${delivered}`
          : stageProblem(stageNamed(stage), stage);
    if (local !== undefined) problems.push(`${path}: ${local}`);
  }
  return problems;
}
