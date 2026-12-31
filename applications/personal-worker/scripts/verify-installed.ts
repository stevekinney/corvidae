/**
 * Installs a packed personal Worker into an empty folder, offline, and runs the installed command as
 * a new user: its version, then an installation it creates, reports and diagnoses. The behavior of
 * the command itself is tested in `src/worker-installed.integration.test.ts`.
 *
 * Usage: `bun scripts/verify-installed.ts <tarball> <version>`
 */
import { $ } from 'bun';
import { deepStrictEqual, strictEqual } from 'node:assert';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const [archive, version] = Bun.argv.slice(2);
if (!archive || !version) throw new Error('Usage: verify-installed.ts <tarball> <version>');
const tarball = resolve(archive);

const directory = await mkdtemp(join(tmpdir(), 'personal-worker-consumer-'));
try {
  const consumer = join(directory, 'consumer');
  const home = join(directory, 'home');
  await mkdir(home);
  await Bun.write(join(consumer, 'package.json'), '{"private":true}');
  // Offline, so a dependency left out of the bundle fails here and not on a user's machine.
  await $`npm install --offline --ignore-scripts --no-audit --no-fund --cache ${join(directory, 'cache')} ${tarball}`.cwd(
    consumer,
  );
  const command = join(consumer, 'node_modules/.bin/corvidae-worker');
  // Nothing of the caller's environment reaches the command.
  const environment = { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` };
  const run = (...argumentList: string[]) =>
    $`${command} ${argumentList}`.cwd(home).env(environment).quiet();

  strictEqual(await run('version').text(), `corvidae-worker ${version}\n`);
  await run('init');
  await run('status', '--json').json();
  // A home that is not paired is a finding, which `doctor` answers with exit code 3.
  const diagnosed = await run('doctor', '--json').nothrow();
  strictEqual(diagnosed.exitCode, 3, diagnosed.stderr.toString());
  const report = diagnosed.json() as { worker: string; findings: string[] };
  strictEqual(report.worker, version);
  deepStrictEqual(report.findings, ['not_paired', 'no_connection']);

  const installed = (await Bun.file(
    join(consumer, 'node_modules/@lostgradient/personal-worker/package.json'),
  ).json()) as { repository?: { url?: string }; dependencies?: Record<string, string> };
  strictEqual(installed.repository?.url, 'git+https://github.com/stevekinney/corvidae.git');
  deepStrictEqual(installed.dependencies, undefined);
} finally {
  await rm(directory, { recursive: true, force: true });
}
