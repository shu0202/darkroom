# Darkroom — Development Phases

Personal photo browser and editor. Targets: macOS (main) and Windows. Not for commercial use.

## Architecture

| Part | Responsibility |
|---|---|
| Main process (`src/main`) | File access, folder dialogs, app menu, `photo://` protocol, thumbnails, RAW decode, export |
| Preload (`src/preload`) | The `window.api` bridge between main and renderer |
| Renderer (`src/renderer`) | React UI and the GPU edit pipeline (WebGL2 / WebGPU) |
| Shared (`src/shared`) | Types that all parts use |

Rules:

- **Non-destructive edits.** Never change the original file. Keep edit parameters in a JSON sidecar in a hidden folder next to the photo (for example `.darkroom/IMG_001.CR3.edit.json`).
- **Two resolutions.** Edit on a proxy at screen size. Render at full resolution only for export.
- **Folder access.** The renderer can only read files below folders that the user opened.

---

## Phase 1 — Browser and preview ✅

- [x] Electron + electron-vite + React + TypeScript project
- [x] Open a folder, go into subfolders, breadcrumb path
- [x] Restore the last folder on start
- [x] Thumbnail grid with size slider and disk cache
- [x] Viewer with ← → navigation and EXIF panel
- [x] Viewer zoom and pan like Preview: pinch or ⌘+ / ⌘− / ⌘0 / ⌘9, drag or scroll to pan, double-click for actual size
- [x] Drag photos onto a folder tile or breadcrumb to move them (⌘/Shift-click to select more, Undo after each move)
- [x] JPEG, PNG, WebP, AVIF, GIF, BMP (Chromium decodes)
- [x] TIFF (converted to JPEG preview with `sharp`)
- [x] RAW preview from the embedded JPEG
- [x] Native File menu: Open Folder… (⌘O), Open Recent, Clear Recently Opened, Close Folder
- [x] Folder labels (right-click a folder tile, or **+ Label** in the toolbar), saved in `labels.json` in the user-data folder
- [x] Film canister tiles: a folder with a film stock label (for example `Portra 400`) shows a square with that stock's box design, and the canister on hover
- [x] Node version check before `dev` / `build`; Electron binary downloads on `npm install`

Open items:

- [ ] HEIC preview (macOS: `sips`; Windows: `libheif` WASM)
- [ ] Virtualized grid for folders with thousands of photos
- [ ] Watch the folder for changes (`chokidar`)

## Phase 2 — Global edits and presets

Estimate: 1–2 weeks.

- [x] Edit view: photo canvas plus an adjustments panel (**Edit** button or **E** in the viewer, Esc to go back)
- [x] GPU pipeline (`src/renderer/src/lib/gl`): WebGL2, sRGB source decoded to linear light, RGBA16F passes `develop → tone → color → output`
- [x] Screen-sized proxy (`photo://proxy/`, 2560 px long edge, served with CORS for WebGL)
- [x] Sidecar JSON (`.darkroom/<photo>.edit.json`, `version` field): autosave, atomic write, removed when all edits are reset
- [x] Undo / redo (Edit menu, ⌘Z / ⇧⌘Z, buttons), reset per slider (double-click), per group and all
- [x] Adjustments: exposure, brightness, contrast, white balance (temperature / tint, Bradford adaptation), saturation, vibrance
- [x] Color balance (shadows / midtones / highlights: hue + amount) — now Color Grading with wheels, see below
- [x] Tone curves: RGB master + red / green / blue, monotone cubic spline, 1024-entry GPU lookup table (`curves` pass after `tone`)
- [x] R / G / B histogram behind the curve editor (input of the curves pass, counted on the GPU, updates 120 ms after the last change)
- [x] Before / after compare (hold **\\** or the **Before** button)
- [x] Edited badge in the grid; sidecars move together with their photos
- [x] Thumbnails and the viewer show the edited result: a hidden render-worker window runs the same GPU pipeline; results are cached by a hash of the edits (`src/main/edited.ts`, `src/main/renderWorker.ts`)
- [x] Crop (free / original / 1:1 / 5:4 / 4:3 / 3:2 / 16:9, portrait swap), rotate 90°, straighten ±45°, Vertical / Horizontal perspective (keystone, like Apple Photos; 3D tilt of the photo plane, ±25° at ±100) — one warp matrix in the output pass with auto-zoom, so no empty corners show, flip — **C** opens the crop tool
- [x] Export (**⌘E** in the viewer or editor): full-resolution GPU render, JPEG, PNG, 16-bit PNG, 16-bit TIFF or PDF (one page, JPEG inside, sRGB profile, page size at 300 ppi; `src/main/pdf.ts`) with an sRGB profile, optional long-edge size, to `Exports/` next to the photo or a chosen folder; never overwrites
  - [x] Export templates (**Template** in the export dialog): Instagram portrait 1080 × 1350 (4:5) and Instagram landscape 1080 × 566 (1.91:1). The whole photo is scaled to fit, centred and never cropped; the space around it is pure white. A preview in the dialog shows the result (in the editor it uses the live canvas, so unsaved edits show too). A template replaces the long-edge size (`EXPORT_TEMPLATES` in `src/shared/types.ts`)
- [x] Tool rail at the right edge, like Lightroom's tool strip: **Edit** (E), **Crop & Rotate** (C), **History** (⇧V); a dot shows the tools that have changes
- [x] **Light: Highlights, Shadows, Whites, Blacks** (high priority) — read [light-sliders.md](light-sliders.md) first (global vs edge-aware, what Lightroom does, implementation notes)
  - [x] Four sliders, −100 … +100, in the Light section after Contrast
  - [x] Global for now: smooth luminance weights per range (no blur), in the `tone` pass after exposure / contrast; Whites / Blacks move the end points, Highlights / Shadows bend the upper / lower range
  - [x] Scale all channels by the same factor, so hues do not shift (as contrast does now); tested monotonic with all four at ±100
  - [x] Phase 4 made Highlights / Shadows edge-aware (see phase 4); the sliders and sidecar values stayed the same
