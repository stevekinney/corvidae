import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");

const run = (command: string[], cwd: string) =>
  Bun.spawnSync(command, { cwd, stdout: "pipe", stderr: "pipe" });

test("packed source type-checks under a consumer's strict compiler options", async () => {
  const packageJson = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  ) as { name: string; exports: Record<string, string> };
  const directory = await mkdtemp(join(tmpdir(), "velveteen-type-consumer-"));
  try {
    const tarball = join(directory, "velveteen.tgz");
    const packed = run(
      [
        process.execPath,
        "pm",
        "pack",
        "--ignore-scripts",
        "--filename",
        tarball,
      ],
      root,
    );
    expect(packed.stderr.toString()).not.toContain("error");
    expect(packed.exitCode).toBe(0);

    await Bun.write(
      join(directory, "package.json"),
      JSON.stringify({
        name: "velveteen-type-consumer",
        type: "module",
        private: true,
        dependencies: {
          [packageJson.name]: tarball,
          svelte: "5.57.1",
          typescript: "6.0.3",
          "@types/bun": "1.4.4",
          "@types/node": "26.6.6",
        },
      }),
    );
    const installed = run(
      [process.execPath, "install", "--ignore-scripts"],
      directory,
    );
    if (installed.exitCode !== 0)
      throw new Error(`bun install failed:\n${installed.stderr.toString()}`);

    await Bun.write(
      join(directory, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ESNext",
          module: "Preserve",
          moduleResolution: "Bundler",
          lib: ["ESNext", "DOM", "DOM.Iterable"],
          types: ["bun"],
          strict: true,
          noUncheckedIndexedAccess: true,
          exactOptionalPropertyTypes: true,
          erasableSyntaxOnly: true,
          verbatimModuleSyntax: true,
          isolatedModules: true,
          allowImportingTsExtensions: true,
          noEmit: true,
          skipLibCheck: true,
        },
        include: ["src/**/*.ts"],
      }),
    );
    const sourceDirectory = join(directory, "src");
    await mkdir(sourceDirectory, { recursive: true });
    const subpaths = Object.keys(packageJson.exports).map((key) =>
      join(packageJson.name, key),
    );
    expect(subpaths.length).toBeGreaterThan(0);
    await Bun.write(
      join(sourceDirectory, "imports.ts"),
      subpaths
        .map(
          (specifier, index) =>
            `import * as subpath${index} from ${JSON.stringify(specifier)};\nexport { subpath${index} };`,
        )
        .join("\n") + "\n",
    );

    const checked = run(
      [process.execPath, "--no-install", "x", "tsc", "--pretty", "false"],
      directory,
    );
    const output = `${checked.stdout.toString()}${checked.stderr.toString()}`;
    expect(output).toBe("");
    expect(checked.exitCode).toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 180_000);
