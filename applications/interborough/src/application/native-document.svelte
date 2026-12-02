<script lang="ts">
  import { getNavigationState } from '@lostgradient/velveteen/navigation';
  import { onDestroy } from 'svelte';
  import { router } from '~/src/lib/router.svelte.ts';
  import '~/src/styles/index.css';
  import App from './app.svelte';

  onDestroy(router.bindNative(getNavigationState()));
</script>

<App />
