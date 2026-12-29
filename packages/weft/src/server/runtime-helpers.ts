/** Claim the next event sequence number for a workflow. */
export function claimNextSequence(
  sequenceCounters: Map<string, number>,
  workflowId: string,
): number {
  const current = sequenceCounters.get(workflowId);
  if (current === undefined) {
    throw new Error(`Sequence counter for workflow "${workflowId}" accessed before initialization`);
  }
  sequenceCounters.set(workflowId, current + 1);
  return current;
}

/** Evict the oldest workflow affinity entry when the cache grows beyond its cap. */
export function evictOldestAffinityEntries(
  workerAffinity: Map<string, string>,
  maxEntries: number,
): void {
  if (workerAffinity.size > maxEntries) {
    const firstKey = workerAffinity.keys().next().value;
    if (firstKey !== undefined) workerAffinity.delete(firstKey);
  }
}
