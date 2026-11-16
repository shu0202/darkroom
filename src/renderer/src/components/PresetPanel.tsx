import { useEffect, useId, useMemo, useState } from 'react'
import { defaultParams, type EditGroup, type EditParams } from '../../../shared/edits'
import { PHOTO_ONLY_GROUPS, PRESET_GROUPS, type Preset } from '../../../shared/presets'
import { errorText } from '../lib/presets'
import Slider from './Slider'

interface Props {
  params: EditParams
  presets: Preset[]
  /** Reads the presets folder again */
  refresh(): Promise<void>
  onApply(preset: Preset): void
  /** The preset under the pointer (the photo shows it until the pointer leaves), or null */
  onHover(preset: Preset | null): void
  /** Small previews of the photo with each preset, by preset id */
  thumbs: Record<string, string>
  /** The presets the panel shows now (open groups, search), which need thumbnails */
  onShown(presets: Preset[]): void
  /** The preset applied last and its Amount in percent; null once another change is made */
  applied: { id: string; name: string; amount: number } | null
  /** A new Amount for the applied preset; `done` when the drag ends */
  onAmount(amount: number, done: boolean): void
}

type View = 'grid' | 'list'
const VIEW_KEY = 'darkroom.presets.view'

function savedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid'
  } catch {
    return 'grid'
  }
}

const changedGroups = (params: EditParams): EditGroup[] => {
  const def = defaultParams()
  return PRESET_GROUPS.map((g) => g.group).filter((g) => JSON.stringify(params[g]) !== JSON.stringify(def[g]))
}

/** Where presets without a group are listed (Lightroom's "User Presets") */
const NO_GROUP = 'User Presets'
const FAVORITES = '\u0000favorites'
const CLOSED_KEY = 'darkroom.presets.closed'

function savedClosed(): Set<string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(CLOSED_KEY) ?? '[]')
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

interface Section {
  /** FAVORITES, a group name, or '' for presets without a group */
  key: string
  title: string
  presets: Preset[]
}

const byName = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })

/** Favorites first, then each group by name, then the presets without a group */
function sectionsOf(presets: Preset[], query: string): Section[] {
  const q = query.trim().toLowerCase()
  const match = (p: Preset): boolean => !q || p.name.toLowerCase().includes(q) || (p.group ?? '').toLowerCase().includes(q)
  const shown = presets.filter(match)
  const groups = new Map<string, Preset[]>()
  for (const p of shown) groups.set(p.group ?? '', [...(groups.get(p.group ?? '') ?? []), p])
  const out: Section[] = []
  const fav = shown.filter((p) => p.favorite)
  if (fav.length) out.push({ key: FAVORITES, title: 'Favorites', presets: fav })
  for (const g of [...groups.keys()].filter(Boolean).sort(byName)) out.push({ key: g, title: g, presets: groups.get(g)! })
  if (groups.has('')) out.push({ key: '', title: NO_GROUP, presets: groups.get('')! })
  return out
}

/** "Clarity (12), Texture (8)": Lightroom settings left out of an import, most used first */
const leftText = (left: Record<string, number>): string =>
  Object.entries(left)
    .sort((a, b) => b[1] - a[1] || byName(a[0], b[0]))
    .map(([k, n]) => `${k} (${n})`)
    .join(', ')

