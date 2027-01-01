// A page that takes one component by its own entry, which the release publishes as
// `@lostgradient/cinder/combobox`. The page links the base stylesheet itself.
import { Combobox } from '@lostgradient/combobox/components/combobox/index.ts';
import { mount } from 'svelte';

mount(Combobox, {
  target: document.body,
  props: {
    id: 'destination',
    label: 'Destination',
    presentation: 'picker',
    options: [
      { value: 'projects', label: 'Projects' },
      { value: 'archive', label: 'Archive' },
    ],
  },
});
