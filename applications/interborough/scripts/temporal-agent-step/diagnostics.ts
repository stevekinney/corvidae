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

/** Recognize the pinned Temporal tooling diagnostics at their expected phases. */
export function temporalDiagnostics(stderr: string) {
  const startupParts = stderr.split(developmentServerReady);
  const runtimeParts = startupParts[1]?.split(closingDevelopmentServer);
  if (startupParts.length !== 2 || runtimeParts?.length !== 2) return { unstructured: stderr };
  const [startup] = startupParts;
  const [worker, teardown] = runtimeParts;
  return {
    startup: startup?.replace(generatedClusterId, '').replace(localShardInitialization, '').trim(),
    worker: worker?.replace(temporalBundlerDeprecation, '').trim(),
    teardown: teardown?.replace(lostShardDuringShutdown, '').trim(),
  };
}
