# Light Sliders — Research Notes

Context for the **Highlights / Shadows / Whites / Blacks** sliders (phase 2, global) and their edge-aware upgrade (phase 4). Read this before you implement either one.

## Two kinds of tone adjustment

| | Global (phase 2) | Edge-aware, local (phase 4) |
|---|---|---|
| A pixel changes by | its own brightness only: `new = f(Y)` | the brightness of its neighborhood |
| Same input brightness → | same output everywhere in the photo | different output, depending on the area around it |
| Equivalent to | a tone curve | a tone curve on a smooth "base layer", detail added back |
| Halos | never | possible; an edge-aware filter prevents them |
| Texture in the changed range | flattens on strong settings (the curve slope drops) | kept (the detail layer is not changed) |
| Cost | one pass, per pixel | extra passes (filter, pyramid or box filters) |
| Proxy vs export | identical by design | the filter radius must scale with the image size |

### Why global flattens texture

A global curve that lifts shadows makes the curve less steep above the lifted range, and pulling highlights down makes it less steep at the top. Less slope = less local contrast, so bark, hair, fabric and clouds look flat and grey on strong settings.

### How local keeps texture

1. Split the photo: **base** = smooth version (large light / dark areas), **detail** = photo ÷ base (in log space: photo − base).
2. Apply the Highlights / Shadows curve to the **base** only.
3. Add the **detail** back unchanged.

### Why the filter must be edge-aware

A normal blur spreads the base across strong edges (dark building against bright sky). Lifting shadows then lifts the sky edge too → a light glow (**halo**) along the outline. An edge-aware filter stops at strong edges, so the base stays sharp at outlines and the halo does not appear.

## What Lightroom does

| Lightroom control | Kind |
|---|---|
| Light panel: **Highlights, Shadows** (also Clarity, Texture) | Local, edge-aware |
| Light panel: **Whites, Blacks** | Mostly global: move the end points |
| **Tone Curve, parametric** (Highlights, Lights, Darks, Shadows regions) | Global curve |

- Since **Process Version 2012**, Lightroom / Camera Raw use **local Laplacian filters** (Paris, Hasinoff, Kautz, SIGGRAPH 2011; Sylvain Paris is at Adobe) for this local processing.
- Adobe does not publish how each slider maps to the filter. Observed behavior: Highlights works mainly on the top half of the histogram, Shadows on the bottom half; PV2012 keeps more shadow detail than older versions.
- Lightroom's sliders also adapt to the image (the same value gives different results on a dark and a bright photo). We do not copy this at first; fixed curves are easier to predict and to keep in sync between proxy, thumbnail and export.

## Darkroom decisions

- **Phase 2 — global.** Four sliders, −100 … +100, in the Tone section after Contrast. Sidecar group `light`: `{ highlights, shadows, whites, blacks }`, defaults 0. A fast first version, close to Lightroom's parametric curve; good for small and medium settings.
- **Phase 4 — edge-aware.** Replace the Highlights / Shadows weights with a base / detail split. **Keep the slider names and sidecar values.** Old edits still load, but photos with strong Shadows / Highlights will look a little different (more texture) — the same thing happens in Lightroom when a photo moves to a newer process version. If that matters, add a `process` field to the sidecar and keep the global path for old files.
- **Optional later:** keep the global version as a **parametric curve** mode in the Curves section, like Lightroom.

## Implementation notes

### Phase 2 (global), in the `tone` pass

Current `tone` pass (`src/renderer/src/lib/gl/pipeline.ts`): linear light in, luminance `Y`, contrast as a slope around 18 % grey in log2, brightness as a midtone exponent on perceptual luminance, then **all channels scaled by the same factor** so hues do not shift. Add the four sliders in the same style:

