import { useCallback, useEffect, useRef, useState } from 'react'
import { defaultParams, sameParams, type EditParams } from '../../../shared/edits'

/** A slider that stops moving for this long becomes one undo step */
const COMMIT_MS = 400
/** Committed edits are written to the sidecar after this pause */
const SAVE_MS = 600
const MAX_HISTORY = 200

export type SaveStatus = 'loading' | 'saved' | 'saving' | 'error'

export interface Edits {
  /** The live parameters: what the canvas shows */
  params: EditParams
  /** A live change (slider drag). It becomes an undo step after a short pause, or on commit(). */
  set(next: EditParams): void
  /** Makes the live change an undo step now. With `next`, sets and commits in one step. */
  commit(next?: EditParams): void
  undo(): void
  redo(): void
  canUndo: boolean
  canRedo: boolean
  status: SaveStatus
  error: string | null
  /** Commits and writes anything pending. Call before the editor closes. */
  flush(): Promise<void>
}

/** Edit state of one photo: undo / redo history and autosave to its sidecar. */
export function useEdits(path: string, onSaved: (edited: boolean) => void): Edits {
  const [params, setParams] = useState<EditParams>(defaultParams)
  const [status, setStatus] = useState<SaveStatus>('loading')
  const [error, setError] = useState<string | null>(null)
  const [, setVersion] = useState(0)

  const live = useRef(params)
  const committed = useRef(params)
  const past = useRef<EditParams[]>([])
  const future = useRef<EditParams[]>([])
  const loaded = useRef(false)
  const commitTimer = useRef<number | null>(null)
  const saveTimer = useRef<number | null>(null)
  const saving = useRef<Promise<void>>(Promise.resolve())
  const onSavedRef = useRef(onSaved)
  onSavedRef.current = onSaved

  const bump = (): void => setVersion((v) => v + 1)
  const show = (p: EditParams): void => {
    live.current = p
    setParams(p)
  }

  useEffect(() => {
    let alive = true
    loaded.current = false
    setStatus('loading')
    window.api
      .loadEdit(path)
      .then((p) => {
        if (!alive) return
        const start = p ?? defaultParams()
        committed.current = start
        past.current = []
        future.current = []
        show(start)
        loaded.current = true
        setStatus('saved')
        bump()
      })
      .catch((err: unknown) => {
        if (!alive) return
        setStatus('error')
        setError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      alive = false
    }
  }, [path])

  const save = useCallback((): Promise<void> => {
    saveTimer.current = null
    const p = committed.current
    saving.current = window.api.saveEdit(path, p).then(
      (edited) => {
        if (saveTimer.current === null && sameParams(p, committed.current)) setStatus('saved')
        setError(null)
        onSavedRef.current(edited)
      },
      (err: unknown) => {
        setStatus('error')
        setError(err instanceof Error ? err.message : String(err))
      }
    )
    return saving.current
  }, [path])

  const scheduleSave = useCallback((): void => {
    if (!loaded.current) return
    setStatus('saving')
    if (saveTimer.current !== null) clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => void save(), SAVE_MS)
  }, [save])

  const commitNow = useCallback((): void => {
    if (commitTimer.current !== null) clearTimeout(commitTimer.current)
    commitTimer.current = null
    if (!loaded.current || sameParams(live.current, committed.current)) return
    past.current = [...past.current, committed.current].slice(-MAX_HISTORY)
    future.current = []
    committed.current = live.current
    bump()
    scheduleSave()
  }, [scheduleSave])

  const set = useCallback(
    (next: EditParams): void => {
      if (!loaded.current) return
      show(next)
      if (commitTimer.current !== null) clearTimeout(commitTimer.current)
      commitTimer.current = window.setTimeout(commitNow, COMMIT_MS)
    },
    [commitNow]
  )

  const commit = useCallback(
    (next?: EditParams): void => {
      if (!loaded.current) return
      if (next) show(next)
      commitNow()
    },
    [commitNow]
  )

  const step = useCallback(
    (from: { current: EditParams[] }, to: { current: EditParams[] }, takeLast: boolean): void => {
      commitNow()
      if (!from.current.length) return
      const target = takeLast ? from.current[from.current.length - 1] : from.current[0]
      from.current = takeLast ? from.current.slice(0, -1) : from.current.slice(1)
      to.current = takeLast ? [committed.current, ...to.current] : [...to.current, committed.current]
      committed.current = target
      show(target)
      bump()
      scheduleSave()
    },
    [commitNow, scheduleSave]
  )

  const undo = useCallback(() => step(past, future, true), [step])
  const redo = useCallback(() => step(future, past, false), [step])

  const flush = useCallback(async (): Promise<void> => {
    commitNow()
    if (saveTimer.current !== null) {
      clearTimeout(saveTimer.current)
      await save()
    } else {
      await saving.current
    }
  }, [commitNow, save])

  // Never lose the last change when the editor closes
  const flushRef = useRef(flush)
  flushRef.current = flush
  useEffect(() => () => void flushRef.current(), [])

  return {
    params,
    set,
    commit,
    undo,
    redo,
    canUndo: past.current.length > 0 || !sameParams(params, committed.current),
    canRedo: future.current.length > 0,
    status,
    error,
    flush
  }
}
