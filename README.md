# Darkroom

Personal photo browser and editor (Electron + React + TypeScript).

## Requirements

- Node 24 LTS. Run `nvm use` in this folder first (it reads `.nvmrc`).
  The `dev`, `build` and `preview` scripts stop with a message on older Node versions.
- `npm install` also downloads the Electron binary (`postinstall`).

## Commands

| Command | What it does |
|---|---|
| `npm install` | Install dependencies |
| `npm run dev` | Start the app with hot reload |
| `npm run typecheck` | Type-check main, preload and renderer |
| `npm run build` | Build to `out/` |
| `npm run dist:mac` | Make a `.dmg` in `dist/` (run on macOS) |
| `npm run dist:win` | Make an installer in `dist/` (run on Windows) |

## Layout

- `src/main` – Electron main process: folder access, `photo://` protocol, thumbnails, RAW previews (sharp + exifr)
- `src/preload` – the `window.api` bridge
- `src/renderer` – React UI
- `src/shared` – types used by all three

Thumbnails and previews are cached in the app's user-data folder (`cache/`).
Folder labels are kept in the same folder, in `labels.json`, keyed by the absolute folder path.

## Camera profiles (DCP)

For RAW files, the **Camera** menu in the editor's Profile section lists Adobe camera profiles
(Adobe Standard, Camera Matching such as Camera Standard / Portrait / Monochrome) when Adobe
software has installed them on this computer: Lightroom Classic, Camera Raw, or the free
[Adobe DNG Converter](https://helpx.adobe.com/camera-raw/digital-negative.html). Your own `.dcp`
files go in `~/Library/Application Support/Adobe/CameraRaw/CameraProfiles` (Windows:
`%APPDATA%\Adobe\CameraRaw\CameraProfiles`).

Darkroom reads these files where Adobe installed them. It does not include, copy or share any
Adobe profile; do not add `.dcp` files to this repository.

This product includes DNG technology under license by Adobe.
