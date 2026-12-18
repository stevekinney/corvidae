# Browser page tools

`armorer/webmcp` exposes explicitly selected toolbox operations through a browser model context. Importing this entry point accesses no browser globals and imports no server transports or provider integrations. The application discovers the API, chooses the exposed names, and owns the registration lifetime.

```ts
import type { Toolbox } from 'armorer';
import { registerWebMCPTools, type WebMCPModelContext } from 'armorer/webmcp';

declare const toolbox: Toolbox;

// `toolbox` is your existing Armorer toolbox. Discover the experimental API
// at the application boundary rather than relying on global type augmentation.
const context = (document as Document & { modelContext?: WebMCPModelContext }).modelContext;
const lifetime = new AbortController();
const dispose = registerWebMCPTools(toolbox, ['set_print_copies'], context, lifetime.signal);

// Either operation removes only registrations belonging to this call.
lifetime.abort();
dispose();
```

The browser must support signal-scoped `registerTool`. An absent context or an already-aborted signal produces a no-op disposer. This integration never clears the model context, unregisters by name, or changes unrelated registrations. Names must be unique and resolve to exactly one toolbox definition. Every selected schema must be a Zod object representable as Draft-7 JSON Schema; conversion preserves required and optional fields, descriptions, bounds, and identifier formats. All definitions are checked before any registration. A registration failure aborts registrations already created by that call.

Invocation uses the selected definition's canonical identifier through `toolbox.execute`. The toolbox validates the original arguments and applies transforms once before running the tool. Its policies, middleware, and cancellation continue to apply. Registration lifetime and per-invocation signals are combined. Aborting or disposing also rejects subsequent calls through retained definitions. Tool errors reject; successful results are serialized to plain JSON. Undefined results, cycles, and BigInt values reject. Use JSON-compatible tool results.

The [portable print settings example](webmcp-example.ts) exports `mountPrintSettings(context, signal?)`, returning `{ dispose, readCopies }`. It exposes `set_print_copies` with an integer `copies` field bounded from 1 to 10. It needs no hardware, host messaging, or browser globals and can be bundled as a browser consumer. Calling it with `undefined` exercises the absent-API path. Applications should dispose their registrations when the owning view or connection ends and register again for a new lifetime.

The subpath is a workspace source export. The existing agent-library release packer derives published export entries from the workspace manifest, so the same subpath is included when Armorer is next packaged and published. Publishing and consumer upgrades are separate delivery steps.
