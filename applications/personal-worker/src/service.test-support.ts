/** Helpers shared by the tests of `service`. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const decoded = (text: string) =>
  text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

/** The strings of one entry of a generated agent file. */
export function agentStrings(plist: string, key: string): string[] {
  const found = new RegExp(
    `<key>${key}</key>\\s*(<string>[^<]*</string>|<array>[\\s\\S]*?</array>|<dict>[\\s\\S]*?</dict>)`,
  ).exec(plist);
  return [...(found?.[1] ?? '').matchAll(/<string>([^<]*)<\/string>/g)].map(([, text]) =>
    decoded(text!),
  );
}

/** An installed candidate's layout below `root`, in folders whose names need escaping. */
export function installedLayout(root: string, program: string, launcher: string) {
  const directory = join(root, 'a program & more');
  mkdirSync(join(directory, 'dist'), { recursive: true });
  mkdirSync(join(directory, 'bin'));
  const paths = {
    program: join(directory, 'dist', 'corvidae-worker.js'),
    executable: join(directory, 'bin', 'corvidae-worker'),
  };
  writeFileSync(paths.program, program);
  writeFileSync(paths.executable, launcher, { mode: 0o755 });
  return paths;
}
