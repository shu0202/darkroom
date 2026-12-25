import type { EditGroup, EditParams, GeoLocation } from './edits'
import type { CameraProfileData } from './dcp'
import type { Preset } from './presets'
import type { RollSettings } from './negative'

// 'native' = Chromium decodes it directly; 'tiff' and 'raw' go through the main process
export type MediaKind = 'native' | 'tiff' | 'raw'

export interface FolderEntry {
  name: string
  path: string
  labels?: string[]
}

export interface MediaEntry {
  name: string
  path: string
  ext: string
  kind: MediaKind
  size: number
  /** The photo has edits in its sidecar (`.darkroom/<photo>.edit.json`) */
  edited?: boolean
  /** When the edits last changed (ms); part of thumbnail and preview URLs, so they reload after an edit */
  editedAt?: number
  /** Location set in the Map view (sidecar); null hides the EXIF location. Absent: none set */
  location?: GeoLocation | null
  mtimeMs: number
}

export interface FolderListing {
  path: string
  root: string
  /** Folders from the opened root down to (and including) the current one */
  trail: FolderEntry[]
  folders: FolderEntry[]
  files: MediaEntry[]
  /** Labels of the current folder */
  labels: string[]
}

export interface PhotoMeta {
  width?: number
  height?: number
  make?: string
  model?: string
  lens?: string
  iso?: number
  exposureTime?: number
  fNumber?: number
  focalLength?: number
  takenAt?: string
}

/** A photo for the Map view: its location from EXIF GPS, when it has one */
export interface GeoPhoto {
  file: MediaEntry
  /** Where the photo shows on the map: the sidecar's location if it has one, else EXIF GPS */
  lat?: number
  lon?: number
  /** The location from the photo's own EXIF GPS */
  exif?: GeoLocation
  /** DateTimeOriginal, ISO 8601 */
  takenAt?: string
  /** DateTimeOriginal as the camera's clock showed it, "YYYY-MM-DDTHH:mm:ss" with no time zone */
  wallTime?: string
  /** The camera's time zone (OffsetTimeOriginal) in minutes east of UTC, when it wrote one */
  tzOffset?: number
}

/** A photo's location for the Viewer */
export interface PhotoGeo {
  location: GeoLocation | null
  /** 'exif' = the photo's own GPS; 'manual' = set in the Map view (sidecar); null = none */
  source: 'exif' | 'manual' | null
  /** The photo's own GPS, also when a sidecar location replaces or hides it */
  exif: GeoLocation | null
}

/** A named circle on the Map view */
export interface SavedLocation {
  id: string
  name: string
  lat: number
  lon: number
  /** Metres */
  radius: number
  /** Photos taken inside never get GPS data in exports */
  private: boolean
}

/** A GPX file read for the Map view */
export interface TrackFile {
  name: string
  text: string
}

/** A result of the Map view's place search */
export interface Place {
  name: string
  /** The rest of the address, for example "Portugal" */
  detail: string
  lat: number
  lon: number
  /** [south, west, north, east] in degrees */
  bounds?: [number, number, number, number]
}

/** The Map view's tile server and place search service */
export interface MapServices {
  /** https URL template with {z}, {x} and {y} */
  tileUrl: string
  /** https URL of a Nominatim-compatible /search endpoint */
  searchUrl: string
}

export interface MapServicesInfo extends MapServices {
  /** The tile:// host for tileUrl: tile://<tileKey>/<z>/<x>/<y>.png */
  tileKey: string
  /** The OpenStreetMap services */
  defaults: MapServices
}

/** A location change for one photo: a location, null (no location), or undefined (back to EXIF GPS) */
export interface LocationChange {
  path: string
  location: GeoLocation | null | undefined
}

/** View → Zoom In / Zoom Out / Actual Size / Zoom to Fit */
export type ZoomCommand = 'in' | 'out' | 'actual' | 'fit'

/** Edit → Undo / Redo */
export type HistoryCommand = 'undo' | 'redo'

export interface MoveResult {
  moved: { from: string; to: string }[]
  /** Files that stayed where they were, for example because the name is already in the target folder */
  skipped: { path: string; reason: string }[]
}

/** A job for the hidden render worker window */
export interface RenderJob {
  id: number
  /** 'preview' = JPEG at the source's size; 'export' = full-size RGB rows sent as chunks */
  kind: 'preview' | 'export'
  /** photo:// URL of the source image */
  url: string
  params: EditParams
  /** Bits per channel of export chunks */
  depth?: 8 | 16
}

