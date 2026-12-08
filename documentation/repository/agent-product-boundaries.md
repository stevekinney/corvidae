# Agent product ownership and dependency boundaries

The [team roadmap](https://docs.google.com/document/d/1jrE65Dkn5R4gnxV5i7BsgECmNAttleNNFj9nY1IUqTw/edit) assigns the reusable agent foundations to COR and the native Temporal and commercial paths to SEM. The [C01.1 inventory](https://linear.app/lost-gradient/document/cor-3033-corvidae-roadmap-baseline-evidence-a6378e9cd9d5) records the source and publication evidence at Corvidae commit `5064e6f91129487b58338b02ca0d73db29da0553`. These boundaries describe responsibility and permitted dependency direction. Package selection and entry-point qualification belong to C02.1.

## Ownership and dependencies

| Surface | Owner | Dependency direction and present state |
| --- | --- | --- |
| Shared Corvidae contracts and reusable libraries, including Operative, storage, tools and interface components | COR | Libraries expose reusable capabilities to applications and external consumers. Workspace libraries depend on other declared workspace libraries. Browser component source follows the browser configuration. |
| Weft engine and its Corvidae integration | COR | Weft is an independently shippable execution engine. Operative and Bureau currently use Weft directly. The planned extracted Weft integration depends on the shared execution contract and Weft. |
| Corvidae Temporal adapter | COR | The planned adapter depends on official Temporal SDKs and public COR contracts and runs on ordinary Temporal infrastructure. Its acceptance is separate from the native Sempiternal service. |
| Bureau and Interborough | COR | Bureau provides application services over Operative and Weft. Interborough consumes Bureau, shared libraries and its trusted in-process plugins. The existing Weft path supports an independent Interborough release. |
| Native Temporal tooling and instrumentation | SEM | Sempiternal owns its native SDK integrations and operator tooling. A consumer can use selected public Corvidae packages without adopting Interborough or the Corvidae execution adapters. |
| Sempiternal commercial service and managed execution | SEM | SEM owns tenant policy, customer-facing behavior, billing and operations. Its service can consume public COR capabilities. Corvidae packages and adapters must build and operate without SEM's private service. |

The roadmap keeps Corvidae, Sempiternal's open-source Temporal tools, and the paid Sempiternal platform independently shippable. The Corvidae Temporal adapter and a native SEM integration have separate acceptance gates. The current Weft coupling is visible in [Operative's engine constructor](../../packages/operative/src/durable/create-run-engine.ts), [Bureau's durable recovery](../../packages/bureau/src/bureau-seams/durable-recovery.ts), and the [Interborough manifest](../../applications/interborough/package.json). The planned integration boundaries do not imply that an extracted driver or a Temporal adapter already exists.

Within the workspace, [workspace layout](workspace-layout.md) specifies ownership of applications, libraries, testing and plugins. [`workspace-contract.integration.test.ts`](../../scripts/workspace-contract.integration.test.ts) checks workspace membership and dependency rules. [`plugin-dependency-rules.ts`](../../scripts/plugin-dependency-rules.ts) constrains plugin dependencies. The [export runtime reach guard](../../scripts/check-export-runtime-reach.ts) examines public library entry points for Bun-only and test-only reach.

## Runtime evidence and limits

| Family | Evidence and supported boundary |
| --- | --- |
| Shared source libraries | Workspace exports are TypeScript source compiled by consumers. Runtime support varies by entry point and adapter. The [export reach allowlist](../../scripts/export-runtime-reach-allowlist.json) records exceptions rather than claiming a universal runtime target. |
| Weft | The [Weft README](../../packages/weft/README.md) describes Bun server use and a browser worker path. Its Worker authoring and A2A exports are request-scoped, while the engine, server and realms need a host. Browser persistence surfaces remain experimental pending the stated real-browser gate. The [Node server integration test](../../packages/weft/src/server/node-runtime.integration.test.ts) exercises the Node host. |
| Storage and API transport | [Storage](../../packages/storage/README.md) and [Backchannel](../../packages/backchannel/README.md) document Cloudflare Workers with `nodejs_compat`. Backchannel WebSocket operations require a host-provided `WebSocketPair`-backed socket. The [registry consumer](../../testing/workerd/consumer/package.json) pins selected public packages for the [Miniflare consumer check](../../testing/workerd/scripts/test-consumer.ts). Individual storage adapters have their own host requirements. |
| Browser components | Cinder, Chat, Editor and Terminal use the shared browser TypeScript and lint policy. Their consumers compile their Svelte and TypeScript source in the workspace. The public package surface and server rendering evidence must be checked for each selected component. |
| Interborough | The [application manifest](../../applications/interborough/package.json) owns its Bun development, host and build commands and consumes the private workspace graph. Its release process builds a pinned revision and verifies installed artifacts on each target, as described in [workspace layout](workspace-layout.md#release-intent). |

The workspace manifests are private source-package declarations, including manifests for packages also published to npm. [Release entries](../../scripts/agent-library-release-entries.ts), the [npm release workflow](../../.github/workflows/cinder-npm-release.yml), and [published exports](../../scripts/published-exports.json) identify published surfaces and their release checks. The private `stevekinney/corvidae-mirror` repository owns source transforms for public package mirrors. Its transformed outputs and the npm release workflow are separate publication paths, and a workspace export alone is not publication evidence.

The exact runtime and publication matrix for an approved consumer belongs to C02.1. Package names, browser imports, and an existing test do not by themselves establish support for every export, adapter, or deployment mode.
