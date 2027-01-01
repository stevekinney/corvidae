/** COR-3702: what a Retry is told when the store cannot be reached while its run starts. */
import { afterEach } from 'bun:test';

import { cleanUp } from './testing/expired-reviews.test-support.ts';
import { openLosingSqlite } from './testing/lost-store.test-support.ts';
import { describeLostStoreAtRetry } from './testing/lost-store-retry.test-support.ts';

afterEach(cleanUp);

describeLostStoreAtRetry('SQLite', openLosingSqlite);
