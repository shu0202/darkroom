import { useEffect, useState } from 'react'

// Our own type, so drops from Finder or other apps are not mistaken for photos in this window
export const MIME = 'application/x-darkroom-files'

export function startFileDrag(e: React.DragEvent, paths: string[]): void {
  e.dataTransfer.setData(MIME, JSON.stringify(paths))
  e.dataTransfer.effectAllowed = 'move'
  if (paths.length > 1) {
    // Show the count instead of only the tile under the pointer
    const ghost = document.createElement('div')
    ghost.className = 'drag-ghost'
    ghost.textContent = `${paths.length} photos`
    document.body.append(ghost)
    e.dataTransfer.setDragImage(ghost, -8, -8)
    setTimeout(() => ghost.remove())
  }
}

export function readFileDrag(e: React.DragEvent): string[] | null {
  try {
    const paths: unknown = JSON.parse(e.dataTransfer.getData(MIME))
    return Array.isArray(paths) && paths.every((p) => typeof p === 'string') && paths.length ? paths : null
  } catch {
    return null
  }
}

export interface FolderDropProps {
  onDragEnter(e: React.DragEvent): void
  onDragOver(e: React.DragEvent): void
  onDragLeave(e: React.DragEvent): void
  onDrop(e: React.DragEvent): void
}

/** Lets folders take photos dragged from the grid. `over` is the folder under the pointer. */
export function useFolderDrop(onMove: (paths: string[], dest: string) => void): {
  over: string | null
  dropProps(dir: string): FolderDropProps
} {
  const [over, setOver] = useState<string | null>(null)

  // A drag can end outside every target (Esc, or a drop on empty space)
  useEffect(() => {
    const clear = (): void => setOver(null)
    window.addEventListener('dragend', clear)
    window.addEventListener('drop', clear)
    return () => {
      window.removeEventListener('dragend', clear)
      window.removeEventListener('drop', clear)
    }
  }, [])

  const dropProps = (dir: string): FolderDropProps => {
    const accept = (e: React.DragEvent): boolean => {
      if (!e.dataTransfer.types.includes(MIME)) return false
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      return true
    }
    return {
      onDragEnter: (e) => {
        if (accept(e)) setOver(dir)
      },
      onDragOver: (e) => {
        accept(e)
      },
      onDragLeave: (e) => {
        // Moving onto a child element of the same target is not a leave
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setOver((cur) => (cur === dir ? null : cur))
        }
      },
      onDrop: (e) => {
        const paths = readFileDrag(e)
        setOver(null)
        if (!paths) return
        e.preventDefault()
        onMove(paths, dir)
      }
    }
  }

  return { over, dropProps }
}
