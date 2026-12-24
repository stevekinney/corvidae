/**
 * Which job runs a browser spec, decided by where the file is (COR-3588): Chat's, Editor's,
 * Terminal's and Credentials' specs run in their own package's suite, in the "Package browser
 * suites" job; every other spec in a component's or package's `browser/tests/`, and every
 * `components-sweep.playwright.ts`, runs in the Chromium fixtures shards. `browser-suites.yml`
 * names the same four packages in that job's `--filter` list.
 */
export const OWN_SUITE_SPEC =
  /(?:^|\/)(?:components\/(chat|editor|terminal)|packages\/(credentials))\/browser\/tests\/(?!components-sweep\.playwright\.ts$)/u;

export type OwnSuite = 'chat' | 'editor' | 'terminal' | 'credentials';

/** The package suite that runs `path`, or `undefined` for a spec of the fixtures shards. */
export function ownSuiteOf(path: string): OwnSuite | undefined {
  const match = OWN_SUITE_SPEC.exec(path);
  return (match?.[1] ?? match?.[2]) as OwnSuite | undefined;
}
