/**
 * What every conformance seam shares: a rule, the runner a host registers rules with, and the
 * failure a broken rule raises. A failure names the subject and the rule id and statement, and
 * nothing else: no compared value, key, path or cause, because the subject may hold a secret.
 */

/**
 * The two functions of a test runner the `describe…` functions register cases with. `bun:test` and
 * `node:test` both provide them: pass `{ describe, test }` from either.
 */
export type ConformanceRunner = {
  /** Group the cases of one subject under `name`. */
  readonly describe: (name: string, body: () => void) => unknown;
  /** Register one rule as a case. */
  readonly test: (name: string, body: () => Promise<void>) => unknown;
};

/** The seam a rule checks, which is also its id prefix. */
export type ConformanceSeam =
  'store' | 'backend' | 'interruption' | 'environment' | 'compatibility';

/** A rule as the documentation states it: a stable id, one sentence, and the contract clauses it checks. */
export type ConformanceRuleDescription = {
  /** The stable id, such as `SRS-2`. It is the prefix of the rule's test name and appears in its failure message. */
  readonly id: string;
  /** The seam the rule belongs to. */
  readonly seam: ConformanceSeam;
  /** What the rule requires, in one sentence with no trailing period. */
  readonly statement: string;
  /** The clauses of `documentation/workspace/lifecycle-contract.md` the rule checks, such as `PER-8`. */
  readonly clauses: readonly string[];
};

/** A rule that did not apply to its subject, and why. */
export type NotApplicable = { readonly notApplicable: string };

/** A rule and the check that runs it. The check passes by returning and fails by throwing. */
export type ConformanceRule = ConformanceRuleDescription & {
  readonly run: () => void | NotApplicable | Promise<void | NotApplicable>;
  /** Set when the subject already shows at registration that the rule cannot apply to it. */
  readonly notApplicable?: string | undefined;
};

/** How one rule ended for its subject. */
export type ConformanceRuleReport = {
  /** The rule's id. */
  readonly id: string;
  /** `passed`, or `not-applicable` when the subject lacks what the rule needs. */
  readonly status: 'passed' | 'not-applicable';
  /** Why the rule did not apply; present only for `not-applicable`. */
  readonly reason?: string;
};

/** What a `check…` function resolves with when every rule held: one report for each rule, in order. */
export type ConformanceReport = readonly ConformanceRuleReport[];

/** Fail the running rule. The message is replaced before it reaches the host, so it names nothing. */
export function holds(condition: boolean): asserts condition {
  if (!condition) throw new Error('the rule does not hold');
}

/** The test name a rule registers under: its id, then its statement. */
export function testNameOf(rule: ConformanceRuleDescription, inapplicable?: string): string {
  const suffix = inapplicable === undefined ? '' : ` (not applicable: ${inapplicable})`;
  return `${rule.id} ${rule.statement}${suffix}`;
}

/**
 * Run one rule. A rule's failure is what an assertion printed or what the subject threw, and either
 * can hold the values the check exists to keep out, so a failure is replaced by one that names only
 * the subject, the rule's id and its statement, and carries no cause.
 */
async function runRule(subject: string, rule: ConformanceRule): Promise<ConformanceRuleReport> {
  let outcome: void | NotApplicable;
  try {
    outcome = await rule.run();
  } catch {
    throw new Error(`${subject} breaks rule ${rule.id}: ${rule.statement}.`);
  }
  if (outcome === undefined) return { id: rule.id, status: 'passed' };
  return { id: rule.id, status: 'not-applicable', reason: outcome.notApplicable };
}

/** Run `rules` in order; the first to fail rejects with its id. */
export async function runRules(
  subject: string,
  rules: readonly ConformanceRule[],
): Promise<ConformanceReport> {
  const reports: ConformanceRuleReport[] = [];
  for (const rule of rules) reports.push(await runRule(subject, rule));
  return reports;
}

/** Register each rule as one case under a `describe` block. */
export function registerRules(
  runner: ConformanceRunner,
  subject: string,
  group: string,
  rules: readonly ConformanceRule[],
): void {
  const { describe, test } = runner;
  describe(group, () => {
    for (const rule of rules) {
      test(testNameOf(rule, rule.notApplicable), async () => {
        await runRule(subject, rule);
      });
    }
  });
}

/** What `action` threw or rejected with, or `undefined` when it succeeded. */
export async function failureOf(action: () => unknown): Promise<unknown> {
  try {
    await action();
  } catch (error) {
    return error;
  }
  return undefined;
}

/** A rule's answer when the subject lacks what it needs. */
export function notApplicable(reason: string): NotApplicable {
  return { notApplicable: reason };
}
