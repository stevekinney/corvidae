// The suite's stand-in for the `@lostgradient/storage/testing` barrel. The barrel also exports the
// durability suites, which reach fake timers that workerd has no counterpart for, so the suite gets
// the contract runners alone.
export {
  runBasicStorageContract,
  runBinaryAndLargeScanStorageConformance,
  runConcurrentConditionalBatchConformance,
  runStorageCapabilityConformance,
} from '../../../storage/src/testing/storage-contract.ts';
