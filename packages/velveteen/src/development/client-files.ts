/**
 * The browser half of a development session, as real files for Bun's development server to bundle
 * and hot-update. It is the production browser registry, plus the entry that starts it and listens
 * for server rebuilds.
 */
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  clientRoles,
  registry,
  roleSource,
  wrapper,
  type Role,
} from "../build/entries.ts";
import { buildRouteManifest, createClientManifest } from "../routing/index.ts";

export const eventsPath = "/__velveteen/events";
export const revisionName = "velveteen-revision";

// A change no component can apply in place, such as a new route or a universal load, needs a new
// document. The registry accepts it: Bun asks each module an update passes through, not their importer.
const reload = `
if (import.meta.hot) import.meta.hot.accept(() => location.reload());
`;

const entry = `import { start } from "./registry.ts";

const application = start({ target: document.getElementById("app"), appid: "app" });
// The newest server data this document already shows.
let seen = Number(document.querySelector('meta[name="${revisionName}"]')?.getAttribute("content"));
new EventSource("${eventsPath}").onmessage = async (message) => {
  const state = JSON.parse(message.data);
  document.documentElement.dataset.velveteenRevision = String(state.build);
  if (state.error) console.error(state.error);
  else if (state.data > seen) {
    seen = state.data;
    try {
      await (await application).invalidateAll();
    } catch {
      location.reload();
    }
  }
};
await application;
`;

const shell = `<!doctype html><html><head></head><body><script type="module" src="./client.ts"></script></body></html>
`;

// An unchanged file is left alone, so that Bun reports no update for it.
async function writeChanged(path: string, contents: string): Promise<void> {
  const file = Bun.file(path);
  if ((await file.exists()) && (await file.text()) === contents) return;
  await Bun.write(path, contents);
}

export async function writeClientFiles(options: {
  directory: string;
  projectDirectory: string;
  routesDirectory: string;
}): Promise<void> {
  const existing = async (path: string) => {
    const source = join(options.projectDirectory, path);
    return (await Bun.file(source).exists()) ? source : undefined;
  };
  const matcherModule = await existing("src/params.ts");
  const manifest = await buildRouteManifest(options.routesDirectory, {
    matcherModule,
  });
  await mkdir(options.directory, { recursive: true });
  const files = new Map<string, string>();
  const entries: Partial<Record<Role, string>>[] = [];
  for (const [index, node] of manifest.nodes.entries()) {
    const roles: Partial<Record<Role, string>> = {};
    for (const role of clientRoles)
      if (roleSource(node, role)) {
        const name = `node-${index}-${role}.browser.ts`;
        files.set(name, wrapper(node, role, manifest.routesDirectory));
        roles[role] = name;
      }
    entries.push(roles);
  }
  files.set(
    "registry.ts",
    registry(
      entries,
      "browser",
      createClientManifest(manifest),
      manifest.matcherModule,
      await existing("src/transport.ts"),
    ) + reload,
  );
  files.set("client.ts", entry);
  files.set("shell.html", shell);
  for (const [name, contents] of files)
    await writeChanged(join(options.directory, name), contents);
  for (const name of await readdir(options.directory))
    if (!files.has(name))
      await rm(join(options.directory, name), { force: true });
}
