let rebuildGeneration = 0;
let documentGeneration = 0;

/** Read the generation used to fence artifact publication against invalidation races. */
export function getRebuildGeneration(): number {
  return rebuildGeneration;
}

/** Advance the generation after watcher-driven cache invalidation. */
export function incrementRebuildGeneration(preserveDocuments = false): number {
  rebuildGeneration += 1;
  if (!preserveDocuments) documentGeneration += 1;
  return rebuildGeneration;
}

/** A separate revision for changes that can alter the compiled document graph. */
export function getDocumentGeneration(): number {
  return documentGeneration;
}

/** Publish a completed change that alters the compiled document graph. */
export function incrementDocumentGeneration(): number {
  documentGeneration += 1;
  return documentGeneration;
}
