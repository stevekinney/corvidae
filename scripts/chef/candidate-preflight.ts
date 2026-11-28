import { discoverWorkspaceReferences, planSteps, touchesRootTypecheck } from './focused-checks.ts';
import { defaultRunner, UsageError, type Runner } from './process-runner.ts';

export interface Candidate {
  root: string;
  base: string;
  head: string;
  branch: string;
  repository: string;
  runner?: Runner;
}

/** Check the exact published tree before dispatching a new provider run. */
export function candidatePreflight(input: Candidate): void {
  const runner = input.runner ?? defaultRunner;
  const call = (command: string[]): string => {
    const result = runner(command, { cwd: input.root });
    if (result.code !== 0)
      throw new UsageError(
        `preflight failed: ${command.join(' ')}\n${result.stdout}${result.stderr}`,
      );
    return result.stdout.trim();
  };
  const identity = (): void => {
    if (
      call(['git', 'rev-parse', 'HEAD']) !== input.head ||
      call(['git', 'status', '--porcelain']) !== ''
    )
      throw new UsageError('preflight requires the clean candidate checkout.');
    const answer = JSON.parse(
      call([
        'gh',
        'api',
        `repos/${input.repository}/git/ref/heads/${encodeURIComponent(input.branch)}`,
      ]),
    ) as { object?: { sha?: string } };
    if (answer.object?.sha !== input.head)
      throw new UsageError('preflight candidate no longer matches the published branch.');
  };
  identity();
  const mergeBase = call(['git', 'merge-base', input.base, input.head]);
  if (!/^[0-9a-f]{40}$/.test(mergeBase))
    throw new UsageError('preflight could not determine the candidate merge base.');
  call(['bun', 'install', '--frozen-lockfile']);
  const changed = call(['git', 'diff', '--name-only', '--no-renames', mergeBase, input.head])
    .split('\n')
    .filter(Boolean);
  const steps = planSteps({
    changed,
    existing: [],
    workspaces: discoverWorkspaceReferences(input.root),
    base: input.base,
  });
  for (const step of steps) {
    if (step.name === 'lint:root' && !changed.some(touchesRootTypecheck)) continue;
    call(step.command);
  }
  identity();
}