/** Rows `y` … `y + rows − 1` (from the top) of an export, RGB, no padding */
export interface RenderChunk {
  y: number
  rows: number
  width: number
  height: number
  data: Uint8Array | Uint16Array
}

export interface RenderResult {
  error?: string
  /** Preview JPEG bytes */
  data?: Uint8Array
  /** Export size */
  width?: number
  height?: number
}

export interface ExportOptions {
  /** jpeg / png = 8 bits per channel; png16 / tiff16 = 16 bits; pdf = one page with a JPEG of the photo */
  format: 'jpeg' | 'png' | 'png16' | 'tiff16' | 'pdf'
  /** JPEG quality (also the JPEG inside a PDF), 50–100 */
  quality: number
  /** Long edge in pixels, or null for full size */
  longEdge: number | null
  /** Folder to write to, or null for an "Exports" folder next to the photo */
  folder: string | null
  /** Copy the camera data (EXIF: camera, lens, date, exposure) */
  metadata: boolean
  /** Write the photo's location (GPS), unless it is inside a private saved location. Not for PDF. */
  location: boolean
  /** A fixed canvas: the whole photo is centred on it, the space around it is white. Replaces longEdge. */
  template: ExportTemplate
}

export type ExportTemplate = 'none' | 'instagram-portrait' | 'instagram-landscape'

/** Canvas size of each template, in pixels */
export const EXPORT_TEMPLATES: Record<Exclude<ExportTemplate, 'none'>, { label: string; width: number; height: number }> = {
  'instagram-portrait': { label: 'Instagram portrait', width: 1080, height: 1350 },
  'instagram-landscape': { label: 'Instagram landscape', width: 1080, height: 566 }
}

export interface ExportProgress {
  path: string
  /** 0–1 */
  progress: number
}

