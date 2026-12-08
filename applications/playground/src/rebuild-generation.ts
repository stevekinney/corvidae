let rebuildGeneration = 0;

/** Read the generation used to fence artifact publication against invalidation races. */
export function getRebuildGeneration(): number {
  return rebuildGeneration;
}

/** Advance the generation after watcher-driven cache invalidation. */
export function incrementRebuildGeneration(): number {
  rebuildGeneration += 1;
  return rebuildGeneration;
}
