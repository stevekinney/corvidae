/** The overlaps, over memory. `billing.integration.test.ts` runs them over real stores. */

import { MemoryStorage } from '@lostgradient/storage';
import { describeBillingContract } from './billing.contract.test-support.ts';

const storage = new MemoryStorage();
describeBillingContract('memory', async () => storage);
