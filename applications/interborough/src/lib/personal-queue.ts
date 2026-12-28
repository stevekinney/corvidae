/**
 * The queue and the deployment that belong to one paired Worker (COR-3273). Every name of either
 * shape is reserved, so the host, its engine and the Workers page agree on which sessions are a
 * person's own Worker.
 *
 * It imports nothing, because the browser reads it too: the Workers page draws a paired Worker in a
 * section of its own, from its pairing, so whatever lists Weft's workers leaves its session out.
 *
 * @module personal-queue
 */

const PERSONAL_QUEUE = /^worker-([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i;

/** The queue of one installation. */
export const personalQueue = (installationId: string): string => `worker-${installationId}`;

/** The installation whose own queue this is, or `undefined` for an ordinary queue. */
export const installationOfQueue = (queue: string): string | undefined =>
  PERSONAL_QUEUE.exec(queue)?.[1];

const PERSONAL_DEPLOYMENT =
  /^corvidae-personal-worker\.([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i;

/**
 * The deployment one installation registers. Weft holds every Worker of a deployment and build to
 * the same Activities for good, so two Workers never share a deployment.
 */
export const personalDeployment = (installationId: string): string =>
  `corvidae-personal-worker.${installationId}`;

/** The installation whose own deployment this is, or `undefined` for an ordinary one. */
export const installationOfDeployment = (deploymentName: string): string | undefined =>
  PERSONAL_DEPLOYMENT.exec(deploymentName)?.[1];