- Work on perceptual luminance `e` (as brightness does), after exposure and contrast.
- **Whites / Blacks:** move the white and black end points (a levels-like remap of `e`), with a soft shoulder / toe so nothing clips hard.
- **Highlights / Shadows:** add `amount × weight(e) × shape(e)` where the weights are smooth and overlap (for example smoothstep-based: shadows weight high below ~0.25 and zero above ~0.6, highlights the mirror). Keep the result monotonic (output never goes down when input goes up), or the image gets tone reversals.
- Convert back to linear and scale RGB by `newY / Y` (guard `Y ≈ 0`).
- Add history labels (`describe.ts`), a Reset, and `normalizeParams` defaults for the new group.

### Phase 4 (edge-aware) options for WebGL2

| Method | Notes |
|---|---|
| **Guided filter** (He et al.) | Only box filters (fast with separable passes or summed-area tables), O(1) per pixel in the radius. Good first choice on the GPU. Run on log luminance. |
| **Fast local Laplacian** (Aubry et al. 2014) | Closest to Lightroom. Build a Gaussian / Laplacian pyramid, process ~8–10 sampled intensity levels, interpolate. More passes, more memory; best quality. |
| **Bilateral grid** | Fast edge-aware blur on a 3D grid; good quality, more complex to set up in WebGL2. |

Rules for any method:

- Filter **log luminance**, not RGB; apply the result as one scale factor per pixel (hues stay).
- **Radius as a fraction of the long edge** (for example 1–3 %), not in pixels, so the proxy (2560 px), thumbnails and full-resolution export look the same. Check this with a side-by-side test.
- Test photos for halos: dark building or tree against bright sky, a backlit portrait, a window in a dark room.
- The export renders at full resolution: check GPU memory and time for the pyramid / box passes on a large file (for example 60 MP).

## As built (phase 4)

- **Method:** fast guided filter (He & Sun 2015), self-guided, on log2 luminance. Coefficients on a fixed 512 px grid (`BASE_EDGE`), box radius 3 % of the long edge (`BASE_RADIUS`), eps 0.4 (`BASE_EPS`); the `tone` pass rebuilds the base at full size as `a × log2(pixel) + b`. Code: `baseLayer()` and the `tone` pass in `src/renderer/src/lib/gl/pipeline.ts`.
- **Curve on the base:** the same Highlights / Shadows bump curve as phase 2, applied to the base's perceptual value; the pixel gets the ratio as one gain. In flat areas this is exactly the phase 2 result, so photos with mild settings look the same; textured midtones keep more detail.
- **Old sidecars:** no `process` field was added. Photos with strong Shadows / Highlights now show more texture (as with a new Lightroom process version).
- **Eps 0.16 vs 0.4:** 0.16 kept only a little more detail than the global curve (too much texture counted as edges); 0.4 keeps 15–25 % more midtone detail and still gives no visible halo (0.4 / 255 next to a dark tower).

## Sources

- [UCL impact case study — Adobe adopted local Laplacian filtering in Lightroom / Camera Raw 2012](https://www.ucl.ac.uk/impact/case-studies/2014/dec/new-photo-and-special-effects-processing-photographers)
- [REF impact case study (same work)](https://impact.ref.ac.uk/casestudies/CaseStudy.aspx?Id=29898)
- [Paris, Hasinoff, Kautz — Local Laplacian Filters (SIGGRAPH 2011)](https://people.csail.mit.edu/sparis/publi/2011/siggraph)
- [Paper PDF](https://people.csail.mit.edu/hasinoff/pubs/ParisEtAl11-lapfilters.pdf)
- [Paris et al. — Local Laplacian Filters, CACM 2015](https://people.csail.mit.edu/sparis/publi/2015/cacm/Paris_15_Local_Laplacian_Filters.pdf)
- [Russell Cottrell — Process 2012](https://www.russellcottrell.com/photo/BTDZS/process2012.htm)
- [darktable manual — local contrast (local Laplacian mode)](https://docs.darktable.org/usermanual/5.6/en/module-reference/processing-modules/local-contrast/)
