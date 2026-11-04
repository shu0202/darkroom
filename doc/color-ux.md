# Color Mixer and Color Grading — UX Research

Context for a less wordy **Color Mixer** and **Color Grading** in the Edit tool. Read this before you change `ColorMixer.tsx` or the Color Grading part of `Editor.tsx`.

## Problem now

- **Color Mixer:** a Hue / Saturation / Luminance tab bar, then **8 labeled sliders** (Red … Magenta). Too many rows and labels.
- **Color Grading:** for each of Shadows / Midtones / Highlights, a heading plus **Hue and Amount sliders** = 6 sliders and 3 headings. A hue slider is a poor way to pick a tint, and there is no luminance per range, no global tint, no blending or balance.

## Lightroom Color Mixer

Two display modes of the same values (Adjust menu):

| Mode | Layout |
|---|---|
| **HSL** | Tabs Hue / Saturation / Luminance / All, each with 8 color sliders. (What Darkroom has now.) |
| **Color** | A **row of color circles** (one per range). Click a circle → **3 sliders** (Hue, Saturation, Luminance) for that color. A rainbow icon at the end shows all colors. Small grey **dots under a circle** show the ranges that have changes. |

Other details:

- **Targeted Adjustment Tool:** a small icon in the panel; drag up / down on the photo to change the range(s) under the pointer. Useful because a real color (skin, sky) often spans two ranges (red / orange, aqua / blue).
- **Range preview:** Alt / Option-drag on a slider → the selected range stays in color, the rest of the photo turns grey, so you see which pixels the slider changes.
- Double-click a color name (Classic) resets that color's sliders.
- **Point Color** (a second tab): eyedropper picks one exact color in the photo; Hue / Saturation / Luminance shift plus Range / Variance controls. Done in Darkroom with one Range slider (no separate Variance).
- Lightroom (cloud) and Lightroom mobile show the circle layout by default. The sources found document the Classic panel; check a current Lightroom build before you copy details.

## Lightroom Color Grading

Replaced the old Split Toning panel (Lightroom 2020).

**View switcher** — a row of icons at the top:

| View | Shows |
|---|---|
| **3-Way** (default on desktop) | Midtones wheel on top, Shadows and Highlights wheels below, each small, each with a Luminance slider |
| Shadows / Midtones / Highlights | One large wheel for that range |
| **Global** | One large wheel that tints the whole photo; not in 3-Way |

Changes in 3-Way and the single views are the same values.

**Wheel interaction:**

- One **handle**: angle = hue, distance from the center = saturation (center 0, edge 100). Click anywhere on the wheel to move the handle there.
- A second **hue-only handle** on the outer ring.
- Drag starting on the handle = soft constraint: dragging along the same hue changes only saturation, until you move far away from it.
- **Shift** = keep hue (saturation only). **⌘ / Ctrl** = keep saturation (hue only). **⌥ / Alt** = fine adjust (smaller steps).
- **Double-click** a handle → reset. Right-click a wheel → reset this / 3-way / all, copy and paste wheel settings.
- Classic: an **eye icon** per wheel; press and hold to hide that wheel's effect.

**Below the wheels:**

- **Luminance** slider per wheel (−100 … +100); works without a tint.
- Hue and Saturation **number sliders** under a disclosure triangle in the single views (closed by default), for exact values.
- **Blending** (default 50): how much the three ranges overlap. 0 = least overlap, 100 = all ranges mix. ⌥ / Alt while dragging shows all three tints at full saturation, so you can see the ranges.
- **Balance** (default 0): moves the split between ranges; left = more pixels count as shadows, right = more count as highlights.
- Global ignores Blending and Balance.

## Proposal for Darkroom

### Color Mixer — circles + 3 sliders

```
 ●  ●  ●  ●  ●  ●  ●  ●        ← 8 color circles; selected one has a ring
 ·        ·                    ← dot = this color has changes
 Hue         ─────○─────  +12  ← track shows the hue shift for that color
 Saturation  ─────○─────  −20  ← track grey → full color
 Luminance   ─────○─────    0  ← track dark → light of that color
```

- Drop the H / S / L tab bar and the 8-slider list: 8 rows → 3 rows plus one row of circles.
- Remember the selected color per session (or in `localStorage`).
- Double-click a circle → reset that color.
- Done: ⌥-drag range preview, targeted adjustment (target button + Hue / Saturation / Luminance select), Point Color (`PointColor.tsx`, the Mixer | Point Color tabs).
- No change to the sidecar `colorMixer` group or the shader.

### Color Grading — wheels

```
 [3-way] [Shadows] [Midtones] [Highlights] [Global]   ← icon row
            ( Midtones )
   ( Shadows )      ( Highlights )                     ← small wheels, handle = hue + amount
   Lum ──○──        Lum ──○──
 Blending ─────○─────  50
 Balance  ─────○─────   0
```

- Wheel: a canvas or SVG disc (conic hue gradient + radial fade to grey in the center), one handle. Map angle → `hue`, radius → `amount` (the existing `ColorWheel` values), so old sidecars keep working.
- Keys: Shift (hue lock), ⌘ / Ctrl (saturation lock), ⌥ / Alt (fine), double-click handle (reset). Commit an undo step on `pointerup`, as the sliders do.
- 3-Way fits the 268 px panel with ~96 px wheels; single views use a ~200 px wheel plus the Hue / Saturation number sliders under a disclosure.
- New values (sidecar group `colorBalance` grows; old files load with defaults): `luminance` per wheel, a `global` wheel, `blending` (50), `balance` (0). Pipeline: luminance offset per range, range weights driven by blending and balance, global tint applied to all pixels.
- Keyboard access: arrow keys on a focused wheel move hue (left / right) and saturation (up / down).

## Sources

- [Adobe blog — Introducing Color Grading](https://blog.adobe.com/en/publish/2020/10/20/introducing-color-grading)
- [Adobe help — Color Mixer (Lightroom Classic)](https://helpx.adobe.com/uk/lightroom-classic/desktop/process-and-develop-photos/color-mixer.html)
- [Julieanne Kost — Color Mixer in Lightroom Classic](https://jkost.com/blog/2022/08/the-hsl-color-bw-panels-in-lightroom-classic.html)
- [Julieanne Kost — Color Grading in Lightroom Classic](https://jkost.com/blog/?p=18167)
- [Peachpit — HSL / Color / Grayscale panel](https://peachpit.com/articles/article.aspx?p=1190638)
- [Digital Camera World — Lightroom Classic color wheels](https://digitalcameraworld.com/photography/photo-editing/stop-guessing-with-lightroom-classic-color-wheels-and-master-cinematic-style-with-this-color-grading-cheat-sheet)
