/** The environment reads of the suite's fake App Server and the tests that start it. */
import { defaultChildEnvironment } from './environment-configuration.ts';

/** The fake's own switches, which a test passes through the child's environment. */
export function fakeSwitches(): {
  logPath: string | undefined;
  version: string | undefined;
  /** The methods the fake never answers, comma separated. */
  unanswered: string[];
  /** The child's `CODEX_HOME`, where the fake keeps the rollouts a resume needs. */
  home: string | undefined;
  /** The credential the client supplied, which the fake behaves differently for. */
  credential: string | undefined;
  /** The number of the first thread, for tests whose children must not share thread identifiers. */
  firstThread: number | undefined;
} {
  const firstThread = process.env['FAKE_FIRST_THREAD'];
  return {
    firstThread: firstThread === undefined ? undefined : Number(firstThread),
    logPath: process.env['FAKE_LOG_PATH'],
    version: process.env['FAKE_CODEX_VERSION'],
    unanswered: (process.env['FAKE_UNANSWERED'] ?? '').split(',').filter((name) => name !== ''),
    home: process.env['CODEX_HOME'],
    credential: process.env['ACCESS_TOKEN'] ?? process.env['OPENAI_API_KEY'],
  };
}

/** What the fake reports as its environment when a test asks. */
export function reportedEnvironment(): Record<string, string | undefined> {
  return { ...process.env };
}

/** Runs `body` with this process's temporary directory (`TMPDIR`) set to `directory`, then restores it. */
export async function withTemporaryDirectory(
  directory: string,
  body: () => Promise<void>,
): Promise<void> {
  const original = process.env['TMPDIR'];
  process.env['TMPDIR'] = directory;
  try {
    await body();
  } finally {
    if (original === undefined) delete process.env['TMPDIR'];
    else process.env['TMPDIR'] = original;
  }
}

/** Runs `body` with this process's `name` set to `value`, then restores it. */
export async function withEnvironmentVariable(
  name: string,
  value: string,
  body: () => Promise<void>,
): Promise<void> {
  const original = Object.hasOwn(process.env, name) ? process.env[name] : undefined;
  process.env[name] = value;
  try {
    await body();
  } finally {
    if (original === undefined) delete process.env[name];
    else process.env[name] = original;
  }
}

/** Just enough environment for `bun` to run, plus the fake's own switches. */
export function fakeEnvironment(
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  return { ...defaultChildEnvironment(), ...extra };
}