export interface DarkroomApi {
  openFolder(): Promise<FolderListing | null>
  listFolder(path: string): Promise<FolderListing>
  restoreLastFolder(): Promise<FolderListing | null>
  getMeta(path: string): Promise<PhotoMeta | null>
  /** The photos of a folder (and its subfolders, if asked) with their GPS location */
  locatePhotos(path: string, subfolders: boolean): Promise<GeoPhoto[]>
  /** Saves locations in the photos' sidecars (the photo files never change) */
  setLocations(changes: LocationChange[]): Promise<void>
  /** A photo's location and where it comes from */
  photoGeo(path: string): Promise<PhotoGeo>
  /** The saved locations of the Map view */
  listLocations(): Promise<SavedLocation[]>
  /** Adds a saved location, or replaces the one with the same id; returns the new list */
  saveLocation(location: SavedLocation): Promise<SavedLocation[]>
  deleteLocation(id: string): Promise<SavedLocation[]>
  /** Picks GPX files in a dialog and returns their text; null when cancelled */
  openTracks(): Promise<{ files: TrackFile[]; skipped: string[] } | null>
  /** Places that match a search text (OpenStreetMap Nominatim or the search URL set), best first */
  searchPlaces(query: string): Promise<Place[]>
  /** Places last set from the Viewer's Location field, newest first */
  recentPlaces(): Promise<Place[]>
  /** Puts a place at the top of the recent list; returns the new list */
  addRecentPlace(place: Place): Promise<Place[]>
  /** The map tile server and place search service in use */
  getMapServices(): Promise<MapServicesInfo>
  /** Saves new map services (null = OpenStreetMap). Rejects when a URL is not https or not valid. */
  setMapServices(services: MapServices | null): Promise<MapServicesInfo>
  /** Replaces the labels of a folder. Returns the labels as saved (trimmed, without duplicates). */
  setLabels(path: string, labels: string[]): Promise<string[]>
  /** Every label in use on any folder */
  allLabels(): Promise<string[]>
  /** Moves photos into a folder. Never overwrites a file that is already there. */
  moveFiles(files: string[], dest: string): Promise<MoveResult>
  /** The photo's sidecar edits, or null when it has none */
  loadEdit(path: string): Promise<EditParams | null>
  /** Saves the photo's sidecar edits; a location in the sidecar stays. Returns true when the photo has edits. */
  saveEdit(path: string, params: EditParams): Promise<boolean>
  /** The roll settings of a folder (film base and levels shared by its frames), or null */
  loadRoll(dir: string): Promise<RollSettings | null>
  /** Saves a folder's roll settings; null removes them. Returns what was saved. */
  saveRoll(dir: string, roll: RollSettings | null): Promise<RollSettings | null>
  /** Renders the photo with its saved edits and writes the file. Returns the path of the new file. */
  exportPhoto(path: string, options: ExportOptions): Promise<string>
  /** Progress of running exports. Returns an unsubscribe function. */
  onExportProgress(cb: (p: ExportProgress) => void): () => void
  /** Folder picker for exports; null when cancelled */
  chooseExportFolder(): Promise<string | null>
  /** Shows a file that the app exported in Finder / Explorer */
  revealExport(path: string): Promise<void>
  /** Native right-click menu for a photo in an opened folder (Show in Finder / Explorer) */
  showFileMenu(path: string): Promise<void>
  /** Render worker window only */
  onRenderJob(cb: (job: RenderJob) => void): () => void
  renderReady(): void
  renderChunk(id: number, chunk: RenderChunk): void
  renderDone(id: number, result: RenderResult): void
  /** Edit → Undo / Redo in the app menu. Returns an unsubscribe function. */
  onHistory(cb: (cmd: HistoryCommand) => void): () => void
  /** File → Open Folder / Open Recent in the app menu. Returns an unsubscribe function. */
  onFolderOpened(cb: (listing: FolderListing) => void): () => void
  /** File → Close Folder in the app menu. Returns an unsubscribe function. */
  onFolderClosed(cb: () => void): () => void
  /** The zoom items in the View menu. Returns an unsubscribe function. */
  onZoom(cb: (cmd: ZoomCommand) => void): () => void
  /** Every preset in the presets folder, by name */
  listPresets(): Promise<Preset[]>
  /** Saves the chosen groups of `params` as a preset; a preset with the same name is replaced */
  savePreset(name: string, groups: EditGroup[], params: EditParams, group?: string | null): Promise<Preset>
  renamePreset(id: string, name: string): Promise<Preset>
  setPresetFavorite(id: string, favorite: boolean): Promise<Preset>
  /** Moves a preset to another group; null or '' = no group */
  setPresetGroup(id: string, group: string | null): Promise<Preset>
  /** Renames a group: every preset in it moves to the new name */
  renamePresetGroup(from: string, to: string): Promise<void>
  deletePreset(id: string): Promise<void>
  /**
   * Picks preset files or folders in a dialog (Darkroom .json, Lightroom / Camera Raw .xmp and
   * .lrtemplate) and copies them into the presets folder; null when cancelled
   */
  importPresets(): Promise<PresetImport | null>
  /** Opens the presets folder in Finder / Explorer */
  revealPresets(): Promise<void>
  /** Applies a preset to the saved edits of each photo, at `amount` percent (0–200, default 100) */
  applyPreset(id: string, paths: string[], amount?: number): Promise<PresetApplied[]>
  /** Every .cube LUT in the LUTs folder, by name */
  listLuts(): Promise<LutInfo[]>
  /** Picks .cube files in a dialog and copies them into the LUTs folder; null when cancelled */
  importLuts(): Promise<{ imported: LutInfo[]; skipped: string[] } | null>
  /** The text of an imported .cube file */
  readLut(id: string): Promise<string>
  /** Opens the LUTs folder in Finder / Explorer */
  revealLuts(): Promise<void>
  /** Camera profiles (.dcp) installed by Adobe software for a camera ("Make Model") */
  cameraProfiles(camera: string): Promise<CameraProfileInfo[]>
  /** One camera profile, read from where Adobe installed it */
  readCameraProfile(camera: string, name: string): Promise<CameraProfileData>
}

/** A camera profile found on this computer */
export interface CameraProfileInfo {
  /** The profile's own name, for example "Adobe Standard" or "Camera Portrait" */
  name: string
  /** Custom: from the user's own Camera Raw profile folder */
  group: 'Adobe' | 'Camera Matching' | 'Custom'
}

/** An imported 3D LUT */
export interface LutInfo {
  /** File name without .cube */
  id: string
  /** The file's TITLE, or its file name */
  name: string
  /** Points per side */
  size: number
}

/** The result of a preset import */
export interface PresetImport {
  imported: number
  /** Files that were not imported: "file name: reason" */
  failed: string[]
  /** Lightroom settings that Darkroom does not have, with the number of presets that used them */
  left: Record<string, number>
}

/** One photo a preset was applied to, with its edits from before (null = it had none) */
export interface PresetApplied {
  path: string
  edited: boolean
  before: EditParams | null
}
