export const developmentServerReady = '\nTemporal development server ready.\n';
export const closingDevelopmentServer = '\nClosing the Temporal development server.\n';

const generatedClusterId =
  /^time=\S+ level=WARN msg="Cluster Id in Cluster Metadata config is not a valid uuid\. Generating a new Cluster Id" component=metadata-initializer$/m;
const temporalBundlerDeprecation =
  /^\(node:\d+\) \[DEP0176\] DeprecationWarning: fs\.F_OK is deprecated, use fs\.constants\.F_OK instead\n    at Object\.get \[as F_OK\] \([^\n]*[\\/]@temporalio[\\/]worker[\\/]lib[\\/]workflow[\\/]bundler\.js:\d+:\d+\)(?:\n    at [^\n]+)*$/m;
const lostShardDuringShutdown =
  /^time=\S+ level=ERROR msg="Queue reader unable to retrieve tasks" .* error="shard status unknown"$/m;

/** Recognize three diagnostics from the pinned Temporal tools at the phases that emit them. */
export function temporalDiagnostics(stderr: string) {
  const startupParts = stderr.split(developmentServerReady);
  const runtimeParts = startupParts[1]?.split(closingDevelopmentServer);
  if (startupParts.length !== 2 || runtimeParts?.length !== 2) return { unstructured: stderr };
  const [startup] = startupParts;
  const [worker, teardown] = runtimeParts;
  return {
    startup: startup?.replace(generatedClusterId, '').trim(),
    worker: worker?.replace(temporalBundlerDeprecation, '').trim(),
    teardown: teardown?.replace(lostShardDuringShutdown, '').trim(),
  };
}
