/**
 * Visual-regression fixtures for SideNavigation.
 */
export default [
  {
    name: 'expanded',
    host: './side-navigation.fixture.svelte',
    props: {
      active: 'phoenix',
      projectsExpanded: true,
    },
  },
  {
    // Closed from the start: the trigger is a `<summary>`, which no interaction target can name.
    name: 'collapsed',
    host: './side-navigation.fixture.svelte',
    props: {
      active: 'phoenix',
      projectsExpanded: false,
    },
  },
  {
    name: 'focused-link',
    host: './side-navigation.fixture.svelte',
    props: {
      active: 'dashboard',
      projectsExpanded: true,
    },
    interact: [{ action: 'focus', target: { role: 'link', name: 'Dashboard' } }],
  },
];
