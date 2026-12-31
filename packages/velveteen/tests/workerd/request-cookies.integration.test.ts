/** The cookie table of `tests/server/request-cookies.test-support.ts`, in workerd. */
const { runSuiteInWorkerd } = (await import(
  new URL("../../../../testing/workerd/src/index.ts", import.meta.url).href
)) as { runSuiteInWorkerd(options: { suite: string }): Promise<void> };

await runSuiteInWorkerd({
  suite: new URL("../server/request-cookies.test-support.ts", import.meta.url)
    .pathname,
});
