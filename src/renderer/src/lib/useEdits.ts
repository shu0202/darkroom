import { useCallback, useEffect, useRef, useState } from 'react'
import { defaultParams, sameParams, type EditParams } from '../../../shared/edits'
import { describeChange } from './describe'

/** A slider that stops moving for this long becomes one undo step */
const COMMIT_MS = 400
/** Committed edits are written to the sidecar after this pause */
const SAVE_MS = 600
const MAX_HISTORY = 200

export type SaveStatus = 'loading' | 'saved' | 'saving' | 'error'

/** One undo step: the parameters after a change, and a short name for it */
interface Step {
  params: EditParams
  label: string
}

export interface Edits {
  /** The live parameters: what the canvas shows */
  params: EditParams
  /** A live change (slider drag). It becomes an undo step after a short pause, or on commit(). */
  set(next: EditParams): void
  /** Makes the live change an undo step now. With `next`, sets and commits in one step. `label` names the step. */
  commit(next?: EditParams, label?: string): void
  undo(): void
  redo(): void
  /** Moves to step `index` of `history`, like undo / redo by several steps */
  goTo(index: number): void
  canUndo: boolean
  canRedo: boolean
  /** Names of the undo steps, oldest first; the first is the state the photo opened with */
  history: string[]
  /** The step the photo shows now; steps after it can be redone */
  historyIndex: number
  /** The parameters the photo opened with */
  original: EditParams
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
  const steps = useRef<Step[]>([{ params, label: 'Open' }])
  const index = useRef(0)
  const original = useRef(params)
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
  /** The parameters of the current undo step */
  const committed = (): EditParams => steps.current[index.current].params

  useEffect(() => {
    let alive = true
    loaded.current = false
    setStatus('loading')
    window.api
      .loadEdit(path)
      .then((p) => {
        if (!alive) return
        const start = p ?? defaultParams()
        steps.current = [{ params: start, label: 'Open' }]
        index.current = 0
        original.current = start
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
    const p = committed()
    saving.current = window.api.saveEdit(path, p).then(
      (edited) => {
        if (saveTimer.current === null && sameParams(p, committed())) setStatus('saved')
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

  const commitNow = useCallback(
    (label?: string): void => {
      if (commitTimer.current !== null) clearTimeout(commitTimer.current)
      commitTimer.current = null
      const prev = committed()
      if (!loaded.current || sameParams(live.current, prev)) return
      // A new step drops the steps that were undone
      const next = [
        ...steps.current.slice(0, index.current + 1),
        { params: live.current, label: label ?? describeChange(prev, live.current) }
      ]
      steps.current = next.slice(-MAX_HISTORY)
      index.current = steps.current.length - 1
      bump()
      scheduleSave()
    },
    [scheduleSave]
  )

  const set = useCallback(
    (next: EditParams): void => {
      if (!loaded.current) return
      show(next)
      if (commitTimer.current !== null) clearTimeout(commitTimer.current)
      commitTimer.current = window.setTimeout(() => commitNow(), COMMIT_MS)
    },
    [commitNow]
  )

  const commit = useCallback(
    (next?: EditParams, label?: string): void => {
      if (!loaded.current) return
      if (next) show(next)
      commitNow(label)
    },
    [commitNow]
  )

  const goTo = useCallback(
    (target: number): void => {
      commitNow()
      if (target < 0 || target >= steps.current.length || target === index.current) return
      index.current = target
      show(committed())
      bump()
      scheduleSave()
    },
    [commitNow, scheduleSave]
  )

  // Index is read after commitNow, so undo first records a pending slider change, then steps back over it
  const undo = useCallback(() => {
    commitNow()
    goTo(index.current - 1)
  }, [commitNow, goTo])
  const redo = useCallback(() => goTo(index.current + 1), [goTo])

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
    goTo,
    canUndo: index.current > 0 || !sameParams(params, committed()),
    canRedo: index.current < steps.current.length - 1,
    history: steps.current.map((s) => s.label),
    historyIndex: index.current,
    original: original.current,
    status,
    error,
    flush
  }
}
