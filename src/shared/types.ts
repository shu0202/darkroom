import type { EditParams } from './edits'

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
  /** A `<photo>.edit.json` sidecar exists next to the file */
  edited?: boolean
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

/** View → Zoom In / Zoom Out / Actual Size / Zoom to Fit */
export type ZoomCommand = 'in' | 'out' | 'actual' | 'fit'

/** Edit → Undo / Redo */
export type HistoryCommand = 'undo' | 'redo'

export interface MoveResult {
  moved: { from: string; to: string }[]
  /** Files that stayed where they were, for example because the name is already in the target folder */
  skipped: { path: string; reason: string }[]
}

export interface DarkroomApi {
  openFolder(): Promise<FolderListing | null>
  listFolder(path: string): Promise<FolderListing>
  restoreLastFolder(): Promise<FolderListing | null>
  getMeta(path: string): Promise<PhotoMeta | null>
  /** Replaces the labels of a folder. Returns the labels as saved (trimmed, without duplicates). */
  setLabels(path: string, labels: string[]): Promise<string[]>
  /** Every label in use on any folder */
  allLabels(): Promise<string[]>
  /** Moves photos into a folder. Never overwrites a file that is already there. */
  moveFiles(files: string[], dest: string): Promise<MoveResult>
  /** The photo's sidecar edits, or null when it has none */
  loadEdit(path: string): Promise<EditParams | null>
  /** Saves the photo's sidecar edits. Default parameters remove the sidecar. Returns true when a sidecar exists. */
  saveEdit(path: string, params: EditParams): Promise<boolean>
  /** Edit → Undo / Redo in the app menu. Returns an unsubscribe function. */
  onHistory(cb: (cmd: HistoryCommand) => void): () => void
  /** File → Open Folder / Open Recent in the app menu. Returns an unsubscribe function. */
  onFolderOpened(cb: (listing: FolderListing) => void): () => void
  /** File → Close Folder in the app menu. Returns an unsubscribe function. */
  onFolderClosed(cb: () => void): () => void
  /** The zoom items in the View menu. Returns an unsubscribe function. */
  onZoom(cb: (cmd: ZoomCommand) => void): () => void
}
