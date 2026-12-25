import { repositoryPackageSuite } from '@lostgradient/testing/browser/package-suite';

export const suite = await repositoryPackageSuite(import.meta.dirname);

if (import.meta.main) await suite.main(Bun.argv.slice(2));