/** Lightroom-style presets: point at one to see it on the photo, click to apply it. */
export default function PresetPanel({ params, presets, refresh, onApply, onHover, thumbs, onShown, applied, onAmount }: Props): React.JSX.Element {
  const [saving, setSaving] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [renamingGroup, setRenamingGroup] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [details, setDetails] = useState<string[]>([])
  const [view, setView] = useState<View>(savedView)
  const [query, setQuery] = useState('')
  const [closed, setClosed] = useState<Set<string>>(savedClosed)

  const pickView = (v: View): void => {
    setView(v)
    try {
      localStorage.setItem(VIEW_KEY, v)
    } catch {
      // Remembering the view is a convenience only
    }
  }

  const toggleSection = (key: string): void => {
    const next = new Set(closed)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setClosed(next)
    try {
      localStorage.setItem(CLOSED_KEY, JSON.stringify([...next]))
    } catch {
      // As above
    }
  }

  const sections = useMemo(() => sectionsOf(presets, query), [presets, query])
  const searching = query.trim() !== ''
  const isOpen = (key: string): boolean => searching || !closed.has(key)
  const groupNames = useMemo(() => [...new Set(presets.map((p) => p.group).filter((g): g is string => !!g))].sort(byName), [presets])

  // Only presets in open sections get thumbnails
  const shown = useMemo(() => {
    const seen = new Map<string, Preset>()
    for (const sec of sections) if (isOpen(sec.key)) for (const p of sec.presets) seen.set(p.id, p)
    return [...seen.values()]
  }, [sections, closed, searching])
  useEffect(() => onShown(shown), [shown, onShown])

  // Read the folder each time the panel opens: presets may have been added by hand or from the grid
  useEffect(() => void refresh(), [refresh])

  // A preset that is deleted or renamed under the pointer must not stay on the photo
  useEffect(() => () => onHover(null), [onHover])

  const run = async (task: () => Promise<unknown>): Promise<void> => {
    try {
      await task()
      setMessage(null)
      setDetails([])
    } catch (err) {
      setMessage(errorText(err))
    }
    await refresh()
  }

  const remove = (p: Preset): void => {
    if (!window.confirm(`Delete the preset “${p.name}”?`)) return
    onHover(null)
    void run(() => window.api.deletePreset(p.id))
  }

  const importFiles = async (): Promise<void> => {
    try {
      const res = await window.api.importPresets()
      if (res) {
        const parts = [`Imported ${res.imported} preset${res.imported === 1 ? '' : 's'}.`]
        if (Object.keys(res.left).length) parts.push(`Not in Darkroom, left out: ${leftText(res.left)}.`)
        if (res.failed.length) parts.push(`${res.failed.length} file${res.failed.length === 1 ? ' was' : 's were'} not imported.`)
        setMessage(parts.join(' '))
        setDetails(res.failed)
      }
    } catch (err) {
      setMessage(errorText(err))
      setDetails([])
    }
    await refresh()
  }

  const item = (p: Preset, sec: Section): React.JSX.Element => (
    <li key={`${sec.key}/${p.id}`} className={applied?.id === p.id ? 'preset-item applied' : 'preset-item'}>
      {editing === p.id ? (
        <EditForm
          preset={p}
          groups={groupNames}
          onCancel={() => setEditing(null)}
          onSave={(name, group) => {
            setEditing(null)
            void run(async () => {
              if (name !== p.name) await window.api.renamePreset(p.id, name)
              if (group !== (p.group ?? '')) await window.api.setPresetGroup(p.id, group || null)
            })
          }}
        />
      ) : (
        <>
          <button
            className="preset-row"
            onPointerEnter={() => onHover(p)}
            onFocus={() => onHover(p)}
            onBlur={() => onHover(null)}
            onClick={() => onApply(p)}
            onDoubleClick={() => setEditing(p.id)}
            title={`${p.name}${p.group ? ` (${p.group})` : ''}\n${p.groups.map((g) => PRESET_GROUPS.find((x) => x.group === g)?.label).join(' · ')}`}
          >
            {thumbs[p.id] ? <img className="preset-thumb" src={thumbs[p.id]} alt="" draggable={false} /> : <span className="preset-thumb" />}
            <span className="preset-label">{p.name}</span>
          </button>
          {p.favorite && <span className="preset-star" aria-hidden="true">★</span>}
          <span className="preset-actions">
            <button
              className={p.favorite ? 'icon on' : 'icon'}
              aria-label={p.favorite ? `Remove ${p.name} from Favorites` : `Add ${p.name} to Favorites`}
              aria-pressed={p.favorite}
              title={p.favorite ? 'Remove from Favorites' : 'Add to Favorites'}
              onClick={() => void run(() => window.api.setPresetFavorite(p.id, !p.favorite))}
            >
              {p.favorite ? '★' : '☆'}
            </button>
            <button className="icon" aria-label={`Rename or move ${p.name}`} title="Rename / Group" onClick={() => setEditing(p.id)}>
              ✎
            </button>
            <button className="icon" aria-label={`Delete ${p.name}`} title="Delete" onClick={() => remove(p)}>
              ×
            </button>
          </span>
        </>
      )}
    </li>
  )

  return (
    <div className="presets">
      {presets.length > 0 && (
        <div className="preset-tools">
          <input
            type="search"
            className="preset-search"
            placeholder="Search presets"
            aria-label="Search presets"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              // Typing here must not trigger the editor's shortcuts
              e.stopPropagation()
              if (e.key === 'Escape') setQuery('')
            }}
          />
          <div className="mixer-mode preset-view" role="tablist" aria-label="Preset view">
            {(['grid', 'list'] as const).map((v) => (
              <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'mixer-mode-tab active' : 'mixer-mode-tab'} onClick={() => pickView(v)}>
                {v === 'grid' ? 'Thumbnails' : 'List'}
              </button>
            ))}
          </div>
        </div>
      )}
      {presets.length ? (
        <div className="preset-scroll" onPointerLeave={() => onHover(null)}>
          {sections.map((sec) => (
            <section key={sec.key} className="preset-group">
              {renamingGroup === sec.key ? (
                <input
                  className="preset-name-input"
                  defaultValue={sec.title}
                  autoFocus
                  aria-label="Group name"
                  onFocus={(e) => e.target.select()}
                  onBlur={(e) => {
                    setRenamingGroup(null)
                    const name = e.target.value.trim()
                    if (name !== sec.title) void run(() => window.api.renamePresetGroup(sec.key, name))
                  }}
                  onKeyDown={(e) => {
                    e.stopPropagation()
                    if (e.key === 'Enter') e.currentTarget.blur()
                    if (e.key === 'Escape') {
                      e.currentTarget.value = sec.title
                      e.currentTarget.blur()
                    }
                  }}
                />
              ) : (
                <button
                  className="preset-group-head"
                  aria-expanded={isOpen(sec.key)}
                  onClick={() => !searching && toggleSection(sec.key)}
                  onDoubleClick={() => sec.key && sec.key !== FAVORITES && setRenamingGroup(sec.key)}
                  title={sec.key && sec.key !== FAVORITES ? 'Click to open or close · double-click to rename the group' : undefined}
                >
                  <span className="preset-caret" aria-hidden="true">
                    {isOpen(sec.key) ? '▾' : '▸'}
                  </span>
                  <span className="preset-group-name">{sec.title}</span>
                  <span className="muted small">{sec.presets.length}</span>
                </button>
              )}
              {isOpen(sec.key) && <ul className={view === 'grid' ? 'preset-list grid' : 'preset-list'}>{sec.presets.map((p) => item(p, sec))}</ul>}
            </section>
          ))}
          {!sections.length && <p className="muted small preset-empty">No presets match “{query.trim()}”.</p>}
        </div>
      ) : (
        <p className="muted small preset-empty">
          No presets yet. Save your current edits as a preset, or import presets (Darkroom, Lightroom .xmp and .lrtemplate).
        </p>
      )}

      {applied && (
        <div className="preset-amount">
          <Slider
            label={`Amount · ${applied.name}`}
            title="How strongly the preset is applied: 0 = the photo without it, 100 = the preset as saved, 200 = twice its change"
            value={applied.amount}
            min={0}
            max={200}
            onChange={(v) => onAmount(v, false)}
            onCommit={() => onAmount(applied.amount, true)}
            onReset={() => onAmount(100, true)}
          />
        </div>
      )}

      {saving ? (
        <SaveForm
          params={params}
          presets={presets}
          groups={groupNames}
          onCancel={() => setSaving(false)}
          onSave={(name, groups, group) =>
            void run(async () => {
              await window.api.savePreset(name, groups, params, group || null)
              setSaving(false)
            })
          }
        />
      ) : (
        <div className="preset-foot actions">
          <button onClick={() => setSaving(true)}>Create Preset…</button>
          <span className="spacer" />
          <button className="link small" onClick={() => void importFiles()} title="Darkroom presets, and Lightroom / Camera Raw presets (.xmp, .lrtemplate): files or folders">
            Import…
          </button>
          <button className="link small" onClick={() => void window.api.revealPresets()}>
            Show Folder
          </button>
        </div>
      )}
      {message && <p className="muted small preset-message">{message}</p>}
      {details.length > 0 && (
        <details className="small preset-details">
          <summary className="muted">Files not imported</summary>
          <ul>
            {details.slice(0, 50).map((d) => (
              <li key={d}>{d}</li>
            ))}
            {details.length > 50 && <li>… and {details.length - 50} more</li>}
          </ul>
        </details>
      )}
    </div>
  )
}

