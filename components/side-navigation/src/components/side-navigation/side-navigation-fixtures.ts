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
    // The trigger is a `<summary>`, which has no role to name, so the fixture gives it a test id.
    name: 'collapsed',
    host: './side-navigation.fixture.svelte',
    props: {
      active: 'phoenix',
      projectsExpanded: true,
    },
    interact: [{ action: 'click', target: { testId: 'first-group-trigger' } }],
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
