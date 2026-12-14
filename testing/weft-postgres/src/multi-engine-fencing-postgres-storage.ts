/**
 * How a multi-engine fencing process opens the shared Postgres store: its own connection to the
 * server, on the scenario's own table (COR-3053).
 *
 * @module multi-engine-fencing-postgres-storage
 */

import { PostgresStorage } from '@lostgradient/storage-postgres';
import type { OpenFencingStorage } from '../../../packages/weft/src/testing/multi-engine-fencing.test-support.ts';

/** Opens the server at `location`, a connection URL, on the table `scope` names. */
export const openFencingStorage: OpenFencingStorage = (location, scope) =>
  new PostgresStorage({ url: location, table: scope });
