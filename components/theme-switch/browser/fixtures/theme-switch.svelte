<script lang="ts">
  import {
    default as ThemeSwitch,
    type ThemeSwitchValue,
  } from '@lostgradient/theme-switch/components/theme-switch/index.ts';

  const fixture = new URLSearchParams(location.search).get('fixture');
  const values: readonly ThemeSwitchValue[] = ['light', 'system', 'dark'];

  let value = $state<ThemeSwitchValue>('system');
</script>

{#if fixture === 'every-value' || fixture === 'invalid'}
  <div class="values">
    {#each values as each (each)}
      <ThemeSwitch
        value={each}
        label={`Color theme, ${each}`}
        aria-invalid={fixture === 'invalid'}
        aria-describedby={fixture === 'invalid' ? 'theme-error' : undefined}
      />
    {/each}
    {#if fixture === 'invalid'}
      <p id="theme-error">Your theme wasn’t saved. Try again.</p>
    {/if}
  </div>
{:else if fixture === 'stretched'}
  <!-- A SettingRow stretches its control like this once the control stacks under the label. -->
  <div class="stretched">
    <ThemeSwitch bind:value label="Color theme" />
  </div>
{:else}
  <ThemeSwitch bind:value label="Color theme" />
{/if}

<style>
  .values {
    display: grid;
    gap: var(--cinder-space-4);
    justify-items: start;
  }

  .stretched {
    display: flex;
    flex-direction: column;
    align-items: stretch;
  }
</style>
