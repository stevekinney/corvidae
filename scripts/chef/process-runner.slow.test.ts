import { expect } from 'bun:test';
import { defaultRunner, shellQuote } from './process-runner.ts';
import { createScenarios } from './scenario.test-support.ts';

/** `defaultRunner` starts real processes, so each case runs at module scope in the slow lane. */
const scenarios = createScenarios();

scenarios.scenario('defaultRunner captures stdout, stderr and the exit code', () => {
  const result = defaultRunner(['sh', '-c', 'echo out; echo err >&2; exit 3']);
  expect(result).toMatchObject({ code: 3, stdout: 'out\n', stderr: 'err\n' });
  expect(result.pid).toEqual(expect.any(Number));
});

scenarios.scenario('defaultRunner ends a command that outlives its deadline (COR-2929)', () => {
  const result = defaultRunner(['sleep', '60'], { timeoutMilliseconds: 100 });
  expect(result.timedOut).toBe(true);
  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain('timed out after 100 ms');
  expect(defaultRunner(['true'], { timeoutMilliseconds: 10_000 }).timedOut).toBeUndefined();
});

/** Whether `pid` still names a live process (signal 0 only probes). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

scenarios.scenario(
  'defaultRunner ends the whole process group of a command that outlives its deadline, so a grandchild does not survive it (COR-2929)',
  () => {
    // The shell starts a grandchild, prints its pid and waits on it past the deadline.
    const result = defaultRunner(['sh', '-c', 'sleep 60 & echo $!; wait'], {
      timeoutMilliseconds: 300,
    });
    const grandchild = Number(result.stdout.trim());
    expect(result.timedOut).toBe(true);
    expect(Number.isInteger(grandchild) && grandchild > 1).toBe(true);
    expect(alive(grandchild)).toBe(false);
  },
);

scenarios.scenario(
  'defaultRunner returns at the deadline plus its grace from a command that ignores SIGTERM, and leaves nothing running (COR-2929)',
  () => {
    // The shell and its `sleep` both ignore SIGTERM. Only a SIGKILL ends them before `sleep 30`
    // finishes and the shell prints `survived`, so that word's absence proves the kill without a
    // clock; a runner that waited for the command would return it.
    const result = defaultRunner(['sh', '-c', 'trap "" TERM; echo $$; sleep 30; echo survived'], {
      timeoutMilliseconds: 300,
    });
    const child = Number(result.stdout.split('\n')[0]);
    expect(result.timedOut).toBe(true);
    expect(result.stdout).not.toContain('survived');
    expect(Number.isInteger(child) && child > 1).toBe(true);
    expect(alive(child)).toBe(false);
  },
);

scenarios.scenario(
  'defaultRunner under a deadline still reports output, input, exit code and a missing program as without one',
  () => {
    const bounded = { timeoutMilliseconds: 10_000 };
    expect(defaultRunner(['sh', '-c', 'echo out; echo err >&2; exit 3'], bounded)).toMatchObject({
      code: 3,
      stdout: 'out\n',
      stderr: 'err\n',
    });
    expect(defaultRunner(['cat'], { ...bounded, input: 'hello' }).stdout).toBe('hello');
    expect(defaultRunner(['chef-plumbing-no-such-program'], bounded).code).toBe(127);
    const killed = defaultRunner(['sh', '-c', 'kill -TERM $$'], bounded);
    expect(killed.code).toBe(143);
    expect(killed.timedOut).toBeUndefined();
  },
);

scenarios.scenario('defaultRunner passes input on standard input', () => {
  expect(defaultRunner(['cat'], { input: 'hello' }).stdout).toBe('hello');
});

scenarios.scenario('defaultRunner runs in the requested working directory', () => {
  expect(defaultRunner(['pwd'], { cwd: '/' }).stdout.trim()).toBe('/');
});

scenarios.scenario('defaultRunner merges env over the inherited environment', () => {
  const result = defaultRunner(['sh', '-c', 'echo "$CHEF_PLUMBING_TEST:$HOME"'], {
    env: { CHEF_PLUMBING_TEST: 'yes' },
  });
  expect(result.stdout.trim().startsWith('yes:/')).toBe(true);
});

scenarios.scenario('defaultRunner reports a program that cannot start as exit 127', () => {
  const result = defaultRunner(['chef-plumbing-no-such-program']);
  expect(result.code).toBe(127);
  expect(result.stderr).not.toBe('');
});

scenarios.scenario('defaultRunner reports a missing working directory as exit 127', () => {
  expect(defaultRunner(['true'], { cwd: '/chef-plumbing/missing' }).code).toBe(127);
});

scenarios.scenario('shellQuote round-trips awkward text through a shell', () => {
  const text = `it's "quoted" $HOME \`x\` ; & *`;
  expect(defaultRunner(['sh', '-c', `printf %s ${shellQuote(text)}`]).stdout).toBe(text);
});

scenarios.scenario(
  'defaultRunner reports a spawn that throws without quoting the environment value',
  () => {
    // Bun rejects a NUL byte in an environment value and quotes the value in the error it throws.
    const SECRET = 'FAKE-credential-0123456789';
    const result = defaultRunner(['true'], { env: { CHEF_PLUMBING_TEST: `${SECRET}\u0000` } });
    expect(result.code).toBe(127);
    expect(result.stderr).toContain('could not start the command');
    expect(result.stderr).not.toContain(SECRET);
    expect(result.stdout).not.toContain(SECRET);
  },
);

scenarios.scenario(
  'defaultRunner reports a process killed by a signal as 128 plus the signal',
  () => {
    const result = defaultRunner(['sh', '-c', 'kill -TERM $$']);
    expect(result.code).toBe(143);
    expect(result.stderr).toContain('terminated by signal SIGTERM');
  },
);

await scenarios.settled();