/** Rename a preset and choose its group */
function EditForm({
  preset,
  groups,
  onSave,
  onCancel
}: {
  preset: Preset
  groups: string[]
  onSave(name: string, group: string): void
  onCancel(): void
}): React.JSX.Element {
  const [name, setName] = useState(preset.name)
  const [group, setGroup] = useState(preset.group ?? '')
  return (
    <form
      className="preset-form preset-edit"
      onSubmit={(e) => {
        e.preventDefault()
        if (name.trim()) onSave(name.trim(), group.trim())
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') onCancel()
      }}
    >
      <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Preset name" autoFocus maxLength={80} onFocus={(e) => e.target.select()} />
      <GroupInput value={group} groups={groups} onChange={setGroup} />
      <div className="preset-foot">
        <span className="spacer" />
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={!name.trim()}>
          Save
        </button>
      </div>
    </form>
  )
}

/** A group name: type a new one or pick one of the existing groups */
function GroupInput({ value, groups, onChange }: { value: string; groups: string[]; onChange(v: string): void }): React.JSX.Element {
  const id = useId()
  return (
    <>
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={`Group (empty = ${NO_GROUP})`} aria-label="Group" list={id} maxLength={60} />
      <datalist id={id}>
        {groups.map((g) => (
          <option key={g} value={g} />
        ))}
      </datalist>
    </>
  )
}

