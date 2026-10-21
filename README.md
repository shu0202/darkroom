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
