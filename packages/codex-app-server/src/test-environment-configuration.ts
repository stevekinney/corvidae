/** The environment reads of the suite's fake App Server and the tests that start it. */
import { defaultChildEnvironment } from './environment-configuration.ts';

/** The fake's own switches, which a test passes through the child's environment. */
export function fakeSwitches(): { logPath: string | undefined; version: string | undefined } {
  return { logPath: process.env['FAKE_LOG_PATH'], version: process.env['FAKE_CODEX_VERSION'] };
}

/** What the fake reports as its environment when a test asks. */
export function reportedEnvironment(): Record<string, string | undefined> {
  return { ...process.env };
}

/** Just enough environment for `bun` to run, plus the fake's own switches. */
export function fakeEnvironment(
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  return { ...defaultChildEnvironment(), ...extra };
}
