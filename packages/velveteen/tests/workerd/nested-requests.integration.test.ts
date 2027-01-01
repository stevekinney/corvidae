/** The table of `tests/server/nested-requests.test-support.ts`, in workerd. */
const { runSuiteInWorkerd } = (await import(
  new URL("../../../../testing/workerd/src/index.ts", import.meta.url).href
)) as { runSuiteInWorkerd(options: { suite: string }): Promise<void> };

await runSuiteInWorkerd({
  suite: new URL("../server/nested-requests.test-support.ts", import.meta.url)
    .pathname,
});
