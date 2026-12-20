# TransferCurve design and accessibility review

## Design review (required)

- Reviewer: implementation worker, source and direct component-test review only.
- Review outcome: source semantics and direct tests pass; independent rendered design review remains a delivery gate owned by the coordinator.
- Nearest neighbours: Input, RangeSlider and ParameterField.
- Why this component exists: A linear source mapping needs a spatial preview with a visible textual equivalent for endpoints, midpoint and direction.
- Findings and resolutions: non-finite and out-of-range endpoints do not produce misleading curve geometry; endpoint edits retain source order.

## Novel interaction accessibility review

- Applies: no. The figure is non-interactive and introduces no keyboard or focus model.

### Focus management

There are no focusable controls.

### Keyboard matrix

| Key or gesture     | Context | Expected behavior                                    |
| ------------------ | ------- | ---------------------------------------------------- |
| Reading navigation | Figure  | Read the named graphic and visible endpoint summary. |

### Assistive-technology announcements

The SVG references the visible figure caption and text summary for its accessible name. Endpoints, midpoint, units and direction remain visible outside the graphic. Direct tests pass; screen-reader/browser combinations and rendered contrast, zoom and narrow-width checks have not been independently verified.
