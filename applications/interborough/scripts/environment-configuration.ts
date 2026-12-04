/**
 * The one place the application's scripts read the process environment: whether the run is on a
 * continuous-integration host, which `playwright.config.ts` uses to pick its reporter and to
 * decide whether to reuse a server that is already running, whether the run must refuse to reuse
 * one, the port the end-to-end suite's host listens on, and where and in which color scheme a design-review capture writes its screenshots.
 */
export function isContinuousIntegration(): boolean {
  return Boolean(process.env['CI']);
}

/**
 * Whether the run must start its own server and never reuse one that is already listening, set by
 * `INTERBOROUGH_E2E_FRESH_SERVER` (any non-empty value). The batch validate sets it
 * (`scripts/run-gated-browser-suite.ts`), because Playwright otherwise reuses a server on the
 * end-to-end port outside CI, which on a shared host can be another checkout's build.
 */
export function requiresFreshServer(): boolean {
  return Boolean(process.env['INTERBOROUGH_E2E_FRESH_SERVER']);
}

/**
 * Whether a design-review capture already runs the end-to-end host this launch should use
 * (`INTERBOROUGH_E2E_OWNED_HOST`, set by `scripts/design-review-owned-host.ts`). Playwright then
 * starts no server and the gated launcher builds nothing: the owner built this checkout and serves it.
 */
export function usesOwnedHost(): boolean {
  return Boolean(process.env['INTERBOROUGH_E2E_OWNED_HOST']);
}

/** How many consecutive ports the end-to-end suite holds, starting at `endToEndPort()`. */
export const END_TO_END_PORT_COUNT = 9;

export function competitionDirectory(): string | undefined {
  return process.env['COR_2653_COMPETITION_DIRECTORY'];
}

export function browserQualification(): { enabled: boolean; run: string; revision: string } {
  return {
    enabled: process.env['COR_2653_QUALIFICATION'] === '1',
    run: process.env['INTERBOROUGH_E2E_RUN_ID'] ?? '',
    revision: process.env['COR_2653_REVISION'] ?? '',
  };
}

/**
 * The port the end-to-end host listens on, and the seven after it: one for the barrier's control,
 * one for the host whose console runs on the Bureau's own engine, one for the journey's host, one
 * for the first-run host, one for the connect host that restarts, one for the showcase host, and
 * one for the plugin-page host. It
 * is fixed (7399) because the config, the server, and the specs must agree on it, but a checkout
 * that runs the suite beside another can set `INTERBOROUGH_E2E_PORT` for all nine at once. A value
 * that is not a port is refused rather than replaced.
 */
export function endToEndPort(): number {
  return endToEndPortOverride() ?? 7399;
}

/**
 * The port `INTERBOROUGH_E2E_PORT` names, or `undefined` when it is unset or empty. A value that is
 * not a port is refused rather than replaced. The batch validate's runner reads it to tell a port
 * the caller chose from one it must find itself (`scripts/run-gated-browser-suite.ts`).
 */
export function endToEndPortOverride(): number | undefined {
  const raw = process.env['INTERBOROUGH_E2E_PORT'];
  if (raw === undefined || raw === '') return undefined;
  const port = Number(raw);
  const maximumStartPort = 65535 - END_TO_END_PORT_COUNT + 1;
  if (!Number.isInteger(port) || port < 1 || port > maximumStartPort) {
    throw new Error(
      `INTERBOROUGH_E2E_PORT must be a port number below ${String(maximumStartPort + 1)}, not "${raw}".`,
    );
  }
  return port;
}

/** The color schemes a design-review capture can render the application in. */
export type DesignReviewColorScheme = 'light' | 'dark';

/**
 * Where a design-review capture writes its screenshots, or `undefined` when the run is an ordinary
 * test run. `scripts/design-review-capture.ts` sets `INTERBOROUGH_DESIGN_REVIEW_CAPTURE` to an
 * absolute directory, and `tests/e2e/design-review-capture.ts` writes into it only then, so the
 * gated suite never writes a screenshot.
 */
export function designReviewCaptureDirectory(): string | undefined {
  const raw = process.env['INTERBOROUGH_DESIGN_REVIEW_CAPTURE'];
  return raw === undefined || raw === '' ? undefined : raw;
}

/**
 * The color scheme a design-review capture renders in, from
 * `INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME`, or `undefined` to leave Playwright's default (light).
 * A value that is not a scheme is refused rather than replaced.
 */
export function designReviewColorScheme(): DesignReviewColorScheme | undefined {
  const raw = process.env['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME'];
  if (raw === undefined || raw === '') return undefined;
  if (raw === 'light' || raw === 'dark') return raw;
  throw new Error(`INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME must be light or dark, not "${raw}".`);
}

/**
 * The viewport witnesses a narrow design-review run asks its one test to prove (COR-2574), from
 * `INTERBOROUGH_VIEWPORT_WITNESSES`: the JSON list `scripts/design-review-capture.ts` sets, or an
 * empty list when it is unset. A value that is not a JSON list is refused rather than ignored.
 */
export function viewportWitnessesJson(): unknown[] {
  const raw = process.env['INTERBOROUGH_VIEWPORT_WITNESSES'];
  if (raw === undefined || raw === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  if (!Array.isArray(parsed))
    throw new Error('INTERBOROUGH_VIEWPORT_WITNESSES is not a valid witness manifest.');
  return parsed;
}

/** The candidate source SHA an installed-release evidence run must verify, when supplied. */
export function expectedReleaseSourceSha(): string | undefined {
  const value = process.env['CORVIDAE_EXPECTED_RELEASE_SHA'];
  return value === undefined || value === '' ? undefined : value;
}

/** A copy of the process environment, for a child that runs with what its parent was given. */
export function inheritedEnvironment(): Record<string, string | undefined> {
  return { ...process.env };
}

/**
 * What the hosted capture workflow asks the selection planner to plan, from `CAPTURE_SPECIFICATION`,
 * `CAPTURE_CASE`, `CAPTURE_SCHEME` and `CAPTURE_DATA`; each reads as its default when unset.
 */
export function captureSelectionRequest(): {
  specification: string;
  caseTitle: string;
  scheme: string;
  data: string;
} {
  return {
    specification: process.env['CAPTURE_SPECIFICATION'] ?? '',
    caseTitle: process.env['CAPTURE_CASE'] ?? '',
    scheme: process.env['CAPTURE_SCHEME'] ?? 'both',
    data: process.env['CAPTURE_DATA'] ?? 'both',
  };
}

/** The file a GitHub Actions step appends its outputs to, or `undefined` outside one. */
export function githubOutputPath(): string | undefined {
  return process.env['GITHUB_OUTPUT'];
}
