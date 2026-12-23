<script lang="ts">
  /**
   * The Cinder card from lostgradient.com: a switch, a button, a checkbox and a slider drawn in
   * scan lines with a red, green and blue fringe, and the cyan dot as the switch's thumb. The
   * same drawing is the share image, so the two stay one picture.
   */
  const uid = $props.id();
  const channels = [
    { fill: '#f00', shift: -0.9 },
    { fill: '#0f0', shift: 0 },
    { fill: '#00f', shift: 0.9 },
  ];
</script>

<svg
  viewBox="10 6 160 88"
  role="img"
  aria-label="A switch, a button, a checkbox and a slider drawn in scan lines, with a cyan dot in the switch"
>
  <defs>
    <pattern id="{uid}-rows" width="180" height="2.2" patternUnits="userSpaceOnUse">
      <rect width="180" height="1.45" fill="#fff" />
    </pattern>
    <mask id="{uid}-scan">
      <rect width="180" height="100" fill="url(#{uid}-rows)" />
    </mask>
  </defs>
  <g mask="url(#{uid}-scan)">
    <g class="screen">
      <rect width="180" height="100" fill="#070808" />
      {#each channels as { fill, shift } (fill)}
        <g class="channel" {fill} transform="translate({shift} 0)">
          <rect x="16" y="14" width="66" height="32" rx="16" />
          <rect x="19" y="17" width="60" height="26" rx="13" fill="#070808" />
          <rect x="94" y="14" width="68" height="32" rx="7" />
          <rect x="110" y="27" width="36" height="6" rx="3" fill="#070808" />
          <rect x="16" y="56" width="30" height="30" rx="7" />
          <path
            d="m24 71 5.5 6 9-11.5"
            fill="none"
            stroke="#070808"
            stroke-width="5"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
          <rect x="58" y="68" width="104" height="6" rx="3" opacity="0.45" />
          <rect x="58" y="66.5" width="62" height="9" rx="4.5" />
          <circle cx="120" cy="71" r="13.5" fill="#070808" />
          <circle cx="120" cy="71" r="11" />
        </g>
      {/each}
    </g>
  </g>
  <circle cx="66" cy="30" r="10.5" fill="#58cef8" />
</svg>

<style>
  svg {
    display: block;
    inline-size: 100%;
    block-size: auto;
  }

  .screen {
    isolation: isolate;
  }

  .channel {
    mix-blend-mode: screen;
  }
</style>
