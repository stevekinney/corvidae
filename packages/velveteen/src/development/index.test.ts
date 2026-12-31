import { quietFor, waitUntil } from "@lostgradient/testing/wait-until";
import { expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { prepareGeneratedGraph } from "./index.ts";
import { makeTemporaryDirectory } from "../../tests/temporary-directory.ts";

test("a source edit the watcher drops still republishes, and stops after close", async () => {
  const parent = join(import.meta.dir, "../../.velveteen/development-test");
  const directory = await makeTemporaryDirectory(join(parent, "graph-"));
  const sourceDirectory = join(directory, "source");
  const outputDirectory = join(directory, "output");
  await mkdir(sourceDirectory);
  await Bun.write(
    join(sourceDirectory, "main.ts"),
    "export const value = 1;\n",
  );
  let watcherClosed = false;
  const graph = await prepareGeneratedGraph({
    sourceDirectory,
    outputDirectory,
    files: ["main.ts"],
    // Never reports a change, as Bun's recursive watch sometimes does not.
    watch: () => ({
      close: () => {
        watcherClosed = true;
      },
    }),
  });
  const generated = Bun.file(join(outputDirectory, "main.ts"));
  try {
    expect(await generated.text()).toContain("value = 1");
    await Bun.write(
      join(sourceDirectory, "main.ts"),
      "export const value = 22;\n",
    );
    await waitUntil(
      async () => {
        const contents = await generated.text();
        return contents.includes("value = 22");
      },
      {
        message: "the edited source to republish without a watch event",
      },
    );
    await graph.close();
    expect(watcherClosed).toBe(true);
    await Bun.write(
      join(sourceDirectory, "main.ts"),
      "export const value = 333;\n",
    );
    await quietFor(250);
    const final = await generated.text();
    expect(final.includes("value = 333")).toBe(false);
  } finally {
    await graph.close();
    await rm(directory, { recursive: true, force: true });
  }
});
