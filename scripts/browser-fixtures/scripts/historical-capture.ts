export const SCREENSHOT_HELPER_PATH = 'testing/testing/src/helpers/screenshot.ts';
export const HISTORICAL_CAPTURE_HELPER = 'historical-capture-helper.ts';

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
