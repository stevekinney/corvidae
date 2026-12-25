#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { developApplication } from "./develop.ts";

const usage = `Usage: velveteen dev [options] [-- wrangler dev arguments]

  --port <number>          visit http://localhost:<number> (8787)
  --ip <address>           address to listen on (127.0.0.1)
  --config <file>          Wrangler configuration (wrangler.jsonc, .json or .toml)
  --routes <directory>     routes (src/routes, or routes)
  --static <directory>     public files (static)
  --base-path <path>       path the application is served under
  --define <name=value>    replacement for browser and Worker code, repeatable
  --plugin <module>        Bun plugin module for browser code, repeatable
  --loader <.ext=loader>   loader for the Worker bundle, repeatable
`;

function pairs(values: string[] | undefined, flag: string) {
  return Object.fromEntries(
    (values ?? []).map((value) => {
      const separator = value.indexOf("=");
      if (separator < 1) throw new Error(`${flag} takes name=value: ${value}`);
      return [value.slice(0, separator), value.slice(separator + 1)];
    }),
  );
}

const argv = Bun.argv.slice(2);
const divider = argv.indexOf("--");
const own = divider < 0 ? argv : argv.slice(0, divider);
const wranglerArguments = divider < 0 ? [] : argv.slice(divider + 1);

try {
  const { values, positionals } = parseArgs({
    args: own,
    allowPositionals: true,
    options: {
      port: { type: "string" },
      ip: { type: "string" },
      config: { type: "string" },
      routes: { type: "string" },
      static: { type: "string" },
      "base-path": { type: "string" },
      define: { type: "string", multiple: true },
      plugin: { type: "string", multiple: true },
      loader: { type: "string", multiple: true },
      help: { type: "boolean" },
    },
  });
  if (values.help || positionals.length !== 1 || positionals[0] !== "dev") {
    console.info(usage);
    process.exit(values.help ? 0 : 1);
  }
  const port = values.port === undefined ? undefined : Number(values.port);
  if (
    port !== undefined &&
    (!Number.isInteger(port) || port < 0 || port > 65535)
  )
    throw new Error("--port must be an integer from 0 to 65535");
  const server = await developApplication({
    ...(port === undefined ? {} : { port }),
    ...(values.ip ? { hostname: values.ip } : {}),
    ...(values.config ? { configPath: values.config } : {}),
    ...(values.routes ? { routesDirectory: values.routes } : {}),
    ...(values.static ? { staticDirectory: values.static } : {}),
    ...(values["base-path"] ? { basePath: values["base-path"] } : {}),
    define: pairs(values.define, "--define"),
    browserPlugins: values.plugin ?? [],
    loader: pairs(values.loader, "--loader") as Record<string, Bun.Loader>,
    wranglerArguments,
  });
  console.info(`velveteen: serving ${server.url}`);
  const close = () => void server.close();
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
  process.exitCode = await server.closed;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
