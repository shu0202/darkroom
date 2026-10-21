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

- **Non-destructive edits.** Never change the original file. Keep edit parameters in a JSON sidecar next to the photo (for example `IMG_001.CR3.edit.json`).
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

- [ ] Edit view: photo canvas plus an adjustments panel
- [ ] GPU pipeline: float textures in linear light, one shader pass per group
- [ ] Sidecar JSON: load, save, reset, undo / redo
- [ ] Adjustments: exposure, brightness, contrast, white balance (temperature / tint), saturation, vibrance
- [ ] Color balance (shadows / midtones / highlights)
- [ ] Crop, rotate, straighten, flip
- [ ] Before / after compare
- [ ] Export: full-resolution render on the GPU, encode JPEG or 16-bit TIFF with `sharp`
- [ ] **Presets**
  - [ ] Save a preset from selected groups (white balance, tone, color, …)
  - [ ] Apply a preset (merge into the photo's edit JSON)
  - [ ] Batch apply to selected photos in the grid
  - [ ] Preset thumbnails on hover
  - [ ] `version` field in each preset for later migration

Example preset file:

```json
{
  "name": "Portra 400",
  "version": 1,
  "groups": ["whiteBalance", "tone", "colorBalance"],
  "params": {
    "temperature": 5600,
    "tint": 4,
    "exposure": 0.3,
    "shadows": 15,
    "colorBalance": { "shadows": [0.02, 0, -0.03], "highlights": [0.03, 0.01, 0] }
  }
}
```

Crop, masks and spot edits are specific to one photo, so presets do not include them by default.

## Phase 3 — Full RAW decode and LUTs

Estimate: about 1 week.

- [ ] Decode RAW files with LibRaw (native addon or WASM)
- [ ] White balance in camera space, before demosaic
- [ ] Camera color profiles and a base tone curve
- [ ] Keep the embedded JPEG for the grid and the first preview; decode the full RAW in the edit view
- [ ] `.cube` 3D LUT import (load as a 3D texture, sample in the shader)

## Phase 4 — Local and film tools

Estimate: 2–4 weeks.

- [ ] Shadows / highlights with an edge-aware filter (guided or bilateral) to prevent halos
- [ ] Negative → positive: film-base sample, orange mask removal, per-channel levels, tone curve
- [ ] Masks: brush, linear gradient, radial gradient
- [ ] Each mask has its own set of adjustments
- [ ] Lightroom `.xmp` / `.lrtemplate` preset import (approximate mapping)

## Phase 5 — Denoise and AI masks

Estimate: open-ended.

- [ ] Basic denoise: non-local means or bilateral on the GPU
- [ ] AI denoise: ONNX model (for example NAFNet) with `onnxruntime`
- [ ] AI masks: subject and sky segmentation (for example SAM) with `onnxruntime`

---

## Risks

| Risk | Mitigation |
|---|---|
| RAW color accuracy | Use darktable and RawTherapee as references for profiles and tone mapping |
| Native modules (`sharp`, LibRaw) must match the Electron version | Prefer N-API or WASM builds; rebuild after Electron upgrades |
| GPU memory on large files (60 MP ≈ 480 MB in float16 RGBA) | Edit on a proxy; render full resolution only for export, in tiles if necessary |
| Windows build | Build the Windows installer on a Windows computer, because `sharp` needs its Windows binaries |
| Denoise and AI masks take the most time | Do them last |
