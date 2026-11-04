# Edit View — Styling Brief

Context for styling the Darkroom edit view. The view works; this brief is about the look only.

## Where things are

| File | What |
|---|---|
| `src/renderer/src/components/Editor.tsx` | Edit view markup: top bar, canvas stage, adjustments panel, `Section`, `Slider`, `SaveBadge` |
| `src/renderer/src/styles.css` | All styles. Edit view rules are at the end, under `/* Edit view */` |
| `src/renderer/src/components/CropOverlay.tsx` | Crop box over the canvas while the crop tool is open |
| `src/renderer/src/components/ExportDialog.tsx` | Export dialog (editor and viewer) |
| `src/renderer/src/components/ColorMixer.tsx` | Color Mixer section: Hue / Saturation / Luminance tabs, 8 colored sliders |
| `src/renderer/src/components/CurveEditor.tsx` | Curves section: channel tabs + SVG curve graph |
| `src/renderer/src/components/Viewer.tsx` | The **Edit** button (`button.primary` in the info panel) that opens the editor |
| `src/renderer/src/components/Grid.tsx` | The edited badge (`.badge.edited`) on grid tiles |

Theme tokens are on `:root` in `styles.css`: `--bg`, `--panel`, `--tile`, `--line`, `--text`, `--muted`, `--accent`, `--danger`. The app is dark only.

## Layout

```
.editor                       fixed, full window, z-index 30, column flex
├── header.editor-bar         Back · file name · save badge · spacer · Undo · Redo · Before · Reset all
└── .editor-body              grid: 1fr | 300px
    ├── .edit-stage           centers the canvas; also holds messages and the "Before" tag
    │   ├── canvas.edit-canvas    (created in JS, not in JSX)
    │   ├── p.edit-msg            "Loading…" or an error
    │   └── span.compare-tag      shown while comparing
    └── aside.edit-panel      scrolls
        ├── section.edit-section  Edit tab, grouped like Lightroom's Edit panel:
        │     Light (Exposure … Blacks, Brightness, ▸Curve) · Color (White Balance, Vibrance, Saturation, ▸Color Mixer, ▸Color Grading)
        │     · Effects (Grain, Vignette). Detail and Optics come later. Straighten / Vertical / Horizontal are only in the Crop tool.
        │     ▸ = .sub-section: .sub-section-head (button.sub-toggle + optional Reset link), .sub-section-body;
        │       .sub-section.closed when collapsed (kept in localStorage); .sub-label = a plain sub-heading (White Balance)
        │   ├── .edit-section-head     h3 + optional "Reset" (button.link.small)
        │   └── label.slider …
        │       ├── .slider-row        label text + value (span.muted)
        │       └── input[type=range]  (+ .track-temp / .track-tint / .track-hue)
        │   Curves has .curve-editor:
        │     .curve-tabs → button.curve-tab (.active, --channel color, span.curve-dot when changed) + "Reset R" link
        │     svg.curve-graph → g.curve-histogram (path.hist-r / .hist-g / .hist-b), .curve-grid, .curve-diagonal, path.curve-line (.other = other channels), circle.curve-point
        │   Color Mixer has .color-mixer: .mixer-tabs → button.mixer-tab (.active, span.mixer-dot when changed), then 8 label.slider with input.track-mix (inline gradient)
        │   Color Mixer sub-group: .mixer-mode (button.mixer-mode-tab Mixer | Point Color); Point Color = .point-color:
        │     .point-swatches (button.point-pick eyedropper, .active while picking; button.point-swatch per picked color), sliders, .point-remove;
        │     .edit-stage.picking while the eyedropper is on (crosshair cursor)
        │   Mixer tab: .mixer-body → .target-row (button.target-tool, .active while on; select; hint), then the color circles;
        │     .edit-stage.targeting while the targeted adjustment is on (ns-resize cursor)
        │   Effects has 2 × .effect-group (Grain, Vignette), each a .wheel-head and sliders
        │   Color Balance has 3 × .wheel (.wheel-head with .swatch, then Hue + Amount sliders)
        └── p.hint
```

## States to style

| State | Selector / where |
|---|---|
| Save status | `.save-badge` text is "Saving…" or "Saved"; `.save-badge.error-text` is "Not saved" (error in `title`) |
| Comparing | `.editor-bar button.active` (Before button), `.compare-tag` visible |
| Disabled | Undo / Redo / Reset all use `button:disabled` |
| Group changed | the "Reset" link in `.edit-section-head` only renders when the group is not default |
| Color wheel used | `.swatch` background is `hsl(hue 80% 55%)` when amount > 0, else transparent |
| Gradient tracks | `.track-temp` (blue → orange), `.track-tint` (green → magenta), `.track-hue` (rainbow) with a custom white thumb |

## Rules — do not break

- **Canvas sizing.** The canvas has the proxy's pixel size (up to 2560 px). CSS only scales it down: keep `max-width: 100%; max-height: 100%` on `.edit-canvas`, and `min-width: 0; min-height: 0` on `.edit-stage`. Do not set `width` / `height` attributes or a fixed CSS size.
- **Do not filter or blend the canvas** (CSS `filter`, `mix-blend-mode`, opacity). It must show the true pixel colors.
- **Keep the background around the photo neutral** (grey / black). A colored surround changes how people judge color.
- The canvas is created with `document.createElement`, so style it by class (`.edit-canvas`), not in JSX.
- Keyboard: Esc, `\`, ⌘Z / ⇧⌘Z must keep working; do not add focus traps that catch them.
- Sliders commit an undo step on `pointerup` / `keyup`. A custom slider must keep these events.
- The curve graph uses pointer capture and `touch-action: none`; keep both, and keep it square (`aspect-ratio: 1`).
- Crop tool: `.edit-stage > .crop-layer` must keep `grid-area: auto` (a placed grid child is positioned inside the stage padding and misses the canvas). The shade is clipped in `.crop-shade`; `.crop-box` and its handles are not clipped, so the handles stay grabbable at the photo edges.
- **Every icon-only control needs a name**: `title` (shown with its shortcut, e.g. `Undo (⌘Z)`) or `aria-label`. The shared hover tooltip (`src/renderer/src/lib/tooltip.ts`, style `.tooltip`) shows it after 0.35 s; it moves `title` to `data-tip` so the slow native tooltip does not show too.
- Window minimum size is 900 × 600. The layout must work there.

## Ideas to consider

- Collapsible sections, with the open state kept in `localStorage`.
- A histogram at the top of the panel (needs pipeline support later).
- Real color wheels in place of the hue + amount sliders.
- A filmstrip of the folder at the bottom of the stage.

## How to run

```bash
npm run dev
```

Open a folder, open a photo, then click **Edit** (or press **E**).
