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
| `npm run subject:model` | Download the BiRefNet lite model for the Subject mask (115 MB; the `dist` commands do this too) |
| `npm run dist:mac` | Make a `.dmg` in `dist/` (run on macOS) |
| `npm run dist:win` | Make an installer in `dist/` (run on Windows) |

## Layout

- `src/main` – Electron main process: folder access, `photo://` protocol, thumbnails, RAW previews (sharp + exifr)
- `src/preload` – the `window.api` bridge
- `src/renderer` – React UI
- `src/shared` – types used by all three
- `native` – the Apple Vision helper for the Subject mask (Swift)

Thumbnails and previews are cached in the app's user-data folder (`cache/`).
Folder labels are kept in the same folder, in `labels.json`, keyed by the absolute folder path.

## Where edits are saved

Edits are saved in a hidden `.darkroom` folder inside each photo folder, one `<photo>.edit.json` per
photo. They are not in the app, so they stay when you delete it, and they move and are backed up with
the photo folder. Press **⌘⇧.** in Finder to see hidden folders. Edit files that older versions put
next to the photos move there when you open the folder.

To move single photos, use Darkroom (it moves their edits too). Finder moves only the photo.

## Subject mask

In the **Masks** tool (**⇧W**), the **Subject** button (a person in a frame) finds the main people, animals
or things in the photo and makes a mask of them. The red overlay shows the result until you move a
slider. Use **Add** / **Subtract** with a brush to correct it, and **Invert** to get the background.
A preset with a Subject mask finds the subject of each photo you apply it to.

Everything runs on your computer; no photo is sent anywhere.

| Detector | Used when | Time |
|---|---|---|
| Apple Vision | macOS 14 or later | Less than 1 second |
| [BiRefNet lite](https://github.com/ZhengPeng7/BiRefNet) (MIT licence) | Windows, or when Apple Vision is not available or fails | About 10 seconds, with about 4 GB of free memory |

`npm run dev` and `npm run build` compile the Apple Vision helper (it needs Xcode or its Command Line
Tools: `xcode-select --install`), and on Windows they download the BiRefNet model. The `dist` commands
put the model in both installers. The files go in `resources/`, which is not in git.

The mask is saved as `.darkroom/<photo>.subject.png` and moves with the photo in Darkroom. Delete that
file to find the subject again.

## Map view

**Map** at the left of the toolbar shows the photos of the open folder (and its subfolders) on an
OpenStreetMap map, from the GPS data in their EXIF. Map tiles are downloaded by the app and kept in
`TileCache/` in the user-data folder; the GPS index is `gps-index.json` in the same folder. No API key
is needed. Viewing the map sends the map areas you look at to the OpenStreetMap tile server.

To set a location, select photos in the filmstrip under the map (the **No location** tab lists the
ones without one) and drag them onto the map. Drag a pin to move it; right-click a pin to remove the
location. Hover on a photo in the filmstrip to see a bigger preview above it. Locations are saved in the photo's `.edit.json` sidecar and override the EXIF GPS; the
photo file never changes.

In the photo viewer, the **Location** section of the info panel has an **Add a location** field
(click **Change** when the photo has a location). Your Saved Locations and the last 8 places you set
show when you click the field, and filter as you type. Press **Enter** to search OpenStreetMap
(Nominatim, or the search service set in Map Services…); only then is the text sent. Use ↑/↓ and
Enter, or click, to set the place. Recent places are kept in `settings.json` (`recentPlaces`).

**Tracklog** (the route button at the right of the map) takes a `.gpx` file from a phone app, watch or
GPS logger and gives photos the place where the track was at their capture time. Set **Camera clock**
to the time zone the camera's clock was set to (the app guesses it first), check the orange rings on
the map, then click **Auto-tag**.

**Saved Locations** (the dotted-circle button) keeps named circles, such as home or a city, with
the number of photos inside; click one to see its photos. Mark a location **Private** and photos taken
inside it never get GPS data in exports. Exports include a location only when **Include location (GPS)**
is checked in the export dialog; it is off every time the app starts.

The search bar at the top of the map (⌘F) finds places with OpenStreetMap's Nominatim service: press
Enter to search. The search text is sent to Nominatim.

### Map styles

The layers button under the map's zoom buttons picks the map style: **Dark** (OpenStreetMap with
its colours inverted, the default), **Satellite** (Esri World Imagery) or **Light** (OpenStreetMap).
The choice is kept on this computer and the Viewer's small map uses it too. No API key is needed.
The map credit changes with the style, as the services' terms ask. Dark and Light use the tile
server set in Map Services….

### Map services

The gear button under the map's zoom buttons opens **Map Services…**. There you can set another tile
server (an `https://` URL template with `{z}`, `{x}` and `{y}`) and another Nominatim-compatible place
search (`https://…/search`), for example if OpenStreetMap asks apps to move. The values are saved in
`settings.json` (`tileUrl`, `searchUrl`) in the user-data folder; **Reset to OpenStreetMap** goes back
to the defaults. Each tile server gets its own folder in `TileCache/`. Tiles are kept as long as the
server's cache headers say (at least 7 days when it sends none) and are then checked with a conditional
request. Check the usage policy of a service before you use it; the map credit stays OpenStreetMap's.

## Film negatives (Develop tool)

Open a scan of a negative or slide in the editor and press **D** (or the film icon at the top of the tool rail).
Check **Convert film scan**. Darkroom finds the clear film (orange mask) and the levels by itself; use the
eyedropper to click the clear film between frames if the colours look wrong. **Ignore border** keeps
the rebate and sprocket holes out of the levels. Pick a **Tone Profile**, then fine-tune **Color**.
RAW camera scans give the best result. A folder label with a film stock (for example `Portra 400`) sets the
starting film type and profile.

**Roll sync**: set **Whole roll** on one good frame, then **Open roll sheet…** and **Sync**. Every frame of the
folder gets the same film base and levels, so colours match from frame to frame. Click a frame in the sheet to
keep its own base (frames from another roll are marked). The roll settings are saved in
`.darkroom/darkroom-roll.json` in the folder, and in each frame's `.edit.json`.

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
