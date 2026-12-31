/** What the caller of a start is told when the store cannot be reached while the run starts. */
import { afterEach } from 'bun:test';

import { cleanUp } from '../testing/expired-reviews.test-support.ts';
import { describeLostStoreAtChatStart } from '../testing/lost-store-chat.test-support.ts';
import { openLosingSqlite } from '../testing/lost-store.test-support.ts';

afterEach(cleanUp);

describeLostStoreAtChatStart('SQLite', openLosingSqlite);
