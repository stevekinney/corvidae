import '@lostgradient/button/components/button/button.css';
import '@lostgradient/popover/components/popover/popover.css';
import GuidanceRegion from './guidance-region.svelte';
export default GuidanceRegion;
export { useGuidance } from '@lostgradient/foundation/utilities/use-guidance.ts';
export type {
  GuidanceApi,
  GuidanceClaim,
  GuidanceStorage,
} from '@lostgradient/foundation/utilities/use-guidance.ts';
export type { GuidanceRegionProps } from './guidance-region.types.ts';
export { GuidanceRegion };
