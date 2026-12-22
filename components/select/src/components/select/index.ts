import NativeSelect from './native-select.svelte';
import './select.css';
import Select from './select.svelte';

export default Select;
export type {
  SelectGroup,
  SelectOption,
  SelectPresentation,
  SelectProps,
  SelectTone,
  SelectVariant,
  SelectWidth,
} from './select.types.ts';
export { NativeSelect, Select };
