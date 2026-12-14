`StackedSections` keeps every section in the document in reading order; stacking is visual only, so screen readers and keyboard users move through the sections as ordinary content. A section holding focus comes to the front of the stack, so a focused control is never covered by a later section.

Give each section its own heading in the `section` snippet, and provide `label` when the stack needs a region name. Scaling turns off under reduced motion, leaving plain sticky stacking.
