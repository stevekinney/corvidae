<script lang="ts">
  // Takes no props: the marker is fixed markup. The script block gives svelte2tsx a module to declare.
</script>

<!--
  The one required-field marker every label draws: a visible asterisk plus the
  word "required" for assistive technology (see styles/components/_field-label.css).
  The asterisk is hidden from the accessibility tree so a screen reader hears
  the word, not "star"; the word is visually hidden so sighted users see only
  the asterisk. The marker joins the label text, so it is announced with the
  field's name.
-->
<span class="cinder-_required-marker"
  ><span class="cinder-_required-marker__glyph" aria-hidden="true">*</span><span
    class="cinder-sr-only">required</span
  ></span
>
