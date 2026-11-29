import { z } from 'zod';

import requiredStatusChecks from '../.github/required-status-checks.json';

const protectionSchema = z.object({
  required_status_checks: z.object({ contexts: z.array(z.string()) }).nullish(),
  enforce_admins: z.object({ enabled: z.boolean() }),
});

/** Compares a classic branch protection response with the checked-in requirements. */
export function protectionDifferences(response: unknown): string[] {
  const protection = protectionSchema.safeParse(response);
  if (!protection.success) return ['Unexpected classic branch protection response.'];

  const differences: string[] = [];
  const byName = (left: string, right: string): number => left.localeCompare(right);
  const actual = (protection.data.required_status_checks?.contexts ?? []).toSorted(byName);
  const expected = (requiredStatusChecks.contexts as string[]).toSorted(byName);
  if (actual.length !== expected.length || expected.some((name, index) => actual[index] !== name)) {
    differences.push(
      `required_status_checks.contexts is ${JSON.stringify(actual)}. Expected ${JSON.stringify(expected)}.`,
    );
  }
  if (!protection.data.enforce_admins.enabled) {
    differences.push('enforce_admins.enabled is false. Expected true.');
  }
  return differences;
}

function verify(): number {
  const { branch } = requiredStatusChecks;
  const endpoint = `repos/stevekinney/corvidae/branches/${branch}/protection`;
  let response: unknown;

  try {
    const result = Bun.spawnSync(['gh', 'api', '--method', 'GET', endpoint], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (result.exitCode !== 0) {
      console.error(
        `gh api could not read classic branch protection for ${branch} (exit ${result.exitCode}).`,
      );
      return 1;
    }
    response = JSON.parse(result.stdout.toString());
  } catch {
    console.error(`Could not execute gh api or decode its JSON response for ${branch}.`);
    return 1;
  }

  const differences = protectionDifferences(response);
  if (differences.length > 0) {
    console.error(
      `Classic branch protection for ${branch} differs from .github/required-status-checks.json requirements.\n${differences.join('\n')}`,
    );
    return 1;
  }

  console.log(
    `Classic branch protection for ${branch} matches the required contexts and enforces them for administrators.`,
  );
  return 0;
}

if (import.meta.main) {
  if (Bun.argv.length === 3 && Bun.argv[2] === 'verify') {
    process.exitCode = verify();
  } else {
    console.error('Usage: bun scripts/required-status-checks.ts verify');
    process.exitCode = 1;
  }
}
