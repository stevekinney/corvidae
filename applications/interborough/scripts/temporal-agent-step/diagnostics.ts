export const developmentServerReady = '\nTemporal development server ready.\n';
export const closingDevelopmentServer = '\nClosing the Temporal development server.\n';

const generatedClusterId =
  /^time=\S+ level=WARN msg="Cluster Id in Cluster Metadata config is not a valid uuid\. Generating a new Cluster Id" component=metadata-initializer$/m;
const temporalBundlerDeprecation =
  /^\(node:\d+\) \[DEP0176\] DeprecationWarning: fs\.F_OK is deprecated, use fs\.constants\.F_OK instead\n    at Object\.get \[as F_OK\] \([^\n]*[\\/]@temporalio[\\/]worker[\\/]lib[\\/]workflow[\\/]bundler\.js:\d+:\d+\)(?:\n    at [^\n]+)*$/gm;
const localShardInitialization =
  /^time=\S+ level=ERROR msg="Queue reader unable to retrieve tasks" shard-id=1 address=127\.0\.0\.1:\d+ component=(?:outbound|visibility|transfer|timer)-queue-processor queue-reader-id=0 error="shard status unknown"$/gm;
const lostShardDuringShutdown =
  /^time=\S+ level=ERROR msg="Queue reader unable to retrieve tasks" .* error="shard status unknown"$/m;

// The development server logs this when an RPC's stream closes as its handler returns: the metrics
// interceptor finds the context still open, then cannot attach its trailer. The handler's own
// result is unaffected. No SDK process writes this log format.
const abandonedMetricsTrailer =
  /^time=\S+ level=ERROR msg="unable to add metrics baggage to gRPC trailer" error="rpc error: code = Internal desc = transport: SendHeader called multiple times"$/gm;

// The Temporal SDK's own readiness check (sdk-core `EphemeralServer::start`) connects until the
// server answers, and each connection asks `GetSystemInfo`. A frontend that is listening but not
// yet healthy refuses the request and logs it. Expected only before the server is ready.
const refusedReadinessCheck =
  /^time=\S+ level=ERROR msg="service failures" operation=GetSystemInfo grpc_code=Unavailable error="Frontend is not healthy yet"$/gm;

// The server's own worker service can dial the frontend before it is healthy. It logs this and
// dials again while the error is `Unavailable`, as this refusal is (`common/sdk/factory.go`).
// Expected only before the server is ready.
const earlyWorkerDial =
  /^time=\S+ level=WARN msg="error creating sdk client" service=worker error="failed reaching server: Frontend is not healthy yet"$/gm;

/** Recognize the pinned Temporal tooling diagnostics at their expected phases. */
export function temporalDiagnostics(stderr: string) {
  const startupParts = stderr.split(developmentServerReady);
  const runtimeParts = startupParts[1]?.split(closingDevelopmentServer);
  if (startupParts.length !== 2 || runtimeParts?.length !== 2) return { unstructured: stderr };
  const [startup] = startupParts;
  const [worker, teardown] = runtimeParts;
  return {
    startup: startup
      ?.replace(generatedClusterId, '')
      .replace(localShardInitialization, '')
      .replace(refusedReadinessCheck, '')
      .replace(earlyWorkerDial, '')
      .trim(),
    worker: worker
      ?.replace(temporalBundlerDeprecation, '')
      .replace(abandonedMetricsTrailer, '')
      .trim(),
    teardown: teardown?.replace(lostShardDuringShutdown, '').trim(),
  };
}