- [x] **Color mixer (HSL)** (high priority)
  - [x] 8 color ranges: red, orange, yellow, green, aqua, blue, purple, magenta
  - [x] Hue, Saturation and Luminance per range, −100 … +100 (now shown as color circles, see below)
  - [x] GPU: smooth hue weights (overlapping ranges, no hard edges), in the `color` pass; low-saturation pixels get less change, so greys stay grey
- [x] **Grain and vignette** (high priority)
  - [x] Grain: Amount, Size, Roughness; luminance-weighted (strongest in midtones), fixed seed per photo, so the grain does not change between renders
  - [x] Grain scales with the output size, so a proxy, a thumbnail and a full-resolution export look the same
  - [x] Vignette: Amount (−100 … +100), Midpoint, Feather, Roundness; follows the crop (post-crop vignette), applied in linear light
  - [x] New Effects section in the Edit tool. Grain and vignette run in the `output` pass (not a new pass): the vignette must follow the crop, and the grain must be in output pixels; both need the output coordinates that only that pass has
- [x] Sidecar: new groups `light`, `colorMixer`, `effects` (old sidecars load with defaults); history labels and Reset for each group
- [x] **Less wordy color UI, like Lightroom** — see [color-ux.md](color-ux.md)
  - [x] Color Mixer: a row of 8 color circles (dot = changed, double-click = reset) + 3 sliders (Hue, Saturation, Luminance) for the selected color, in place of the H / S / L tabs and 8 sliders; no sidecar or shader change (`ColorMixer.tsx`)
  - [x] Color Grading: color wheels (handle angle = hue, distance = amount; outer ring = hue only), view switcher 3-Way / Shadows / Midtones / Highlights / Global; Shift / ⌘ / ⌥ modifiers, double-click reset, arrow keys; Hue / Saturation number sliders under a disclosure in the single views (`ColorGrading.tsx`)
  - [x] Color Grading values: Luminance per wheel, Global wheel, Blending (50), Balance (0); old sidecars load with defaults. Shader: Balance = exponent on luminance, Blending < 50 narrows the range weights, > 50 mixes them toward 1; at 50 / 0 the weights are the same as before
  - [x] **Point Color** (a second Color Mixer tab, like Lightroom): eyedropper picks up to 8 exact colors in the photo (it reads the image as it enters the `color` pass, mapped through crop / rotation); per color Hue / Saturation / Luminance shift and Range; soft weights by distance in hue, saturation and lightness (greys match by saturation and lightness only); sidecar group `pointColor`
  - [x] **⌥-drag range preview**: hold ⌥ while you press or drag a Mixer or Point Color slider → the photo turns grey except the pixels that color affects (shader flag in the `color` pass, same weights as the edit)
  - [x] **Targeted adjustment** (target button in the Mixer, with Hue / Saturation / Luminance): drag up / down on the photo; the one or two mixer ranges of the color under the pointer change by their weights, and that color's circle gets selected; Esc turns it off
- [x] Edit view UI
  - [x] Zoom and pan the photo in the editor, like the viewer (⌘+ / ⌘− / ⌘0 / ⌘9, drag, scroll)
  - [x] Collapsible sections and sub-groups; the open / closed state is kept per viewer (`localStorage`)
  - [x] History panel (⇧V): every step by name, click to go back to any step, the original photo, snapshots for this session; the panel can float over the editor
  - [x] Editor bar: Back, Undo and Redo are frameless arrow icons; Before, Export… and Reset all are text buttons
  - [x] Hover tooltips for every icon (shared `tooltip.ts`, 0.35 s, shows the shortcut, e.g. `Undo (⌘Z)`); `data-no-tip` turns it off (color grading wheels)
