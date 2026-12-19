import type { FixtureModuleMaps } from '@lostgradient/testing/browser/fixture-loader';
import { startFixtureHost } from '@lostgradient/testing/browser/host';

import * as generatedModules from '../../.playwright/fixture-modules.ts';
import host from '../../host.ts';

startFixtureHost({ ...host, modules: generatedModules as unknown as FixtureModuleMaps });
