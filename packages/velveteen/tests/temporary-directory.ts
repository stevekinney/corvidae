import { mkdir, mkdtemp } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * `mkdtemp` that first makes the parent folder. A fresh checkout has no `.velveteen`, so a test that
 * counts on another test having made it fails when it runs alone.
 */
export async function makeTemporaryDirectory(prefix: string): Promise<string> {
  await mkdir(dirname(prefix), { recursive: true });
  return mkdtemp(prefix);
}