function SaveForm({
  params,
  presets,
  groups: groupNames,
  onSave,
  onCancel
}: {
  params: EditParams
  presets: Preset[]
  groups: string[]
  onSave(name: string, groups: EditGroup[], group: string): void
  onCancel(): void
}): React.JSX.Element {
  const changed = changedGroups(params)
  const [name, setName] = useState('')
  const [group, setGroup] = useState('')
  // Start with what this photo changes, without crop and rotation
  const [groups, setGroups] = useState<EditGroup[]>(() => changed.filter((g) => !PHOTO_ONLY_GROUPS.includes(g)))
  const replaces = presets.find((p) => p.name.toLowerCase() === name.trim().toLowerCase())
  const ok = name.trim() !== '' && groups.length > 0

  const toggle = (g: EditGroup): void => setGroups(groups.includes(g) ? groups.filter((x) => x !== g) : [...groups, g])

  return (
    <form
      className="preset-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (ok) onSave(name.trim(), groups, group.trim())
      }}
      onKeyDown={(e) => {
        // Keys typed here belong to the form (Esc closes the form, not the editor)
        e.stopPropagation()
        if (e.key === 'Escape') onCancel()
      }}
    >
      <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Preset name" aria-label="Preset name" autoFocus maxLength={80} />
      <GroupInput value={group} groups={groupNames} onChange={setGroup} />
      <fieldset>
        <legend className="muted small">Include</legend>
        {PRESET_GROUPS.map(({ group, label }) => (
          <label key={group} className="preset-check">
            <input type="checkbox" checked={groups.includes(group)} onChange={() => toggle(group)} />
            <span>{label}</span>
            {changed.includes(group) && <span className="preset-changed" title="Changed on this photo" aria-label="changed" />}
          </label>
        ))}
      </fieldset>
      {replaces && <p className="muted small">Replaces the preset “{replaces.name}”.</p>}
      <div className="preset-foot">
        <button type="button" className="link small" onClick={() => setGroups(groups.length ? [] : PRESET_GROUPS.map((g) => g.group))}>
          {groups.length ? 'None' : 'All'}
        </button>
        <span className="spacer" />
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={!ok}>
          Save
        </button>
      </div>
    </form>
  )
}
