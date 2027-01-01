// A page that takes one component by its own entry, which the release publishes as
// `@lostgradient/cinder/combobox`, and the base stylesheet, which styles no component.
import { Combobox } from '@lostgradient/combobox/components/combobox/index.ts';
import { mount } from 'svelte';
import '../../../src/styles/index.css';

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
