<script lang="ts">
  import Globe from '@lucide/svelte/icons/globe';
  import Link from '@lucide/svelte/icons/link';
  import { PersonCard } from '@lostgradient/cinder';

  const links = [
    { id: 'website', label: 'Ada Quill website', href: '#website', icon: Globe },
    { id: 'writing', label: 'Ada Quill writing', href: '#writing', icon: Link },
  ];
</script>

<PersonCard
  layout="horizontal"
  name="Ada Quill"
  role="Founder"
  bio="Writes the compiler and, when nobody is looking, the release notes."
  {links}
/>
