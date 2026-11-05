import { useCallback, useEffect, useState } from 'react'
import type { Preset } from '../../../shared/presets'

/** The presets folder as a list; `refresh` reads it again after a change. */
export function usePresets(): { presets: Preset[]; refresh(): Promise<void>; error: string | null } {
  const [presets, setPresets] = useState<Preset[]>([])
  const [error, setError] = useState<string | null>(null)
  const refresh = useCallback(async () => {
    try {
      setPresets(await window.api.listPresets())
      setError(null)
    } catch (err) {
      setError(errorText(err))
    }
  }, [])
  useEffect(() => void refresh(), [refresh])
  return { presets, refresh, error }
}

/** An IPC error without Electron's "Error invoking remote method" prefix */
export const errorText = (err: unknown): string =>
  err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err)

export { applyPresetAmount } from '../../../shared/presets'
