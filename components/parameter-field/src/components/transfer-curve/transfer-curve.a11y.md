# TransferCurve design and accessibility review

## Design review (required)

- Reviewer: Cinder implementation and rendered fixture review for COR-3329.
- Review outcome: Direct tests cover the component contract. The hosted desktop, tablet and mobile fixtures cover light and dark themes.
- Nearest neighbours: Input, Slider and ParameterField.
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

The SVG references the visible figure caption and text summary for its accessible name. Endpoints, midpoint, units and direction remain visible outside the graphic. The rendered review covers narrow widths. Screen-reader combinations, zoom and contrast measurements remain unverified.
