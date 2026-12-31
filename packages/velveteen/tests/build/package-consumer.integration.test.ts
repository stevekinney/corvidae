import { spawnWithHangGuard } from "@lostgradient/testing/hang-guard";
import { expect, test } from "bun:test";
import { resolve } from "node:path";

test("the installed starter probe passes", async () => {
  // The installed consumer probe is `clean-consumer.integration.test.ts`; the lane runs it itself.
  const child = spawnWithHangGuard(
    [process.execPath, "tests/build/starter-probe.ts"],
    {
      cwd: resolve(import.meta.dir, "../.."),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [exit, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect({ exit, stdout, stderr }).toMatchObject({ exit: 0 });
});
