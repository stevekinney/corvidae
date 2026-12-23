<script lang="ts">
  import '@lostgradient/foundation/components/_field-label.css';
  // Takes no props: the marker is fixed markup. The script block gives svelte2tsx a module to declare.
</script>

<!--
  The one required-field marker every label draws: a visible asterisk, drawn as
  generated content (see styles/components/_field-label.css) so it is no part of
  the label's text or the field's accessible name. Every field that draws it also
  sets `required` or `aria-required` on its control or group, which is what a
  screen reader announces (Loupe audit round two, 2026-12-16).
-->
<span class="cinder-_required-marker" aria-hidden="true"
  ><span class="cinder-_required-marker__glyph"></span></span
>