- [x] Thumbnail cache moved to `PhotoCache/` in the user-data folder (`cache/` was the same folder as Chromium's `Cache/` on case-insensitive disks)
- [x] Copy EXIF into exports (**Include camera data** in the export dialog, on by default): make, model, lens, artist, copyright, date taken, shutter, aperture, ISO, focal length, exposure bias; Software = Darkroom; orientation normal; location (GPS) never copied. JPEG via sharp; 16-bit TIFF via `addTiffMeta` (libvips writes no EXIF into TIFF), which appends a new IFD0 + EXIF IFD and leaves the pixels untouched (`src/main/photoMeta.ts`)
- [x] Viewer preview of edited photos at full resolution (render worker, from the full-size source, cached by the edit hash); thumbnails keep the faster 2560 px render
- [x] Edit tab grouped like Lightroom's Edit panel: **Light** (+ Curve), **Color** (+ Color Mixer, Color Grading), **Effects**; Straighten / Vertical / Horizontal stay in the Crop tool only; Detail (sharpening, noise reduction) and Optics (lens profile) come with their tools
- [x] **Presets** (`src/shared/presets.ts`, `src/main/presets.ts`, `PresetPanel.tsx`)
  - [x] **Presets** tool in the editor's tool rail (**⇧P**)
  - [x] Save a preset from selected groups: **Create Preset…**, a name, and a checkbox per group (White Balance; Exposure, Contrast, Brightness; Highlights, Shadows, Whites, Blacks; Curve; Vibrance & Saturation; Color Mixer; Point Color; Color Grading; Grain & Vignette; Crop & Rotate). The groups this photo changes are checked at the start, except Crop & Rotate; a dot marks the changed groups. A preset with the same name is replaced
  - [x] Apply a preset: click it. It replaces its groups in the photo's edits, keeps every other group, and is one undo step ("Preset: <name>")
  - [x] Preview on hover: the photo shows the preset while the pointer is on its name, and goes back when the pointer leaves
  - [x] Preset thumbnails (like Lightroom desktop): a small preview of the current photo with each preset, drawn by a second, small GPU pipeline from a 240 px copy of the source (`lib/presetThumbs.ts`), so the editor's canvas is not touched. They follow the photo's edits after a short pause. **Thumbnails** (three per row) or **List** (small thumbnail and name); the choice is remembered
  - [x] **Amount** slider for the preset applied last, 0–200 (like Lightroom): 0 = the photo without the preset, 100 = the preset as saved, 200 = twice its change. Numbers move from the photo's value toward the preset's; curves are blended along their shape; color wheel hues take the short way round; crop and rotation are not blended. Values are clamped to their ranges. The slider goes away when anything else changes (another slider, Undo, another preset) (`applyPresetAmount` in `lib/presets.ts`)
  - [x] Rename (double-click or ✎) and delete (×) a preset
  - [x] Batch apply in the grid: ⌘-click or Shift-click photos, then **Apply Preset…** in the bar at the bottom. The notice has **Undo**, which writes back each photo's edits from before
  - [x] Presets folder: one JSON file per preset in `<userData>/Presets` (macOS: `~/Library/Application Support/Darkroom/Presets`). **Import…** copies preset files in (a taken name gets a number); **Show Folder** opens it. Files added by hand show up the next time the panel opens; files that are not presets are skipped
  - [x] `version` field in each preset for later migration; values are clamped like a sidecar's when read
  - [x] Amount for batch apply in the grid: an **Amount** slider (0–200) in the selection bar, the same blend as the editor (`applyPresetAmount`, now in `src/shared/presets.ts` so the main process uses it too); the notice says the amount, and Undo restores each photo
  - Moved to phase 4: Lightroom `.xmp` preset import, with preset groups, favorites and search

Example preset file (each group is stored whole, in the same shape as the sidecar):

```json
{
  "name": "Bright Pop",
  "version": 1,
  "app": "darkroom",
  "groups": ["tone", "color"],
  "params": {
    "tone": { "exposure": 1, "contrast": 0, "brightness": 0 },
    "color": { "saturation": 40, "vibrance": 0 }
  }
}
```

Crop, masks and spot edits are specific to one photo, so presets do not include them by default.

## Phase 3 — Full RAW decode and LUTs

Estimate: about 1 week.

- [x] Decode RAW files with LibRaw: [`lightdrift-libraw`](https://www.npmjs.com/package/lightdrift-libraw) 1.0.1 (native Node-API addon, LibRaw 0.22.2, prebuilt for macOS arm64/x64 and Windows x64; unpacked from the asar). `src/main/raw.ts` decodes to 16-bit linear RGB (sRGB primaries, camera white balance, no auto-brightening) and serves it as `photo://raw/?p=…&size=proxy|full` (header `DRL1`, width, height, base exposure, then the pixels)
  - [x] Editor proxy: LibRaw half size (no demosaic, 2 × 2 binning), resized to 2560 px in 16 bits: 0.2–0.7 s. Full size for export and the full-size viewer preview: 0.6–1.1 s (Fujifilm X-Trans: about 10 s, its demosaic is slow)
  - [x] Decodes are too big for the disk cache (24 MP ≈ 150 MB), so the last 4 proxies and the last full decode stay in memory; edited results are cached as JPEG as before
  - [x] GPU: 16-bit normalized texture (`EXT_texture_norm16`), half floats when the GPU has no norm16; rows are uploaded bottom-up (16-bit uploads may not use `UNPACK_FLIP_Y`)
  - [x] Base exposure: the mean of the linear decode is matched to the camera's embedded JPEG (0.4–1.5 EV on the test files), so a RAW opens about as bright as the camera showed it; a soft highlight shoulder (knee at 0.8) rolls highlights into white
  - [x] Tested with Canon CR3 (EOS R6), Nikon NEF (D750), Sony ARW (A7 III), Fujifilm RAF (X-T3) and Apple DNG (iPhone 12 Pro) from raw.pixls.us
- [x] White balance in camera space (`src/shared/rawColor.ts`): the decode stays in camera RGB; Temperature / Tint move the as-shot light source (as-shot multipliers → CCT and Δuv on the Planckian locus → ±100 mired / ±0.025 Δuv → new multipliers), with the same slider scale as other photos. 0 / 0 is exactly as shot
  - [x] Editor and proxy renders: one GPU matrix, camera → sRGB × (new / as-shot multipliers), so the sliders stay live
  - [x] Export and the full-size viewer preview: the full decode gets the photo's multipliers as LibRaw `user_mul`, so the white balance is applied before demosaicing; the GPU ratio is then 1. Editor and export agree within about 3 % (tested on all 5 samples)
- [x] Camera color profiles and a base tone curve: a **Profile** section at the top of the Edit panel (as in Lightroom). RAW files get **Camera: Color / Neutral / Linear**: LibRaw's color matrix for that camera (`rgb_cam`), the highlight shoulder, and a base tone curve on luminance (mid grey fixed, so the base exposure still matches the camera's brightness; Color adds 8 % saturation). Linear has no shoulder and no curve. New `profile` group in the sidecar and in presets ("Profile & LUT")
- [x] Camera profiles (DCP) from Adobe software installed on this computer (`src/shared/dcp.ts`, `src/main/cameraProfiles.ts`, `lib/gl/dcpColor.ts`): **Camera** menu groups **Darkroom** (Color / Neutral / Linear), **Adobe** (Adobe Standard), **Camera Matching** (Camera Standard, Portrait, Monochrome, …) and **Custom**
  - [x] Read where Adobe installed them, never copied or shipped: Lightroom Classic's app folder, `/Library/Application Support/Adobe/CameraRaw/CameraProfiles` (Camera Raw, free Adobe DNG Converter), and the user's own folder `~/Library/Application Support/Adobe/CameraRaw/CameraProfiles` (Windows: ProgramData / AppData). With Lightroom: 1,009 Adobe Standard profiles and Camera Matching for 335 cameras
  - [x] Parser for the DNG specification 1.6 tags (`IIRC` files): ColorMatrix / ForwardMatrix 1 and 2 with their calibration lights, ProfileHueSatMap 1 and 2, ProfileLookTable (with the sRGB value encoding), ProfileToneCurve, BaselineExposureOffset. A profile is matched to the photo by LibRaw's "Make Model" and the profile's UniqueCameraModel
  - [x] Rendering: the white point from the photo's white balance (same multipliers as the export decode) through the profile's color matrices (iterated, interpolated in 1 / T between the two lights) → forward matrix → linear ProPhoto → HueSat map and Look table (3D textures, hue wraps) → Adobe's RGB tone method with the profile's curve → sRGB. A neutral stays exactly neutral (tested). Profiles without a tone curve (Adobe Standard) get Darkroom's Color curve, as Adobe adds its own default curve
  - [x] Exposure: profiles with their own tone curve get their base exposure matched again to the camera's JPEG (bisection on about 4,000 pixels; −0.2 … +0.5 EV on the samples)
  - [x] Stored as `dcp:<profile name>`, so a preset picks the same profile for another camera; a camera without it shows Darkroom's Color
  - [x] README: where profiles come from, and the DNG license notice
  - Not possible now: Adobe Color / Vivid / … , Fujifilm film simulations, Creative and Adaptive profiles; see **Future** at the end of phase 6
- [x] Keep the embedded JPEG for the grid and the first preview; decode the full RAW in the edit view: the grid, the viewer (unedited photos) and the editor's first frame use the embedded JPEG; the editor changes to the RAW decode when it is ready ("Decoding RAW…" in the editor bar). Edited thumbnails, edited previews and exports use the RAW decode
- [x] `.cube` 3D LUT import (`src/shared/cube.ts`, `src/main/luts.ts`): **LUT** in the Profile section with **Import .cube…** and **Show LUT Folder**; LUTs are copied into `<userData>/LUTs` (never overwritten; files added by hand show up too; 1D LUTs and broken files are rejected with the reason). New `look` pass after `color`: sRGB-encode, 3D texture lookup (trilinear, `DOMAIN_MIN/MAX`), decode, mixed by **Amount** 0–200. Works for every photo, not only RAW. Exports, edited previews and thumbnails load the LUT first (the render worker)

## Phase 4 — Local and film tools

Estimate: 3–6 weeks.

- [x] Shadows / highlights with an edge-aware filter (upgrades the global phase 2 sliders; see [light-sliders.md](light-sliders.md))
  - [x] Fast guided filter (He & Sun 2015), self-guided, on log2 luminance: computed on a fixed 512 px grid (`BASE_EDGE`) with box filters (radius 3 % of the long edge, edge threshold eps 0.4 in log2² units), then rebuilt at full size in the `tone` pass as a × log2(pixel) + b, so edges stay sharp (`baseLayer()` in `pipeline.ts`)
  - [x] The Highlights / Shadows curve changes the base only; the pixel gets the same change as one gain (detail kept, hues kept). Contrast, Brightness, Whites and Blacks stay global. The passes run only when Highlights or Shadows is not 0
  - [x] Tested: flat areas give exactly the old global result; no halo next to a dark tower against a bright sky (0.4 / 255); on a real photo the midtones keep 15–25 % more detail than the global curve (Shadows +100: almost the original detail); editor ↔ full-size export differ no more than without it; 120 fps while dragging; a 24 MP export takes as long as before
- [x] **Film negative conversion** (like Negative Lab Pro): the **Develop** tool (**D**), first in the tool rail (`src/shared/negative.ts`, `NegativePanel.tsx`, `RollSheet.tsx`, `src/main/roll.ts`)
  - [x] Film type: color negative, B&W negative, slide (positive)
  - [x] Film base: eyedropper button (with a loupe, 9 × 9 px average, warns when the area is not even) or **Auto**: the most common colour among the brightest film pixels in the outer 12 % of the scan; plain light through holes (near the light level in every channel, about neutral) and black are left out
  - [x] Inversion in log space per channel (density above the base), auto black / white points per channel (Black clip / White clip, 0–2 %), then back to linear light over a print-like scene range (1.2–2.2 log10); pixels thinner than the base (half-lit hole edges) do not count
  - [x] **Ignore border** (0–25 % per side) leaves the rebate and sprocket holes out of the levels; a dashed line on the photo shows the measured area (the band outside it is darkened a little; it follows crop and rotation; `BorderOverlay.tsx`)
  - [x] Tone profiles: Neutral, Frontier-like, Noritsu-like, Linear (per-channel curve in gamma 2.2 space + saturation); thumbnails drawn on the CPU from the scan
  - [x] Color after inversion: Temperature / Tint (the White Balance values), Shadow color and Highlight color (cool ↔ warm crossover)
  - [x] Roll sync: **This frame / Whole roll** in the panel; the roll sheet reads every frame of the folder, marks frames whose film base has another colour (> 5 %, brightness divided out), levels from the reference or the median of the synced frames, and **Sync** writes the settings into each frame's sidecar plus `.darkroom/darkroom-roll.json` in the folder
  - [x] Film stock label picks the starting film type and profile (Tri-X / HP5 / Double-X → B&W; Portra / Ektar → Frontier-like; CineStill / Vision3 / Eterna Vivid / Reala 500D → Neutral; other → Noritsu-like)
  - [x] First pass of the pipeline (`negative`); when it converts, the develop pass skips the camera matrix, profile and base exposure, and a full-size RAW decode keeps the as-shot white balance
  - [x] Sidecar group `negative`; **Negative** button in the editor bar shows the plain scan
  - Tested on RAW camera scans (Canon CR3: Kodak Gold 200 × 2 from one roll, Ilford HP5) and JPEG strip scans
  - Not done yet: Split (negative | positive) view, filmstrip of the roll in the editor
- [x] **Basic denoise** (classic, no AI): **Detail** section in the Edit panel, after Effects, like Lightroom's Detail panel. The AI denoise stays in phase 6
  - [x] Sliders as in Lightroom: **Luminance**, **Detail** (50), **Contrast** (0); **Color**, **Detail** (50), **Smoothness** (50); all 0–100. Each Detail / Contrast / Smoothness is greyed out while its main slider is 0. Lightroom sets Color to 25 for RAW files; here it is 0, so old edits do not change.
  - [x] New `denoise` pass between `develop` and `tone` (linear light, white balance applied; before contrast, curves and the LUT; grain is added after it). The passes run only when Luminance or Color is above 0, and only with float targets (else the photo stays as it is)
  - [x] Method: edge-avoiding à-trous wavelets (Hanika et al. 2011), 5 levels, soft threshold per level, in a noise-stabilized opponent space: √ of linear RGB, then an orthonormal Y / C1 / C2 split. One wavelet stack does luma and chroma, each with its own thresholds. The edge stop uses luma differences; Color Detail adds chroma differences, so colors do not bleed across edges. Chosen in place of the planned guided filter for chroma: one set of passes, and Smoothness maps to the coarse levels. Code: `denoiseLayer()` in `pipeline.ts`
  - [x] Thresholds follow the photo's own noise: sigma of Y, C1, C2 measured on a 320 px centre patch (median absolute Haar HH / 0.6745, `measureNoise()`), kept until something before the pass changes. So the proxy, thumbnails and full-size export each get thresholds for their own noise (in place of a fixed proxy-to-full-size ratio). Luminance 100 = 3 σ, Color 100 = 4 σ; Detail lowers the two fine levels, Contrast the luma coarse levels, Smoothness raises the chroma coarse levels
  - [x] Memory: three extra full-size RGBA16F textures (the denoise pass's own target is the fourth), made the first time the passes run
  - [x] Sidecar and preset group `detail`: `{ luminance, luminanceDetail, luminanceContrast, color, colorDetail, smoothness }`; defaults give the same output, so no `RENDER_VERSION` increase
  - [x] Tested on a synthetic noisy image (luma σ 10.7, chroma σ 8.5 in 8-bit): Luminance 50 → 2.0, 100 → 0.5; Color 50 → 0.8; a sharp edge stays sharp; a clean image does not change at all (largest difference 0); Color Detail 0 gives clear color bleed, 50 a little. 15 ms per render at 2560 × 1707 (8 ms without)
  - [x] **Auto** button in the Noise Reduction head: measures the noise on a 512 px full-size square from the middle of the photo (`photo://patch/`: RAW = the full-size decode, cropped in `centrePatch()`; other photos = an upright PNG crop, `getCentrePatch()`), through the passes before denoise with the photo's edits (`EditPipeline.noiseSigma()`), then sets Luminance and Color (`autoDenoise()`); one undo step, "Auto Noise Reduction". The proxy is not used: its downscale averages most of the noise away. A RAW file needs its full-size decode (a few seconds; about 10 s for X-Trans), and the button shows "Measuring…" until then
  - [x] Mapping, in 8-bit steps of noise near mid grey (σ per step measured on synthetic noise: luma 0.007, chroma 0.0039 √ units, the same at grey levels 60, 128 and 200): clean photos (below 1.5 luma / 0.8 chroma steps) get 0; Luminance 60 at 12 steps; Color about 15 + 6 per step; both stop at 70, rounded to 5. Synthetic tests: 4 / 2 steps → 15 / 25; 10 / 6 → 50 / 45; 20 / 12 → 70 / 70
  - Not done yet: test on real high-ISO RAW (CR3, RAF) and JPEG photos, also Auto's RAW patch path; texture (hair, foliage) at medium values; export time and GPU memory at full size (phase 5)
- [x] **Masks** (like Lightroom's Masking panel): the **Masks** tool in the rail (**⇧W**) (`src/shared/masks.ts`, `MasksPanel.tsx`, `MaskOverlay.tsx`, `lib/gl/brush.ts`)
  - [x] Components: **Linear gradient** (drag on the photo: full effect at the start, none at the end; three lines, end handles and a centre pin to move), **Radial gradient** (drag an ellipse; Shift = circle; handles for each axis (Shift keeps the shape), a rotate handle, a centre pin; Feather slider) and **Brush** (Size, Feather, Flow; Alt = erase; [ / ] change the size; a cursor ring shows size and feather)
  - [x] **New mask** (Brush / Linear / Radial), then **Add** / **Subtract** more components; each component can be **inverted**; components combine in order (add = the larger value, subtract = cut out). Up to 16 masks, 8 components each (4 brushes)
  - [x] Mask list: show / hide (eye), rename (double-click), delete; a **pin** on the photo for each mask selects it; **Show Overlay** (**O**) tints the selected mask red
  - [x] Each mask has its own adjustments: **Amount** (0–200 %, scales them all), Temperature, Tint, Exposure, Contrast, Highlights, Shadows, Whites, Blacks, Saturation (the global formulas, per pixel)
  - [x] Pipeline: one pass per mask on the linear image before the tone pass, so the global tone, curves, color and LUT still apply on top. Gradients are computed in the shader (sharp at every size); brushes are drawn as soft dabs on a 1024 px canvas per component (the same for proxy, thumbnails and export; while a stroke is drawn only that stroke is drawn again)
  - [x] Coordinates are fractions of the source photo (before crop and rotation), so a mask stays on the subject; `sourceToOutput()` (the inverse of `outputToSource()`, exact) draws the handles after crop, straighten, perspective and rotation
  - [x] Sidecar group `masks`; also a preset group (not checked at the start, like Crop & Rotate; the preset Amount does not blend mask shapes); every drag or click is one undo step with its name ("Linear Gradient", "Brush", "Mask Exposure", …)
  - [x] Tested on a grey photo with real mouse drags: linear +1 EV fades smoothly to none; radial −1 EV inside, inverted outside; a brush stroke changes only under it, Alt erases a gap; a subtracted radial cuts a hole; the overlay is red only in the mask; after a quarter turn the brush stroke moves with the photo; export = editor (mean difference 0.02 / 255)
  - [ ] Later: Presence sliders in masks (Texture, Clarity, Dehaze; with the Camera Raw tools at the end), a mask Curve, Color tint, Noise / Sharpness; Brush Density, Auto Mask (edges) and Brush A / B; Range masks (luminance / color); intersect; overlay colour choice; AI masks (Subject: done; Sky) are in phase 6
- [x] **Lightroom / Camera Raw preset import** (`.xmp` and Lightroom Classic's `.lrtemplate`; approximate mapping): **Import…** in the Presets panel takes files or folders (macOS; Windows: files), together with Darkroom `.json` presets (`src/shared/lightroom.ts`, `xml.ts`, `lua.ts`; `importPresets()` in `src/main/presets.ts`)
  - [x] Own small readers, no new dependency: an XMP (XML) reader and a Lua table reader for `.lrtemplate` (literals only, no code runs)
  - [x] Copied as they are (same names and ranges): Exposure, Contrast, Highlights, Shadows, Whites, Blacks, Vibrance, Saturation, Color Mixer (HSL), Color Grading (and the old Split Toning), point curves (RGB, Red, Green, Blue), Grain, post-crop Vignette, Noise Reduction, relative White Balance (JPEG presets), Monochrome (as Saturation −100)
  - [x] Approximate: the parametric curve (4 points, under the point curve); profiles (Adobe Color → Color, Adobe Neutral → Neutral, Adobe Standard and Camera … → the DCP of that name); linear and radial gradient masks with their local Exposure, Contrast, Highlights, Shadows, Whites, Blacks, Saturation, Temperature, Tint (the local units and the radial inside / outside flag are read from sample files, not from a spec: check them with a real preset)
  - [x] Left out and listed after the import with the number of presets that used them: Texture, Clarity, Dehaze, Sharpening, Calibration, lens corrections, Transform, kelvin white balance, B&W mix, creative profiles, brush / AI / range masks, crop. Lightroom's RAW default Color noise 25 is not taken as a preset setting
  - [x] Not imported, with the reason: profiles (`PresetType="Look"`: Adobe's encoded look tables are not read), files with no Camera Raw settings; an import never replaces a preset (a taken name in the same group gets a number)
  - [x] Tested with sample `.xmp` (attributes, Alt / Seq values, Look, curves, gradient and radial masks) and `.lrtemplate` files, a folder pack, a profile and a broken file; the imported masks render in the editor
  - Not tested yet: real commercial preset packs, and presets saved by Lightroom 11+ with the new mask format (`MaskGroupBasedCorrections`)
  - [x] **Preset groups, favorites and search**: an imported pack keeps its group (the file's group, else its folder's name); the panel lists **Favorites**, then each group, then **User Presets**; groups open and close (remembered); a search box filters by name or group; ☆ marks a favorite; ✎ renames a preset and changes its group; double-click a group to rename it; the save form has a Group field; the grid's Apply Preset menu has the same groups
  - [x] Thumbnails are drawn only for presets in open groups, six per frame, so large packs stay fast

## Map view (like Lightroom Classic's Map module)

Separate from the phases above; can be done between them. Design mock-up: a Design canvas on claude.ai (not in the repo).

- [x] **Step 1 — read-only map** (`src/main/geo.ts`, `src/main/tiles.ts`, `MapView.tsx`)
  - [x] **Library | Map** switch at the left of the toolbar; the choice is remembered (`localStorage`)
  - [x] Toolbar: a deep path shows `… / parent / current` (at most 3 items); **…** opens a menu of the hidden parent folders, which also take dropped photos. Folder labels show the first label and a **+N** chip (hover: all labels; click: the label editor). The thumbnail size slider stays at the right; in the Map view it sets the filmstrip height
  - [x] GPS from EXIF with `exifr` (latitude, longitude, DateTimeOriginal); 0, 0 is ignored. Results are cached in `<userData>/gps-index.json` by path, size and time, so only new or changed files are read again
  - [x] Tiles: OpenStreetMap through a `tile://osm/z/x/y.png` protocol in the main process (the page's CSP only adds `tile:`), with a `User-Agent` that names the app, 2 connections at a time and a disk cache in `<userData>/TileCache` (now by the server's cache headers, see Step 4; an old tile is used when the network is off). Shown dark with a CSS filter
  - [x] Leaflet 1.9 + `leaflet.markercluster`: one pin per photo (its thumbnail), clusters with a count. Click a cluster or a pin: a popup with thumbnails, the time range, the coordinates (one photo), **Open** (the viewer, through these photos) and **Zoom In**
  - [x] **Include subfolders** (on by default, remembered); the map fits all pins when it opens; zoom and **Show all photos** buttons
  - [x] Filmstrip under the map: **In view** (photos in the visible area), **All**, **No location**; click = show on the map, double-click = open
  - [x] CR3 / RAF: `exifr` cannot read either (it fails on the container), and LibRaw's Node module gives no GPS. `src/main/rawMeta.ts` reads them where they keep EXIF: a RAF's header points at the camera's JPEG (exifr reads its EXIF); a CR3's Canon `uuid` box in `moov` holds CMT2 (EXIF IFD: DateTimeOriginal, OffsetTimeOriginal) and CMT4 (GPS IFD), read with a small TIFF IFD reader. Tested on the RAF (X-T3) and CR3 (EOS R6) samples (both without GPS: dates and the R6's time zone read); the GPS decoder was tested on a GPS IFD with known coordinates. The viewer's Taken date for these files comes from the same code. GPS index version 3
- [x] **Step 2 — geotag by hand**
  - [x] Select photos in the filmstrip (⌘-click, Shift-click; Esc clears) and drag them onto the map: they get the location under the pointer. The **No location** tab lists the photos to do
  - [x] Drag a pin to move the photo's location (one photo; zoom in until a cluster splits)
  - [x] Remove: right-click a pin or a cluster (**Remove Location**), **Remove** in the popup, or **Remove Location** for the selection in the filmstrip
  - [x] Each change shows a notice with **Undo**, which puts back what each photo had before
  - [x] Stored in the sidecar as `location` next to `params` (not an edit: presets, history, the Edited badge and the render cache do not see it): `{ lat, lon }` overrides the EXIF GPS, `null` hides it, no field = EXIF. A sidecar with only a location leaves out `params`; it moves with the photo like any sidecar. Saving edits keeps the location; the photo file never changes
- [x] **Step 3 — GPX tracklogs** (`lib/gpx.ts`, `TracklogPanel.tsx`)
  - [x] **Tracklog** button (route icon) under the zoom buttons opens a panel at the left. **Load Tracklog…** picks one or more `.gpx` files (50 MB at most each); the main process reads only the files picked in the dialog, the page parses them (`DOMParser`, no new dependency): `trkpt` per `trkseg`, else timed `rtept`; points without a time are skipped. Tracks stay while the Map view is open, also across folders; they are not saved
  - [x] Tracks are drawn as orange lines, one per segment (no line across a gap), with a hollow dot at the start and a full dot at the end; click a file in the panel to show its track
  - [x] Camera clock: GPX times are UTC, the camera's clock has no time zone. The GPS index now keeps each photo's camera time as shown (`wallTime`) and `OffsetTimeOriginal` when the camera wrote it (`tzOffset`; index version 2, so every file is read once again). The offset field takes `+1`, `+1:30`, `−5:30`; − / + and ↑ ↓ change it by 15 minutes. The first track sets a starting offset: the time zone most photos wrote, else the 15-minute step that puts the most photos on the tracks (ties: closest to this computer's time zone). **Guess** does that again
  - [x] **Max distance in time** (1, 5, 15 or 60 minutes, default 5): a photo farther than that from the nearest track point gets no location. Between two points of one segment the place is interpolated by time
  - [x] Live preview: orange rings where each photo would go, updated as the offset or the limit changes. A summary says how many photos get a location, how many already have one (kept unless **Replace locations the photos already have** is on), how many are too far and how many have no capture time
  - [x] **Auto-tag** works on the filmstrip selection, else on every photo here; one notice with **Undo**, like dragging photos onto the map
- [x] **Step 4 — saved locations, search, export**
  - [x] Place search bar at the top of the map (`src/main/places.ts`): OpenStreetMap Nominatim from the main process, on Enter only (no search while typing), one request per second, the last 100 searches cached in memory. ↑ ↓ Enter pick a result, Esc closes the list and then clears the search; ⌘F / Ctrl+F puts the cursor in it. The map moves to the place and an orange pin marks it, so photos can be dropped there; the "No photos here" note shows under the bar
  - [x] OSMF policy fixes. Tile cache obeys the server's headers: each tile keeps its `ETag`, `Last-Modified` and expiry (from `Cache-Control: max-age` or `Expires`, else 7 days) in `<y>.json` beside `<y>.png`; a fresh tile needs no request, an expired one gets a conditional request (`If-None-Match` / `If-Modified-Since`, 304 extends the expiry); no no-cache headers are sent
  - [x] **Map Services…** (gear button under the zoom buttons, `src/main/mapServices.ts`): the tile URL template and a Nominatim-compatible search URL are app settings (`settings.json` keys `tileUrl`, `searchUrl`), https only, with **Reset to OpenStreetMap**. Each tile server has its own cache folder and `tile://<key>/` host (`osm` for OpenStreetMap); the search rules (Enter only, 1 request/s, cache) stay for any service
  - [x] **Saved Locations** (dotted-circle button under the zoom buttons; `src/main/locations.ts`, `SavedLocationsPanel.tsx`): named circles kept in `<userData>/locations.json`. **+ New** puts one at the centre of the map (radius a third of the way to the side); name, radius (20 m – 200 km, log slider), **Private**, **Move to Map Centre**, **Delete** (with Undo). The selected circle is solid with a dot to drag it; a click on a circle selects it. Each row shows how many photos here are inside; the selected one adds a tab to the filmstrip with its photos
  - [x] **Include location (GPS)** in the export dialog (JPEG, PNG, 16-bit PNG, 16-bit TIFF; not PDF): the location the Map view shows (sidecar, else EXIF), never for a photo inside a **private** saved location. Works with or without **Include camera data**. Off at every start (not remembered), so a location is never shared by accident. TIFF: `addTiffMeta` writes a GPS IFD (tag 34853)
- [x] **Location in the viewer's info panel** (`PhotoLocation.tsx`): a small map (no panning), the coordinates, where they come from (**From camera** / **Set on the map**), **Show on Map** (opens the Map view at the photo), **Copy** (decimal degrees), **Remove**, and **Use the camera's location** when a location set on the map replaces or hides the camera's; the last change has an **Undo** link

## Phase 5 — Calibration

Tune the phase 3 and phase 4 tools against reference photos before new tools are added on top of them.

- [ ] **Highlights / Shadows strength** (edge-aware filter)
  - [ ] Tune the base-layer curve so that ±50 and ±100 give about the same overall brightness change as the phase 2 global version; only the kept texture is different
  - [ ] Old sidecars: decide if strong Shadows / Highlights may look different, or add a `process` field and keep the global path for old files (see [light-sliders.md](light-sliders.md))
- [ ] **Filter radius and halos**
  - [x] Radius as a fraction of the long edge (3 %), on a fixed 512 px grid; proxy and full-size export compared (no extra difference)
  - [ ] Tune the edge threshold (now eps 0.4, tested on a synthetic dark tower against bright sky and a real tree / sky photo) on more halo test photos: backlit portrait, window in a dark room
- [ ] **Export cost**: measure GPU memory and render time at full resolution on a large file (for example 60 MP); render in tiles if necessary
- [ ] **Render cache**: increase `RENDER_VERSION` in `src/main/edited.ts` after each change that alters the output without a change to the edit values, or the cached thumbnails and viewer previews stay old
- [ ] **Film negative conversion**
  - [ ] Tone profiles (neutral, Frontier-like, Noritsu-like, linear) against reference scans
  - [ ] Auto black / white points: clipping default and analysis area (no frame border or sprocket holes). JPEG strip scans (whole strip, backdrop, edge print) need Ignore border at about 15 %
  - [ ] Auto-detect film base on scans whose mask the scanner already removed (for example a Fuji Superia strip scan)
  - [ ] Starting values for each film stock label
  - [ ] Check white balance, Color Grading, Color Mixer and Point Color ranges on converted negatives
- [ ] **Basic denoise** (if necessary)
  - [ ] **Auto** mapping (`autoDenoise()`) against real photos: real camera noise is correlated (demosaicing, JPEG), so the synthetic σ per step may be too low or too high; maybe use the ISO (from EXIF) as a second input, or per-camera noise profiles, like darktable's profiled denoise
  - [ ] Wavelet thresholds (Luminance 100 = 3 σ, Color 100 = 4 σ, per-level weights, `NR_GAIN_CHROMA`) against high-ISO test photos from each camera: fine texture (hair, foliage) kept, no blotches in shadows. Luminance 50 is already strong on the synthetic test
  - [ ] Noise measurement: the centre patch can be out of focus or a plain sky; maybe several patches
  - [ ] Editor ↔ full-size export: the same amount of noise is visible at 1:1
  - [ ] Add the denoise passes to the **Export cost** measurement above
- [ ] **Masks**
  - [ ] A fully-on mask gives the same result as the same global adjustment
  - [ ] Brush and gradient feather scale with the long edge, so proxy and export look the same
- [ ] **Lightroom preset import**: compare photos edited in both apps; adjust the scale per slider (exposure, Highlights / Shadows, HSL, grading)

## Phase 6 — AI denoise, AI masks and lens blur

Estimate: open-ended. All AI tools share one `onnxruntime` setup (model download, cache, GPU / CPU choice).

- [ ] AI denoise: ONNX model (for example NAFNet) with `onnxruntime`; uses the phase 4 **Detail** section (a **Denoise (AI)** option next to the classic sliders). The classic denoise moved to phase 4
- [ ] AI masks
  - [x] **Subject** (`src/main/subject.ts`, `subjectRefine.ts`, `subjectWorker.ts`, `native/subject-vision.swift`): a fourth mask component. Apple Vision on macOS 14+ (a small Swift helper), else BiRefNet lite with `onnxruntime-node` on the CPU, in a utility process
  - [x] The edits only say "subject"; the mask is found per photo and saved as `.darkroom/<photo>.subject.png` (grey, 2048 px), so presets with a Subject work on any photo and the editor, thumbnails and export use the same mask. A guided filter fits it to the photo's edges (takes off the soft spill of Vision's masks)
  - [x] ONNX Runtime's memory arena and memory pattern must stay off: with them the process crashes in Electron (blocks larger than its allocator allows). CoreML did not finish loading the model in 3 minutes
  - [x] Tested on macOS: Vision and BiRefNet in the development build and in the packaged app; a backlit RAW, a photo with no subject, export = editor, preset on another photo, move
  - Not tested yet: BiRefNet on a Windows computer; film negatives (the subject is looked for on the negative, not the converted picture)
  - [ ] Sky; choose one person or object of several (Vision gives them one by one; SAM 2.1 for a click)
- [ ] **Lens blur** (background blur after the shot, like Lightroom Lens Blur). Estimate: 1–2 weeks.
  - [ ] Depth map: ONNX depth model (for example Depth Anything V2 Small), run once per photo and cached
  - [ ] Focus: click the photo to set the focus point; focus range and blur amount sliders
  - [ ] Bokeh on the GPU: variable-radius disc blur from the depth map, highlight boost for bright bokeh, bokeh shape option
  - [ ] Edge quality: refine the depth map with a guided filter; a brush to fix depth mistakes (uses the phase 4 brush masks)
  - [ ] Sidecar group `lensBlur` (focus point, range, amount, shape, depth brush strokes)

### Future (not possible now)

Items that need something Darkroom cannot use today. Each has the way it could become possible.

- [ ] **Adobe Color / Vivid / Landscape / Portrait / Neutral / Monochrome**: Lightroom stores them as XMP ("Adobe Standard" plus a look table in an undocumented, encoded format). Possible if Adobe documents the format or ships them as DCP files. Until then: Darkroom's Color / Neutral profiles and the DCP profiles (Adobe Standard, Camera Matching)
- [ ] **Fujifilm film simulations** (Provia, Velvia, Classic Chrome, Acros, …): compiled into Lightroom, not shipped as DCP files. Possible way: make your own Camera Matching DCPs from your camera's RAW + JPEG pairs (for example with dcamprof), saved in the Custom profile folder, which Darkroom already reads
- [ ] **Creative profiles** (Artistic, B&W, Modern, Vintage): Lightroom-only. Darkroom's `.cube` LUTs with Amount do the same job; any LUT you make or download works
- [ ] **Adaptive profiles** (Lightroom's AI, per photo): needs an image-adaptive model; could come with the phase 6 `onnxruntime` setup, as Darkroom's own version
- [ ] **Faster X-Trans (Fujifilm) full decode** (about 10 s now, LibRaw's 3-pass demosaic): a 1-pass demosaic for previews, or a GPU demosaic

---

## Risks

| Risk | Mitigation |
|---|---|
| RAW color accuracy | Use darktable and RawTherapee as references for profiles and tone mapping |
| Native modules (`sharp`, LibRaw) must match the Electron version | Prefer N-API or WASM builds; rebuild after Electron upgrades |
| GPU memory on large files (60 MP ≈ 480 MB in float16 RGBA) | Edit on a proxy; render full resolution only for export, in tiles if necessary |
| Windows build | Build the Windows installer on a Windows computer, because `sharp` needs its Windows binaries |
| AI denoise and AI masks take the most time | Do them last (classic denoise is in phase 4) |

---

## Not planned yet — Camera Raw tools

Tools that Photoshop's Camera Raw (and Lightroom) has and that no phase above includes. Not scheduled; listed so they are not forgotten.

- [ ] **Texture, Clarity, Dehaze** (Effects): local contrast at small, medium and haze scales. Can use the phase 4 edge-aware filter
- [ ] **Detail: Sharpening** (amount, radius, detail, masking); goes in the **Detail** section that phase 4 adds for classic Noise Reduction. The AI denoise is in phase 6
- [ ] **Optics: lens corrections**: distortion and vignetting from lens profiles (`.lcp`, which Adobe software installs, read in place like the DCP camera profiles), chromatic aberration removal, defringe
- [ ] **Upright**: automatic level and vertical correction (Auto, Level, Vertical, Full, Guided), on top of the manual Vertical / Horizontal sliders
- [ ] **Remove / Heal / Clone** (spot removal; content-aware fill) and **Red Eye**
- [ ] **Calibration** panel: shadows tint and red / green / blue primary hue and saturation
- [ ] **HDR merge** and **Panorama merge** of several photos
- [ ] **Super Resolution** (2× AI upscale) and **Raw Details** (enhanced demosaic)
- [ ] **Photoshop hand-off**: export a 16-bit TIFF and open it in Photoshop in one step
