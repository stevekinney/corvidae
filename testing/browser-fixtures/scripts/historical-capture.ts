export const SCREENSHOT_HELPER_PATH = 'testing/testing/src/helpers/screenshot.ts';
export const HISTORICAL_CAPTURE_HELPER = 'historical-capture-helper.ts';
/**
 * Every Chromium switch a fixture capture adds, each passed as its own `args` element. Partial
 * raster is off because Chromium re-rasterizes an invalidated rectangle after earlier tests in a
 * shard, which flips an anti-aliased pixel between renders of one commit (COR-3321).
 */
export const FIXTURE_RASTERIZATION_SWITCHES = [
  '--disable-skia-runtime-opts',
  '--disable-partial-raster',
] as const;
/** The receipt value: the switches in order, separated by one space (no switch contains whitespace). */
export const FIXTURE_RASTERIZATION_FLAG = FIXTURE_RASTERIZATION_SWITCHES.join(' ');
export const FIXTURE_RASTERIZATION_RECEIPT = 'fixture-rasterization.txt';
export const CAPTURE_PLAYWRIGHT_CONFIG = 'testing/browser-fixtures/.capture-playwright.config.ts';

/** Preserve the archived Playwright configuration and standardize only Chromium's capture rasterizer. */
export const CAPTURE_PLAYWRIGHT_CONFIGURATION = `
import archived from './playwright.config.ts';

if (!archived.projects?.some((project) => project.name === 'chromium')) {
  throw new Error('Archived fixture config needs its Chromium project.');
}
export default {
  ...archived,
  projects: archived.projects.map((project) => {
    if (project.name !== 'chromium') return project;
    const use = project.use ?? {};
    const launchOptions = use.launchOptions ?? {};
    return {
      ...project,
      use: {
        ...use,
        launchOptions: {
          ...launchOptions,
          args: [...(launchOptions.args ?? []), ...${JSON.stringify(FIXTURE_RASTERIZATION_SWITCHES)}],
        },
      },
    };
  }),
};
`;

/** Add capture at the archived helper's mode dispatch, retaining its setup and baseline options. */
export function historicalCaptureHelper(source: string, sha: string): string | undefined {
  if (/if \(mode === 'capture'\)/.test(source)) return undefined;
  const dispatch = '  const mode = resolveVisualDiffMode();';
  if (
    source.split(dispatch).length !== 2 ||
    !source.includes('function screenshotName(') ||
    !source.includes('function screenshotOptions(')
  ) {
    throw new Error(
      `Commit ${sha} uses an unsupported fixture screenshot helper at ${SCREENSHOT_HELPER_PATH}.`,
    );
  }

  return source.replace(
    dispatch,
    `  if (process.env.CINDER_VISUAL_DIFF === 'capture') {
    const directory = process.env.CINDER_VISUAL_CAPTURE_DIRECTORY;
    if (!directory) throw new Error('CINDER_VISUAL_CAPTURE_DIRECTORY is required.');
    const path = directory + '/' + screenshotName(key).join('/');
    const snapshot = screenshotOptions(page, options);
    await mkdir(dirname(path), { recursive: true });
    await page.screenshot({
      path,
      fullPage: snapshot.fullPage ?? false,
      scale: snapshot.scale ?? 'css',
      animations: snapshot.animations ?? 'disabled',
      caret: snapshot.caret ?? 'hide',
      ...(snapshot.mask === undefined ? {} : { mask: snapshot.mask }),
    });
    return;
  }

${dispatch}`,
  );
}
