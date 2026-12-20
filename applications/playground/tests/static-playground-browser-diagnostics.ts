export interface FailedRequest {
  url: string;
  resourceType: string;
  error: string;
}

export interface MediaState {
  currentSrc: string;
  readyState: number;
  hasError: boolean;
}

export function isMediaCancellation(failure: FailedRequest, browser: string): boolean {
  return (
    browser === 'chromium' &&
    failure.resourceType === 'media' &&
    failure.error === 'net::ERR_ABORTED'
  );
}

/** Keep every failure unless Chromium cancelled a media load whose native element has metadata. */
export function unresolvedRequestFailures(
  failures: readonly FailedRequest[],
  media: readonly MediaState[],
  origin: string,
  browser: string,
): string[] {
  return failures
    .filter((failure) => {
      if (new URL(failure.url).origin !== origin) return false;
      return !(
        isMediaCancellation(failure, browser) &&
        !media.some((element) => element.currentSrc === failure.url && element.hasError) &&
        media.some(
          (element) =>
            element.currentSrc === failure.url && element.readyState >= 1 && !element.hasError,
        )
      );
    })
    .map((failure) => `requestfailed: ${failure.url} ${failure.error}`);
}
