import { useEffect, useState } from 'react'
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

/** Lightroom-style presets: point at one to see it on the photo, click to apply it. */
export default function PresetPanel({ params, presets, refresh, onApply, onHover, thumbs, applied, onAmount }: Props): React.JSX.Element {
  const [saving, setSaving] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [view, setView] = useState<View>(savedView)

  const pickView = (v: View): void => {
    setView(v)
    try {
      localStorage.setItem(VIEW_KEY, v)
    } catch {
      // Remembering the view is a convenience only
    }
  }

  // Read the folder each time the panel opens: presets may have been added by hand or from the grid
  useEffect(() => void refresh(), [refresh])

  // A preset that is deleted or renamed under the pointer must not stay on the photo
  useEffect(() => () => onHover(null), [onHover])

  const run = async (task: () => Promise<unknown>): Promise<void> => {
    try {
      await task()
      setMessage(null)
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
      setMessage(res?.skipped ? `Imported ${res.imported}. ${res.skipped} file(s) were not Darkroom presets.` : null)
    } catch (err) {
      setMessage(errorText(err))
    }
    await refresh()
  }

  return (
    <div className="presets">
      {presets.length > 0 && (
        <div className="mixer-mode preset-view" role="tablist" aria-label="Preset view">
          {(['grid', 'list'] as const).map((v) => (
            <button key={v} role="tab" aria-selected={view === v} className={view === v ? 'mixer-mode-tab active' : 'mixer-mode-tab'} onClick={() => pickView(v)}>
              {v === 'grid' ? 'Thumbnails' : 'List'}
            </button>
          ))}
        </div>
      )}
      {presets.length ? (
        <ul className={view === 'grid' ? 'preset-list grid' : 'preset-list'} onPointerLeave={() => onHover(null)}>
          {presets.map((p) => (
            <li key={p.id} className={applied?.id === p.id ? 'preset-item applied' : 'preset-item'}>
              {renaming === p.id ? (
                <input
                  className="preset-name-input"
                  defaultValue={p.name}
                  autoFocus
                  aria-label="Preset name"
                  onFocus={(e) => e.target.select()}
                  onBlur={(e) => {
                    setRenaming(null)
                    const name = e.target.value.trim()
                    if (name && name !== p.name) void run(() => window.api.renamePreset(p.id, name))
                  }}
                  onKeyDown={(e) => {
                    // Enter and Esc end the rename here, not in the editor (Esc there closes it)
                    e.stopPropagation()
                    if (e.key === 'Enter') e.currentTarget.blur()
                    if (e.key === 'Escape') {
                      e.currentTarget.value = p.name
                      e.currentTarget.blur()
                    }
                  }}
                />
              ) : (
                <button
                  className="preset-row"
                  onPointerEnter={() => onHover(p)}
                  onFocus={() => onHover(p)}
                  onBlur={() => onHover(null)}
                  onClick={() => onApply(p)}
                  onDoubleClick={() => setRenaming(p.id)}
                  title={`${p.name}\n${p.groups.map((g) => PRESET_GROUPS.find((x) => x.group === g)?.label).join(' · ')}`}
                >
                  {thumbs[p.id] ? <img className="preset-thumb" src={thumbs[p.id]} alt="" draggable={false} /> : <span className="preset-thumb" />}
                  <span className="preset-label">{p.name}</span>
                </button>
              )}
              {renaming !== p.id && (
                <span className="preset-actions">
                  <button className="icon" aria-label={`Rename ${p.name}`} title="Rename" onClick={() => setRenaming(p.id)}>
                    ✎
                  </button>
                  <button className="icon" aria-label={`Delete ${p.name}`} title="Delete" onClick={() => remove(p)}>
                    ×
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small preset-empty">No presets yet. Save your current edits as a preset, or import preset files.</p>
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
          onCancel={() => setSaving(false)}
          onSave={(name, groups) =>
            void run(async () => {
              await window.api.savePreset(name, groups, params)
              setSaving(false)
            })
          }
        />
      ) : (
        <div className="preset-foot actions">
          <button onClick={() => setSaving(true)}>Create Preset…</button>
          <span className="spacer" />
          <button className="link small" onClick={() => void importFiles()}>
            Import…
          </button>
          <button className="link small" onClick={() => void window.api.revealPresets()}>
            Show Folder
          </button>
        </div>
      )}
      {message && <p className="error-text small">{message}</p>}
    </div>
  )
}

function SaveForm({
  params,
  presets,
  onSave,
  onCancel
}: {
  params: EditParams
  presets: Preset[]
  onSave(name: string, groups: EditGroup[]): void
  onCancel(): void
}): React.JSX.Element {
  const changed = changedGroups(params)
  const [name, setName] = useState('')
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
        if (ok) onSave(name.trim(), groups)
      }}
      onKeyDown={(e) => {
        // Keys typed here belong to the form (Esc closes the form, not the editor)
        e.stopPropagation()
        if (e.key === 'Escape') onCancel()
      }}
    >
      <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Preset name" aria-label="Preset name" autoFocus maxLength={80} />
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
