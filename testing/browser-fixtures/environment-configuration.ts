import { environmentalist } from '@lostgradient/environmentalist';
import { resolve } from 'node:path';
import { z } from 'zod';

const schema = z.object({
  // Visual-baseline tooling (visual-baselines.md). BASELINE_DOCKER and
  // BASELINE_PLAYWRIGHT_VERSION are baked into the renderer image; the others are
  // passed by the Docker wrapper into the container.
  baselineDocker: z.string().optional().meta({ env: 'BASELINE_DOCKER' }),
  // The hosted renderer's deliberately narrow source-build witness for a native dependency.
  baselineForceNativeBuild: z.string().optional().meta({ env: 'BASELINE_FORCE_NATIVE_BUILD' }),
  baselineHostGid: z.string().optional().meta({ env: 'BASELINE_HOST_GID' }),
  baselineHostUid: z.string().optional().meta({ env: 'BASELINE_HOST_UID' }),
  baselinePlaywrightVersion: z.string().optional().meta({ env: 'BASELINE_PLAYWRIGHT_VERSION' }),
  baselineSourceSha: z.string().optional().meta({ env: 'BASELINE_SOURCE_SHA' }),
  browserFixtureManifest: z.string().optional().meta({ env: 'BROWSER_FIXTURE_MANIFEST' }),
  browserFixtureUrl: z.string().optional().meta({ env: 'BROWSER_FIXTURE_URL' }),
  // `1` adds the supplemental profiles to the chat stress capture.
  chatStressSupplemental: z
    .string()
    .optional()
    .transform((value) => value === '1')
    .meta({ env: 'CHAT_STRESS_SUPPLEMENTAL' }),
  cinderTestComponents: z.string().optional().meta({ env: 'CINDER_TEST_COMPONENTS' }),
  cinderUpdateSeamAudit: z
    .string()
    .optional()
    .transform((value) => value === '1')
    .meta({ env: 'CINDER_UPDATE_SEAM_AUDIT' }),
  cinderVisualDiff: z.string().optional().meta({ env: 'CINDER_VISUAL_DIFF' }),
  cinderVisualCaptureDirectory: z
    .string()
    .optional()
    .meta({ env: 'CINDER_VISUAL_CAPTURE_DIRECTORY' }),
  curatedHighlighterOutputDirectory: z
    .string()
    .optional()
    .meta({ env: 'CURATED_HIGHLIGHTER_OUTPUT_DIRECTORY' }),
  fixtureHostMode: z.string().optional().meta({ env: 'FIXTURE_HOST_MODE' }),
  // Where Playwright's JSON reporter writes; the update entry point reads the report back.
  playwrightJsonOutputFile: z.string().optional().meta({ env: 'PLAYWRIGHT_JSON_OUTPUT_FILE' }),
  tmpdir: z.string().optional().meta({ env: 'TMPDIR' }),
});

function selectedEnvironment(): Record<string, string> {
  const names = [
    'BASELINE_DOCKER',
    'BASELINE_FORCE_NATIVE_BUILD',
    'BASELINE_HOST_GID',
    'BASELINE_HOST_UID',
    'BASELINE_PLAYWRIGHT_VERSION',
    'BASELINE_SOURCE_SHA',
    'BROWSER_FIXTURE_MANIFEST',
    'BROWSER_FIXTURE_URL',
    'CHAT_STRESS_SUPPLEMENTAL',
    'CINDER_TEST_COMPONENTS',
    'CINDER_UPDATE_SEAM_AUDIT',
    'CINDER_VISUAL_CAPTURE_DIRECTORY',
    'CINDER_VISUAL_DIFF',
    'CURATED_HIGHLIGHTER_OUTPUT_DIRECTORY',
    'FIXTURE_HOST_MODE',
    'PLAYWRIGHT_JSON_OUTPUT_FILE',
    'TMPDIR',
  ];
  return Object.fromEntries(
    names.flatMap((name) => {
      const value = process.env[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
}

/**
 * The environment Chromium launches with: the inherited one, plus `FONTCONFIG_FILE` on Linux so
 * `system-ui` and `sans-serif` resolve to a face with a bold (COR-3172). macOS ignores fontconfig,
 * so it launches with the inherited environment untouched.
 */
export function chromiumLaunchEnvironment(fontconfigFile: string): Record<string, string> {
  const inherited = Object.fromEntries(
    Object.entries(process.env).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, value]],
    ),
  );
  return process.platform === 'linux'
    ? { ...inherited, FONTCONFIG_FILE: fontconfigFile }
    : inherited;
}

const FONTCONFIG_FILE = resolve(import.meta.dirname, 'fontconfig', 'fonts.conf');

/**
 * The Playwright options that give a screenshot test the bold-capable font (COR-3172, COR-3198),
 * for `test.use` around the tests that capture one. Only the visual renderer (`CINDER_VISUAL_DIFF=capture`)
 * asks for it, and only those tests get it: a worker option launches its own browser, so the
 * behavioral specs sharing the run keep the stock font their geometry is measured against.
 */
export function captureFontOptions(): { launchOptions?: { env: Record<string, string> } } {
  return environmentConfiguration().cinderVisualDiff === 'capture'
    ? { launchOptions: { env: chromiumLaunchEnvironment(FONTCONFIG_FILE) } }
    : {};
}

/** Resolve browser fixture process configuration at the point of use. */
export function environmentConfiguration() {
  return environmentalist.sync({
    name: 'corvidae-browser-fixtures',
    schema,
    env: selectedEnvironment(),
    sources: ['env', 'defaults'],
    argv: [],
    coerce: false,
  });
}
