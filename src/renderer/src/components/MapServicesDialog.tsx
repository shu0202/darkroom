import { useEffect, useState } from 'react'
import type { MapServices, MapServicesInfo } from '../../../shared/types'

interface Props {
  services: MapServicesInfo
  onSaved(services: MapServicesInfo): void
  onClose(): void
}

const errorText = (err: unknown): string =>
  err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err)

/** Quick check before the main process does the full one */
function problem({ tileUrl, searchUrl }: MapServices): string | null {
  if (!/^https:\/\//i.test(tileUrl.trim())) return 'The tile URL must start with https://.'
  if (!['{z}', '{x}', '{y}'].every((p) => tileUrl.includes(p))) return 'The tile URL must contain {z}, {x} and {y}.'
  if (!/^https:\/\//i.test(searchUrl.trim())) return 'The search URL must start with https://.'
  return null
}

/**
 * Map → Map Services…: the tile server and place search service. OpenStreetMap's policies ask that
 * the app can move to another service without an update; the defaults are OpenStreetMap's own.
 */
export default function MapServicesDialog({ services, onSaved, onClose }: Props): React.JSX.Element {
  const [form, setForm] = useState<MapServices>({ tileUrl: services.tileUrl, searchUrl: services.searchUrl })
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  // Capture phase: Esc closes this dialog, not the map's popup or selection below it
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const save = (e: React.FormEvent): void => {
    e.preventDefault()
    const bad = problem(form)
    if (bad) return setError(bad)
    setSaving(true)
    window.api
      .setMapServices({ tileUrl: form.tileUrl.trim(), searchUrl: form.searchUrl.trim() })
      .then(onSaved, (err: unknown) => setError(errorText(err)))
      .finally(() => setSaving(false))
  }

  const isDefault = form.tileUrl.trim() === services.defaults.tileUrl && form.searchUrl.trim() === services.defaults.searchUrl

  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="export-dialog map-services" role="dialog" aria-label="Map Services" onSubmit={save}>
        <h2>Map Services</h2>
        <fieldset>
          <label className="map-services-field">
            <span>Map tiles (the Dark and Light map styles)</span>
            <input
              type="text"
              spellCheck={false}
              value={form.tileUrl}
              onChange={(e) => setForm({ ...form, tileUrl: e.target.value })}
              placeholder={services.defaults.tileUrl}
            />
          </label>
          <label className="map-services-field">
            <span>Place search (Nominatim-compatible)</span>
            <input
              type="text"
              spellCheck={false}
              value={form.searchUrl}
              onChange={(e) => setForm({ ...form, searchUrl: e.target.value })}
              placeholder={services.defaults.searchUrl}
            />
          </label>
        </fieldset>
        <p className="muted small">
          Use https URLs only. Tiles from each server are cached apart. Check the service’s usage policy before you change to it.
        </p>
        {error && <p className="error-text small">{error}</p>}
        <div className="export-actions">
          <button type="button" className="link small" disabled={isDefault} onClick={() => setForm({ ...services.defaults })}>
            Reset to OpenStreetMap
          </button>
          <span className="spacer" />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={saving}>
            Save
          </button>
        </div>
      </form>
    </div>
  )
}
